#!/usr/bin/env node
'use strict';
/*
 * 口播成片抖动诊断。
 *
 * 把画面缩到很小的灰度图，用四角背景块做块匹配，逐帧估计全局位移 (dx,dy)，
 * 再从位移序列里拆出四类问题：
 *
 *   段内高频抖动  —— 位移序列减去 5 帧滑动均值后的 RMS，模型自带微抖/编码抖动
 *   段内累计漂移  —— 段内位移的净和，固定机位下应接近 0，大代表机位在缓慢漂
 *   段首/段尾突发 —— 段首 0.4s 的平均速度 ÷ 段中位速度，大代表切进来先"回正"
 *   段间跳变      —— 切点前后两帧的最佳对齐位移，即构图/机位差了多少
 *
 * 用法：
 *   node scripts/diagnose-jitter.cjs --video 成片.mp4
 *   node scripts/diagnose-jitter.cjs --video 成片.mp4 --cuts 4.0,8.6,12.1
 *   node scripts/diagnose-jitter.cjs --clips a.mp4,b.mp4,c.mp4
 *   node scripts/diagnose-jitter.cjs --video 成片.mp4 --json
 *
 * 依赖：只用到 PATH 里的 ffmpeg / ffprobe，可用 LIKEAI_FFMPEG / LIKEAI_FFPROBE
 * 覆盖，和 packages/renderer 的约定一致。
 */

const { spawn } = require('node:child_process');

const FFMPEG = process.env.LIKEAI_FFMPEG || 'ffmpeg';
const FFPROBE = process.env.LIKEAI_FFPROBE || 'ffprobe';
const ANALYSIS_WIDTH = clampInt(Number(process.env.JITTER_WIDTH || 128), 64, 320);
const SMOOTH = 5;
const HEAD_SECONDS = 0.4;
const TAIL_SECONDS = 0.4;
const SEARCH_RATIO = 0.055; // 搜索半径占画面宽度的比例

function clampInt(n, lo, hi) {
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    proc.stdout.on('data', (chunk) => out.push(chunk));
    proc.stderr.on('data', (chunk) => err.push(chunk));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`${cmd} exited ${code}: ${Buffer.concat(err).toString().slice(0, 400)}`));
        return;
      }
      resolve(Buffer.concat(out));
    });
  });
}

async function probe(file) {
  const raw = await run(FFPROBE, [
    '-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file,
  ]);
  const info = JSON.parse(raw.toString());
  const video = (info.streams || []).find((s) => s.codec_type === 'video');
  const audio = (info.streams || []).find((s) => s.codec_type === 'audio');
  if (!video) throw new Error(`没有视频轨: ${file}`);
  const duration = Number(info.format && info.format.duration);
  const fpsText = String(video.avg_frame_rate || video.r_frame_rate || '30/1');
  const [num, den] = fpsText.split('/').map(Number);
  const fps = den ? num / den : Number(fpsText) || 30;
  let frames = Number(video.nb_frames);
  if (!Number.isFinite(frames) || frames <= 0) frames = Math.round(duration * fps);
  return {
    file,
    width: Number(video.width),
    height: Number(video.height),
    duration: Number.isFinite(duration) ? duration : 0,
    fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    frames,
    hasAudio: Boolean(audio),
    audioChannels: audio ? Number(audio.channels) : 0,
    audioRate: audio ? Number(audio.sample_rate) : 0,
    codec: video.codec_name,
    avgFrameRateText: fpsText,
  };
}

/** 把画面按比例缩到 ANALYSIS_WIDTH 宽的灰度帧，逐帧回调。 */
function streamFrames(file, width, height, onFrame) {
  const analysisHeight = Math.max(2, Math.round((ANALYSIS_WIDTH * height) / width));
  return new Promise((resolve, reject) => {
    const size = ANALYSIS_WIDTH * analysisHeight;
    const proc = spawn(FFMPEG, [
      '-v', 'error', '-nostdin', '-i', file,
      '-an', '-sn', '-dn',
      '-vf', `scale=${ANALYSIS_WIDTH}:${analysisHeight}:flags=area,format=gray`,
      '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let pending = Buffer.alloc(0);
    let count = 0;
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      proc.kill('SIGKILL');
      reject(err);
    };
    proc.on('error', fail);
    proc.stderr.on('data', () => {});
    proc.stdout.on('data', (chunk) => {
      if (failed) return;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= size) {
        const frame = Buffer.from(pending.subarray(0, size));
        pending = pending.subarray(size);
        try {
          onFrame(frame, count);
        } catch (err) {
          fail(err);
          return;
        }
        count += 1;
      }
    });
    proc.on('close', (code) => {
      if (failed) return;
      if (code === 0 || code === null) resolve(count);
      else reject(new Error(`ffmpeg 解码失败 (${code})`));
    });
  });
}

/** 四角背景块：口播人物在中间，四角最接近静止背景，最能代表机位。 */
function cornerMask(w, h) {
  const mask = new Uint8Array(w * h);
  const cw = Math.max(2, Math.floor(w * 0.3));
  const ch = Math.max(2, Math.floor(h * 0.3));
  for (let y = 0; y < ch; y += 1) {
    for (let x = 0; x < cw; x += 1) {
      mask[y * w + x] = 1;
      mask[y * w + (w - 1 - x)] = 1;
      mask[(h - 1 - y) * w + x] = 1;
      mask[(h - 1 - y) * w + (w - 1 - x)] = 1;
    }
  }
  return mask;
}

function sadAt(a, b, w, h, mask, dx, dy, step) {
  let sum = 0;
  let n = 0;
  const r = Math.max(Math.abs(dx), Math.abs(dy));
  for (let y = r; y < h - r; y += step) {
    const row = y * w;
    for (let x = r; x < w - r; x += step) {
      const i = row + x;
      if (!mask[i]) continue;
      const p = a[i];
      const q = b[i + dy * w + dx];
      sum += p > q ? p - q : q - p;
      n += 1;
    }
  }
  return n ? sum / n : Infinity;
}

function subpixel(values, index, count) {
  if (index <= 0 || index >= count - 1) return 0;
  const left = values[index - 1];
  const mid = values[index];
  const right = values[index + 1];
  const denom = left - 2 * mid + right;
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denom));
}

/**
 * 估计相邻两帧的全局位移（内容从 prev 到 cur 移动了多少，单位：分析像素）。
 * 返回 gain = 零位移 SAD ÷ 最优 SAD，用来判断这次估计是否可信。
 */
function estimateShift(prev, cur, w, h, mask) {
  const radius = Math.max(4, Math.round(w * SEARCH_RATIO));
  const span = radius * 2 + 1;
  const sad = new Float64Array(span * span);
  let best = Infinity;
  let bestX = 0;
  let bestY = 0;
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      // 用 prev 平移去对 cur：prev(x+dx) ≈ cur(x) 表示内容移动了 -dx
      const value = sadAt(cur, prev, w, h, mask, dx, dy, 2);
      sad[(dy + radius) * span + (dx + radius)] = value;
      if (value < best) {
        best = value;
        bestX = dx;
        bestY = dy;
      }
    }
  }
  const zero = sad[(radius) * span + radius];
  const xRow = [];
  const yCol = [];
  for (let k = 0; k < span; k += 1) {
    xRow.push(sad[(bestY + radius) * span + k]);
    yCol.push(sad[k * span + (bestX + radius)]);
  }
  const fineX = bestX + subpixel(xRow, bestX + radius, span);
  const fineY = bestY + subpixel(yCol, bestY + radius, span);
  return {
    dx: -fineX,
    dy: -fineY,
    gain: best > 0 ? zero / best : 1,
    sad: best,
  };
}

function meanAbsDiff(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    sum += d > 0 ? d : -d;
  }
  return sum / a.length;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function quantile(values, q) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function rms(values) {
  if (!values.length) return 0;
  let sum = 0;
  for (const v of values) sum += v * v;
  return Math.sqrt(sum / values.length);
}

function movingAverage(values, window) {
  const out = new Array(values.length);
  const half = window >> 1;
  for (let i = 0; i < values.length; i += 1) {
    let sum = 0;
    let n = 0;
    for (let k = i - half; k <= i + half; k += 1) {
      if (k < 0 || k >= values.length) continue;
      sum += values[k];
      n += 1;
    }
    out[i] = sum / n;
  }
  return out;
}

/** 用帧差找硬切点（叠化会被摊成几帧的缓升，也能定位到峰值）。 */
function detectCuts(diffs, fps, durationSeconds) {
  const cuts = [];
  const localWindow = Math.round(fps * 2);
  for (let i = 2; i < diffs.length - 2; i += 1) {
    const value = diffs[i];
    if (value < 6) continue;
    const neighbors = [];
    for (let k = i - localWindow; k <= i + localWindow; k += 1) {
      if (k < 0 || k >= diffs.length) continue;
      if (Math.abs(k - i) <= 3) continue;
      neighbors.push(diffs[k]);
    }
    if (!neighbors.length) continue;
    const base = median(neighbors);
    if (value < Math.max(base * 2.5, base + 10)) continue;
    if (value < diffs[i - 1] || value < diffs[i + 1]) continue;
    const seconds = i / fps;
    if (seconds < 0.6 || seconds > durationSeconds - 0.6) continue;
    if (cuts.length && i - cuts[cuts.length - 1] < Math.round(fps * 0.5)) continue;
    cuts.push(i);
  }
  return cuts;
}

function segmentStats(samples, fps, width, headFrames, tailFrames) {
  if (!samples.length) {
    return {
      frames: 0, driftPct: 0, speedPct: 0, hfPct: 0, headRatio: 1, tailRatio: 1,
    };
  }
  const dxs = samples.map((s) => s.dx);
  const dys = samples.map((s) => s.dy);
  const mags = samples.map((s) => Math.hypot(s.dx, s.dy));
  const smoothX = movingAverage(dxs, SMOOTH);
  const smoothY = movingAverage(dys, SMOOTH);
  const residuals = samples.map((s, i) => Math.hypot(s.dx - smoothX[i], s.dy - smoothY[i]));
  const net = Math.hypot(dxs.reduce((a, b) => a + b, 0), dys.reduce((a, b) => a + b, 0));
  const middle = samples.slice(headFrames, Math.max(headFrames + 1, samples.length - tailFrames));
  const midMean = middle.length ? middle.reduce((a, s) => a + Math.hypot(s.dx, s.dy), 0) / middle.length : 0;
  const headMean = samples.slice(0, headFrames).reduce((a, s) => a + Math.hypot(s.dx, s.dy), 0) / Math.max(1, samples.slice(0, headFrames).length);
  const tailMean = samples.slice(-tailFrames).reduce((a, s) => a + Math.hypot(s.dx, s.dy), 0) / Math.max(1, samples.slice(-tailFrames).length);
  return {
    frames: samples.length,
    driftPct: (net / width) * 100,
    speedPct: ((mags.reduce((a, b) => a + b, 0) / mags.length) / width) * 100,
    hfPct: (rms(residuals) / width) * 100,
    headRatio: midMean > 0.02 ? headMean / midMean : 1,
    tailRatio: midMean > 0.02 ? tailMean / midMean : 1,
  };
}

async function framePts(file) {
  const raw = await run(FFPROBE, [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'frame=pts_time,best_effort_timestamp_time',
    '-of', 'csv=p=0', file,
  ]);
  const times = raw.toString().split('\n')
    .map((line) => Number(line.split(',')[0]))
    .filter((n) => Number.isFinite(n));
  if (times.length < 3) return null;
  const deltas = [];
  for (let i = 1; i < times.length; i += 1) {
    const d = times[i] - times[i - 1];
    if (d > 0 && d < 1) deltas.push(d);
  }
  if (!deltas.length) return null;
  return {
    count: times.length,
    times,
    mean: deltas.reduce((a, b) => a + b, 0) / deltas.length,
    // 用相对中位数的偏差衡量时间轴抖动
    jitterMs: 1000 * Math.sqrt(deltas.reduce((a, d) => {
      const m = median(deltas);
      return a + (d - m) ** 2;
    }, 0) / deltas.length),
    min: Math.min(...deltas),
    max: Math.max(...deltas),
  };
}

async function segmentLoudness(file, start, duration) {
  try {
    const raw = await run(FFMPEG, [
      '-v', 'info', '-nostdin',
      '-ss', start.toFixed(3), '-t', Math.max(0.2, duration).toFixed(3),
      '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-',
    ]);
    const text = raw.toString();
    const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(text);
    const max = /max_volume:\s*(-?[\d.]+) dB/.exec(text);
    return {
      mean: mean ? Number(mean[1]) : null,
      max: max ? Number(max[1]) : null,
    };
  } catch {
    return { mean: null, max: null };
  }
}

function pct(n) {
  return `${n.toFixed(3)}%`;
}

function ratio(n) {
  return `${n.toFixed(2)}x`;
}

function verdict(rows, pts) {
  const findings = [];
  const hf = median(rows.map((r) => r.hfPct));
  const head = median(rows.map((r) => r.headRatio));
  const drift = median(rows.map((r) => r.driftPct));
  const seamShift = rows.map((r) => r.seamShiftPct).filter((n) => Number.isFinite(n));
  const seamGain = rows.map((r) => r.seamGain).filter((n) => Number.isFinite(n));
  const seamMed = median(seamShift);
  const gainMed = median(seamGain);

  if (hf > 0.12) findings.push({ code: 'micro', text: `段内高频抖动偏大（中位 ${pct(hf)}/帧）——像是视频模型自带的机位微抖或编码抖动。` });
  else findings.push({ code: 'micro-ok', text: `段内高频抖动不大（中位 ${pct(hf)}/帧），整段持续晃动不明显。` });

  if (head > 1.35) findings.push({ code: 'head', text: `段首速度是中位的 ${ratio(head)}——每段开头存在"回正/落位"动作，首帧与固定取景基准不一致。` });
  else findings.push({ code: 'head-ok', text: `段首速度中位 ${ratio(head)}，没有明显的段首回正。` });

  if (drift > 0.6) findings.push({ code: 'drift', text: `段内累计漂移中位 ${pct(drift)}——机位在段内缓慢移动，切点处会跳回。` });
  if (seamMed > 0.5 && gainMed > 1.05) findings.push({ code: 'seam', text: `切点构图跳变中位 ${pct(seamMed)}（对齐增益 ${ratio(gainMed)}）——拼接点本身有明显位移。` });
  else if (Number.isFinite(seamMed)) findings.push({ code: 'seam-ok', text: `切点构图跳变中位 ${pct(seamMed)}，硬切点本身不算大。` });

  if (pts && pts.jitterMs > 1.5) findings.push({ code: 'pts', text: `时间轴不齐：帧间隔抖动 ${pts.jitterMs.toFixed(2)}ms（${(pts.min * 1000).toFixed(1)}–${(pts.max * 1000).toFixed(1)}ms）——会表现为持续卡顿。` });
  else if (pts) findings.push({ code: 'pts-ok', text: `时间轴均匀（帧间隔抖动 ${pts.jitterMs.toFixed(2)}ms）。` });

  return { hf, head, drift, seamMed, gainMed, findings };
}

async function analyzeVideo(file, options) {
  const info = await probe(file);
  const w = ANALYSIS_WIDTH;
  const h = Math.max(2, Math.round((w * info.height) / info.width));
  const mask = cornerMask(w, h);
  const fps = info.fps;
  const headFrames = Math.max(1, Math.round(fps * HEAD_SECONDS));
  const tailFrames = Math.max(1, Math.round(fps * TAIL_SECONDS));

  const samples = [];
  const diffs = [];
  let prev = null;
  let frameIndex = 0;
  await streamFrames(file, info.width, info.height, (frame) => {
    if (prev) {
      const diff = meanAbsDiff(prev, frame);
      diffs.push(diff);
      const shift = estimateShift(prev, frame, w, h, mask);
      samples.push({
        index: frameIndex,
        dx: shift.dx,
        dy: shift.dy,
        gain: shift.gain,
        diff,
      });
    }
    prev = frame;
    frameIndex += 1;
    if (options.progress && frameIndex % 300 === 0) {
      process.stderr.write(`\r  已分析 ${frameIndex} 帧…`);
    }
  });
  if (options.progress) process.stderr.write('\r');

  let cuts = [];
  if (options.cuts && options.cuts.length) {
    cuts = options.cuts.map((s) => Math.round(s * fps)).filter((i) => i > 1 && i < samples.length);
  } else {
    cuts = detectCuts(diffs, fps, info.duration);
  }
  cuts.sort((a, b) => a - b);

  const bounds = [0, ...cuts, samples.length];
  const rows = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const start = bounds[i];
    const end = bounds[i + 1];
    // 跨切点的那一帧位移单独作为接缝指标，不混进段内统计，避免把"跳变"算成"段首回正"
    const seamSample = i > 0 && start < samples.length ? samples[start] : null;
    const slice = samples.slice(i > 0 ? start + 1 : start, end);
    const stats = segmentStats(slice, fps, w, headFrames, tailFrames);
    const seamShiftPct = seamSample ? (Math.hypot(seamSample.dx, seamSample.dy) / w) * 100 : NaN;
    rows.push({
      index: i + 1,
      startSeconds: start / fps,
      endSeconds: end / fps,
      seconds: (end - start) / fps,
      ...stats,
      seamShiftPct,
      seamGain: seamSample ? seamSample.gain : NaN,
    });
  }

  const pts = await framePts(file).catch(() => null);
  // 找出异常大的帧间隔：拼接点断档会直接表现为卡顿
  let gaps = [];
  if (pts && pts.times && pts.times.length > 2) {
    const nominal = pts.mean;
    for (let i = 1; i < pts.times.length; i += 1) {
      const delta = pts.times[i] - pts.times[i - 1];
      if (delta > nominal * 1.5) {
        gaps.push({ seconds: pts.times[i - 1], ms: delta * 1000, factor: delta / nominal });
      }
    }
  }

  // 响度只在音频存在且段数不多时测，避免几十次解码拖太久
  if (info.hasAudio && rows.length <= 80 && options.audio !== false) {
    for (const row of rows) {
      const loud = await segmentLoudness(file, row.startSeconds, row.seconds);
      row.meanDb = loud.mean;
      row.maxDb = loud.max;
    }
  }

  return { info, analysisWidth: w, analysisHeight: h, fps, rows, pts, cuts, gaps };
}

function printReport(result) {
  const { info, fps, rows, pts, gaps } = result;
  console.log('');
  console.log(`文件   ${info.file}`);
  console.log(`规格   ${info.width}x${info.height} · ${fps.toFixed(3)}fps · ${info.duration.toFixed(2)}s · ${info.frames} 帧 · ${info.codec}`);
  if (pts) {
    console.log(`时间轴 帧间隔 均值 ${(pts.mean * 1000).toFixed(3)}ms · 抖动 ${pts.jitterMs.toFixed(3)}ms · 范围 ${(pts.min * 1000).toFixed(1)}–${(pts.max * 1000).toFixed(1)}ms`);
  }
  console.log('');
  console.log(' #   起止(s)          时长    段内漂移   平均速度   高频抖动   段首     段尾     切点跳变   对齐增益');
  console.log(' ' + '-'.repeat(108));
  for (const r of rows) {
    const seam = Number.isFinite(r.seamShiftPct) ? pct(r.seamShiftPct) : '—';
    const gain = Number.isFinite(r.seamGain) ? ratio(r.seamGain) : '—';
    console.log(
      [
        String(r.index).padStart(2),
        `${r.startSeconds.toFixed(2)}-${r.endSeconds.toFixed(2)}`.padEnd(15),
        `${r.seconds.toFixed(2)}s`.padStart(7),
        pct(r.driftPct).padStart(9),
        pct(r.speedPct).padStart(9),
        pct(r.hfPct).padStart(9),
        ratio(r.headRatio).padStart(7),
        ratio(r.tailRatio).padStart(7),
        seam.padStart(9),
        gain.padStart(9),
      ].join('  '),
    );
  }
  if (rows.some((r) => r.meanDb != null)) {
    console.log('');
    console.log(' #   平均响度   峰值');
    console.log(' ' + '-'.repeat(30));
    for (const r of rows) {
      if (r.meanDb == null) continue;
      console.log(`${String(r.index).padStart(2)}  ${r.meanDb.toFixed(1).padStart(7)} dB  ${(r.maxDb ?? 0).toFixed(1).padStart(6)} dB`);
    }
    const means = rows.map((r) => r.meanDb).filter((n) => n != null);
    if (means.length > 1) {
      console.log(`响度极差 ${(Math.max(...means) - Math.min(...means)).toFixed(1)} dB`);
    }
  }
  if (gaps && gaps.length) {
    console.log('');
    console.log(`时间轴断档 ${gaps.length} 处（帧间隔 > 1.5 倍常规）：`);
    for (const g of gaps.slice(0, 20)) {
      console.log(`  ${g.seconds.toFixed(2).padStart(8)}s  ${g.ms.toFixed(1).padStart(6)}ms  ${g.factor.toFixed(1)}x`);
    }
    if (gaps.length > 20) console.log(`  …还有 ${gaps.length - 20} 处`);
  }
  const { findings } = verdict(rows, pts);
  console.log('');
  console.log('结论');
  for (const f of findings) console.log(`  · ${f.text}`);
  console.log('');
}

async function analyzeClips(files) {
  const results = [];
  for (const file of files) {
    const info = await probe(file);
    const w = ANALYSIS_WIDTH;
    const h = Math.max(2, Math.round((w * info.height) / info.width));
    const mask = cornerMask(w, h);
    const headFrames = Math.max(1, Math.round(info.fps * HEAD_SECONDS));
    const tailFrames = Math.max(1, Math.round(info.fps * TAIL_SECONDS));
    const samples = [];
    let prev = null;
    let first = null;
    let last = null;
    await streamFrames(file, info.width, info.height, (frame) => {
      if (!first) first = frame;
      if (prev) {
        const shift = estimateShift(prev, frame, w, h, mask);
        samples.push({ dx: shift.dx, dy: shift.dy, gain: shift.gain });
      }
      prev = frame;
      last = frame;
    });
    const stats = segmentStats(samples, info.fps, w, headFrames, tailFrames);
    results.push({ file, info, w, h, mask, stats, first, last });
  }

  console.log('');
  console.log('单片段');
  console.log(' #   文件                                        时长    段内漂移   平均速度   高频抖动   段首     段尾');
  console.log(' ' + '-'.repeat(112));
  results.forEach((r, i) => {
    const s = r.stats;
    console.log(
      [
        String(i + 1).padStart(2),
        r.file.split('/').slice(-1)[0].slice(-46).padEnd(46),
        `${r.info.duration.toFixed(2)}s`.padStart(7),
        pct(s.driftPct).padStart(9),
        pct(s.speedPct).padStart(9),
        pct(s.hfPct).padStart(9),
        ratio(s.headRatio).padStart(7),
        ratio(s.tailRatio).padStart(7),
      ].join('  '),
    );
  });

  console.log('');
  console.log('接缝（上一段末帧 → 下一段首帧）');
  console.log(' 接缝   构图跳变   对齐增益   帧差');
  console.log(' ' + '-'.repeat(44));
  const seams = [];
  for (let i = 1; i < results.length; i += 1) {
    const prevClip = results[i - 1];
    const nextClip = results[i];
    if (prevClip.w !== nextClip.w || prevClip.h !== nextClip.h) {
      console.log(`${String(i).padStart(4)}   尺寸不一致，跳过`);
      continue;
    }
    const shift = estimateShift(nextClip.first, prevClip.last, prevClip.w, prevClip.h, prevClip.mask);
    const jumpPct = (Math.hypot(shift.dx, shift.dy) / prevClip.w) * 100;
    const diff = meanAbsDiff(prevClip.last, nextClip.first);
    seams.push({ index: i, jumpPct, gain: shift.gain, diff });
    console.log(
      `${String(i).padStart(4)}   ${pct(jumpPct).padStart(9)}   ${ratio(shift.gain).padStart(8)}   ${diff.toFixed(1).padStart(6)}`,
    );
  }
  const jumps = seams.map((s) => s.jumpPct);
  if (jumps.length) {
    console.log('');
    console.log(`接缝构图跳变 中位 ${pct(median(jumps))} · 最大 ${pct(Math.max(...jumps))} · 平均 ${pct(jumps.reduce((a, b) => a + b, 0) / jumps.length)}`);
  }
  const hf = median(results.map((r) => r.stats.hfPct));
  const head = median(results.map((r) => r.stats.headRatio));
  console.log('');
  console.log('结论');
  console.log(`  · 片段内高频抖动中位 ${pct(hf)}/帧${hf > 0.12 ? '，偏大——模型自带微抖' : '，不明显'}`);
  console.log(`  · 段首速度中位 ${ratio(head)}${head > 1.35 ? '，每段开头有回正动作' : '，无明显回正'}`);
  if (jumps.length) console.log(`  · 接缝构图跳变中位 ${pct(median(jumps))}${median(jumps) > 0.5 ? '，拼接点本身在跳' : '，拼接点不算大'}`);
  console.log('');
  return { results, seams };
}

function parseArgs(argv) {
  const options = { json: false, audio: true, cuts: null, progress: false };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--video') options.video = argv[++i];
    else if (arg === '--clips') options.clips = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--cuts') options.cuts = argv[++i].split(',').map(Number).filter((n) => Number.isFinite(n));
    else if (arg === '--json') options.json = true;
    else if (arg === '--no-audio') options.audio = false;
    else if (arg === '--progress') options.progress = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv);
  if (options.help || (!options.video && !options.clips)) {
    console.log('用法:');
    console.log('  node scripts/diagnose-jitter.cjs --video 成片.mp4 [--cuts 4.0,8.6] [--json] [--no-audio]');
    console.log('  node scripts/diagnose-jitter.cjs --clips a.mp4,b.mp4,c.mp4');
    process.exit(options.help ? 0 : 2);
  }
  if (options.clips) {
    const result = await analyzeClips(options.clips);
    if (options.json) console.log(JSON.stringify({
      clips: result.results.map((r) => ({ file: r.file, ...r.stats })),
      seams: result.seams,
    }, null, 2));
    return;
  }
  const result = await analyzeVideo(options.video, options);
  if (options.json) {
    console.log(JSON.stringify({
      file: result.info.file,
      width: result.info.width,
      height: result.info.height,
      duration: result.info.duration,
      fps: result.fps,
      pts: result.pts,
      segments: result.rows,
      verdict: verdict(result.rows, result.pts).findings.map((f) => f.code),
    }, null, 2));
    return;
  }
  printReport(result);
}

main().catch((err) => {
  console.error(`诊断失败: ${err.message}`);
  process.exit(1);
});
