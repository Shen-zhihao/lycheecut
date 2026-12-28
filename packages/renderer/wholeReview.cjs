// 同一轮只渲染一次原版和每一版合并候选。逐帧流式读原声，不在内存里展开整片 PCM。
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { normalizeEditing } = require('./runtime/editing.js');
const { pauseCut } = require('./runtime/pauseCut.js');
const { mergeCuts, pauseList, wholeSource } = require('./runtime/wholeEdit.js');
const { timelineProgress } = require('./timelineProgress.cjs');
const { runTimeline } = require('./timeline-run.cjs');
const { validateTimeline } = require('./timeline.cjs');
const { validateProbe } = require('./verify-output.cjs');
const { stereoLevel, bytesPerFrame, quietThreshold } = require('./stereoLevels.cjs');
const { verifyAssets } = require('./job.cjs');

async function measureMovie(file, timeline, frames, signal, report, { audio: checkAudio = true, coverage } = {}) {
  const { stdout } = await promisify(execFile)(process.env.LIKEAI_FFPROBE || 'ffprobe', [
    '-v', 'error', '-count_packets', '-show_entries', 'stream=codec_type,codec_name,width,height,pix_fmt,nb_frames,nb_read_packets,avg_frame_rate,duration:format=duration', '-of', 'json', file
  ], { signal, windowsHide: true, timeout: 120000 });
  const probe = JSON.parse(stdout);
  validateProbe(probe, { width: timeline.width, height: timeline.height, frames, fps: 30, audio: checkAudio });
  const audio = probe.streams.find(stream => stream.codec_type === 'audio');
  if (checkAudio && (!Number.isFinite(Number(audio.duration)) || Math.abs(Number(audio.duration) - frames / 30) > .04)) throw Error('音画长度偏差过大。');
  const update = report && timelineProgress('verify-decode', frames, timeline.fps, report);
  const child = spawn(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
    '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-vf', 'scale=16:16', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:3',
    ...(checkAudio ? ['-map', '0:a:0', '-ac', '2', '-ar', '48000', '-f', 's16le', 'pipe:1'] : [])
  ], { signal, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore', 'pipe'] });
  const levels = [], visual = [], deltas = [];
  let visualTruncated = false;
  let picture = Buffer.alloc(0), previous, decoded = 0, blackStart = -1, stillStart = -1, stillReference;
  function flag(kind, startFrame, endFrame) {
    if (coverage && !coverage.some(span => startFrame < span.endFrame && endFrame > span.startFrame)) return;
    if (visual.length < 200) visual.push({ kind, startFrame, endFrame });
    else visualTruncated = true;
  }
  function finishRanges(black, still) {
    if (!black && blackStart !== -1) {
      if (decoded - blackStart >= 3) flag('black_frames', blackStart, decoded);
      blackStart = -1;
    }
    if (!still && stillStart !== -1) {
      if (decoded - stillStart >= 60) flag('static_picture', stillStart, decoded);
      stillStart = -1;
      stillReference = undefined;
    }
  }
  let remainder = Buffer.alloc(0);
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdio[3].on('data', chunk => {
      const data = Buffer.concat([picture, chunk]);
      let offset = 0;
      for (; offset + 256 <= data.length; offset += 256) {
        const frame = data.subarray(offset, offset + 256);
        let peak = 0, delta = 0, drift = 0;
        for (let i = 0; i < 256; i++) {
          peak = Math.max(peak, frame[i]);
          if (previous) delta += Math.abs(frame[i] - previous[i]);
          if (stillReference) drift += Math.abs(frame[i] - stillReference[i]);
        }
        // 慢摇镜头的相邻帧差很小，同时检查相对区间首帧的变化，避免把持续运动报成定格。
        const black = peak <= 12, still = !black && blackStart === -1 && previous && delta <= 128 && drift <= 256;
        deltas.push(previous ? delta : 0);
        finishRanges(black, still);
        if (black && blackStart === -1) blackStart = decoded;
        if (still && stillStart === -1) {
          stillStart = decoded - 1;
          stillReference = Buffer.from(previous);
        }
        if (delta >= 256 * 55) flag('scene_change', decoded, decoded + 1);
        previous = frame;
        decoded++;
      }
      picture = data.subarray(offset);
      update?.(decoded);
    });
    child.stdout.on('data', chunk => {
      const data = Buffer.concat([remainder, chunk]);
      let offset = 0;
      for (; offset + bytesPerFrame <= data.length; offset += bytesPerFrame)levels.push(stereoLevel(data, offset));
      remainder = data.subarray(offset);
    });
    child.once('close', code => code === 0 ? resolve() : reject(Error('整片解码失败。')));
  });
  const samples = checkAudio ? levels.length * 1600 + remainder.length / 4 : null;
  if (checkAudio && Math.abs(samples - frames * 1600) > 1920) throw Error('实际音频采样数与画面不符。');
  if (decoded !== frames || picture.length) throw Error('实际解码帧数与时间线不一致。');
  finishRanges(false, false);
  return { levels, samples, deltas, visualTruncated, visual: visual.sort((left, right) => left.startFrame - right.startFrame) };
}

// 切点两侧只做保守提示：画面突变或单帧孤立变化交给用户核对，不据此自动改切点。
function cutEdgeFindings(deltas, rows, frames) {
  const findings = [];
  let removed = 0;
  for (const row of rows) {
    if (!row.cut) continue;
    const at = row.cut.start - removed;
    removed += row.cut.end - row.cut.start;
    if (at <= 0 || at >= frames) continue;
    const jump = deltas[at] ?? 0;
    if (jump < 256 * 55) continue;
    findings.push({ kind: 'cut_jump', startFrame: at - 1, endFrame: at + 1 });
    if (at + 1 < frames && (deltas[at + 1] ?? 0) >= 256 * 55) {
      findings.push({ kind: 'short_frame', startFrame: at, endFrame: at + 1 });
    }
  }
  return findings;
}

function mergeVisual(base, extra, truncated) {
  const all = [...base, ...extra].sort((left, right) => left.startFrame - right.startFrame || left.kind.localeCompare(right.kind));
  if (all.length <= 200) return { visual: all, visualTruncated: truncated };
  return { visual: all.slice(0, 200), visualTruncated: true };
}

// 按成片帧数定位四帧窗口，排除编码器尾部填充。缺失的解码证据不能用相邻帧代替。
function reviewMixWindow(levels, at, frames) {
  if (!Number.isInteger(at) || at < 0 || at > frames || frames < 4) throw Error('混音接点范围无效。');
  const startFrame = Math.min(Math.max(0, at - 2), frames - 4);
  const endFrame = startFrame + 4;
  for (let frame = startFrame; frame < endFrame; frame++) {
    const level = levels[frame];
    if (!Number.isFinite(level) || level >= 0.999) throw Error('混音接点异常，请核对配乐。');
  }
  return { startFrame, endFrame };
}

// 去掉停顿两端可能溢出的语音后，中间必须是连续静音；内部有声音事件时保留原片。
function quietCore(levels, leftEnd, rightStart, quiet) {
  let first = leftEnd;
  while (first < rightStart && (levels[first] == null || levels[first] >= quiet)) first++;
  if (first >= rightStart) return null;
  let last = rightStart;
  while (last > first && (levels[last - 1] == null || levels[last - 1] >= quiet)) last--;
  for (let frame = first; frame < last; frame++) {
    if (levels[frame] == null || levels[frame] >= quiet) return null;
  }
  return { start: first, end: last };
}

function snapCut(levels, row, keepFrames, frames, quiet, attempt) {
  const core = quietCore(levels, row.leftEnd, row.rightStart, quiet);
  if (!core || core.end - core.start < keepFrames + 2) return null;
  const start = core.start + Math.floor(keepFrames / 2);
  const end = core.end - Math.ceil(keepFrames / 2);
  if (start < attempt.start || end > attempt.end || end - start < 2 || (start === attempt.start && end === attempt.end)) return null;
  return { start, end, sourceFrames: frames, music: false };
}

function preserveReason(levels, row, keepFrames, quiet, attempt) {
  if (attempt.tail === 'unknown' || attempt.head === 'unknown') return 'unverified';
  const core = quietCore(levels, row.leftEnd, row.rightStart, quiet);
  if (!core) return 'audio_content';
  if (core.end - core.start < keepFrames + 2) return 'short_pause';
  return 'clipped';
}

async function runWholeReview(job, { signal, emit, checkEdge }) {
  const { timeline, assets, scope } = job;
  const editing = normalizeEditing(job.editing);
  const { voice, music, frames } = wholeSource(timeline, editing, assets);
  const { indices, keepFrames } = scope;
  const list = pauseList(editing.captions, keepFrames);
  if (job.reviewed !== true || (job.protectedRanges !== undefined && (!Array.isArray(job.protectedRanges) || job.protectedRanges.length)) || !Array.isArray(indices) || !indices.length || indices.length > 1999 ||
    new Set(indices).size !== indices.length || indices.some(i => !list.some(item => item.index === i)) ||
    validateTimeline(timeline, assets) !== frames) throw Error('整片试剪区间无效。');
  const rows = list.filter(item => indices.includes(item.index)).map(item => ({
    ...item, status: 'passed', attempts: [], cut: pauseCut(item, keepFrames, frames)
  }));
  const work = process.env.LIKEAI_WORK_DIR;
  await fs.mkdir(work, { recursive: true });
  const dir = await fs.mkdtemp(path.join(work, 'whole-'));
  try {
    await verifyAssets(assets);
    const render = async (clips, count, stage) => {
      signal.throwIfAborted();
      emit('progress', { stage, percent: 0 });
      const size = Math.min(1, 480 / Math.max(timeline.width, timeline.height));
      const tracks = stage === 'whole-music' ? timeline.tracks.map(track => track.id === voice[0].track ? { ...track, muted: true } : track) : timeline.tracks;
      const draft = { ...timeline, tracks, width: Math.max(16, Math.round(timeline.width * size / 2) * 2), height: Math.max(16, Math.round(timeline.height * size / 2) * 2), clips };
      const file = path.join(dir, stage + '.mp4');
      const used = Object.fromEntries(clips.map(({ asset }) => [asset, { ...assets[asset], sha256: undefined }]));
      await runTimeline({ timeline: draft, assets: used, editing: {}, subtitles: false, output: { path: file } },
        {
          preview: false, cacheBase: false, workDir: path.join(dir, stage), signal, emit: (type, value) => {
            if (type === 'progress' && Number.isFinite(value.percent)) emit('progress', { stage, percent: value.percent });
          }
        });
      const result = await measureMovie(file, draft, count, signal);
      await fs.unlink(file);
      return result;
    };
    // 以原始增益检查人声，不能因用户调低音量而把台词当成静音。
    const originalGain = clips => clips.map(clip => ({ ...clip, volume_db: 0 }));
    const before = await render(originalGain(voice), frames, 'whole-source');
    const quiet = quietThreshold(before.levels);
    const original = editing.captions;
    let final, pictureReview = before, musicCheck = null;
    for (let pass = 0; pass < 3; pass++) {
      const accepted = rows.filter(row => row.cut);
      if (!accepted.length) { final = undefined; break; }
      const merged = mergeCuts(timeline, editing, accepted.map(row => ({ ...row.cut, index: row.index })));
      if (validateTimeline(merged.timeline, assets) !== merged.frames ||
        merged.editing.captions.some((item, index, array) => index > 0 && array[index - 1].end > item.start + 1e-8)) throw Error('合并后的时码不一致。');
      const after = await render(originalGain(merged.timeline.clips.filter(c => c.track === voice[0].track)), merged.frames, 'whole-review-' + pass);
      let removed = 0, changed = false;
      for (const row of accepted) {
        const { start, end } = row.cut;
        const middle = Math.floor((start + end) / 2);
        const tail = checkEdge(before.levels, after.levels, before.levels.slice(start, Math.max(start + 1, middle)), row.start - 1,
          Math.ceil(original[row.index].start * 30), -1, removed, quiet);
        removed += end - start;
        const head = checkEdge(before.levels, after.levels, before.levels.slice(middle, end), row.end,
          Math.floor(original[row.index + 1].end * 30) - 1, 1, removed, quiet);
        const attempt = { start, end, tail, head };
        if (pass === 0 || row.attempts.at(-1)?.start !== start || row.attempts.at(-1)?.end !== end) row.attempts.push(attempt);
        else row.attempts[row.attempts.length - 1] = attempt;
        if (tail === 'clear' && head === 'clear') continue;
        if (pass === 2) throw Error('合并复核未通过，请减少试剪区间。');
        changed = true;
        const repair = pass === 0 && tail !== 'unknown' && head !== 'unknown' ? snapCut(before.levels, row, keepFrames, frames, quiet, attempt) : null;
        if (repair && repair.end - repair.start >= 2) {
          row.cut = repair;
          row.status = 'repaired';
        } else {
          row.cut = null;
          row.status = 'preserved';
          row.reason = preserveReason(before.levels, row, keepFrames, quiet, attempt);
        }
      }
      if (!changed) { final = merged; pictureReview = after; break; }
    }
    const cutFindings = pictureReview.deltas && final ? cutEdgeFindings(pictureReview.deltas, rows, final.frames) : [];
    const mergedVisual = mergeVisual(pictureReview.visual, cutFindings, pictureReview.visualTruncated);
    let musicState = music.length ? 'unchecked' : 'absent';
    if (final && music.length) {
      const isolated = await render(final.timeline.clips, final.frames, 'whole-music');
      let silent = 0;
      musicCheck = { startFrame: 0, endFrame: final.frames, quietFrames: 6, quietThreshold: .0015, mixWindows: [] };
      musicState = 'continuous';
      for (let frame = 0; frame < final.frames; frame++) {
        silent = isolated.levels[frame] >= musicCheck.quietThreshold ? 0 : silent + 1;
        if (silent >= musicCheck.quietFrames) musicState = 'gaps';
      }
      const mix = await render(final.timeline.clips, final.frames, 'whole-mix');
      let removed = 0;
      for (const row of rows) {
        if (!row.cut) continue;
        const at = row.cut.start - removed;
        removed += row.cut.end - row.cut.start;
        musicCheck.mixWindows.push(reviewMixWindow(mix.levels, at, final.frames));
      }
    }
    signal.throwIfAborted();
    emit('pause-trial', {
      mode: 'whole', visual: mergedVisual.visual, visualTruncated: mergedVisual.visualTruncated, musicCheck, sourceFrames: frames, frames: final?.frames ?? frames, reviewed: Boolean(final),
      music: musicState,
      rows: rows.map(({ index, attempts, status, reason }) => ({ index, attempts, status, ...(reason ? { reason } : {}) }))
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
module.exports = { runWholeReview, measureMovie, reviewMixWindow, cutEdgeFindings, mergeVisual };
