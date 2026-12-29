// 为单个片段生成同一套画面和音频时钟。局部曲线只改变片内节奏，两端不漂移。
const analysis = require('./analysis-profile.cjs');
const { createSpeedRamp } = require('./runtime/speedRamp.js');
const MAX_TIMELINE_SECONDS = 7200;
const number = (value) => Number(value.toFixed(8));
function timelineFps({ fps = 30 }) {
  if (![24, 25, 30, 50, 60].includes(fps)) throw Error('多轨工程帧率不支持。');
  return fps;
}

// 素材入点与片段字段始终按工程帧率计。分析副本的输出帧率可以独立降低。
function clipClock(clip, effects, map, fps, projectFps = fps === analysis.FPS ? 30 : fps) {
  const origin = clip.start / projectFps,
    length = clip.duration / projectFps;
  const sourceFrames = clip.sourceDuration ?? clip.duration;
  const sourceLength = sourceFrames / projectFps;
  const rate = sourceLength / length;
  const base = map.toOutput(origin);
  const first = Math.round(base * fps);
  const frames = Math.max(
    1,
    Math.round(map.toOutput((clip.start + clip.duration) / projectFps) * fps) - first
  );
  const duration = frames / fps;
  const { sourceToTimeline, timelineToSource } = createSpeedRamp(effects);
  const nodes = effects.disabled ? undefined : effects.speedRamp;
  // 水平曲线的归一化时钟等于匀速，不为等速节点切开音频、重启保音调窗口。
  const speedRamp = nodes?.some((point) => point.speed !== nodes[0].speed) ? nodes : undefined;
  const local = (t) => origin + length * sourceToTimeline(t / length);
  const gain = (t) => map.at(local(t)).gain;
  const projectTime = (t) => map.toOutput(local(t)) - base;
  const end = projectTime(length);
  if (!(end > 0) || !Number.isFinite(rate) || rate <= 0) throw Error('片段变速时长无效。');
  // clock 的输入是轨道相对秒，供淡变和转场使用。解码时间戳和音频裁剪点使用素材秒。
  const clock = (t) => (t === length ? duration : (projectTime(t) * duration) / end);
  const points = [{ at: 0, out: 0, gain: gain(0) }];
  function interval(a, b, depth) {
    const from = clock(a),
      to = clock(b),
      startGain = gain(a),
      endGain = gain(b),
      mid = (a + b) / 2;
    const test = [0.25, 0.5, 0.75].some((u) => {
      const t = a + (b - a) * u;
      return (
        Math.abs(clock(t) - (from + (to - from) * u)) > (speedRamp ? 0.002 : 0.008) ||
        Math.abs(gain(t) - (startGain * (1 - u) + endGain * u)) > 0.035
      );
    });
    // 长片的自由曲线也按同一时间误差细分。源和输出两侧都要能容下两个采样。
    const canSplit = speedRamp
      ? Math.min((b - a) * rate, to - from) >= 2 / 48000
      : depth < 8 && b - a > 0.055;
    if (test && canSplit) {
      interval(a, mid, depth + 1);
      interval(mid, b, depth + 1);
    } else {
      const at = b === length ? sourceLength : b * rate;
      const previous = points.at(-1);
      // 极慢速下一个轨道采样可能只占不足一个素材采样，合并这种分界以免空段。
      if (
        b !== length &&
        Math.min(at - previous.at, to - previous.out, sourceLength - at, duration - to) < 1 / 48000
      )
        return;
      points.push({ at, out: to, gain: endGain });
    }
  }
  // 全局节点在轨道上，局部节点在素材上。统一回到素材播放顺序再分段，倒放已在解码时处理。
  const cuts = speedRamp ? speedRamp.slice(1, -1).map((point) => point.at * length) : [];
  for (const point of map.points) {
    const t = point.at - origin;
    if (t > 0 && t < length) cuts.push(length * timelineToSource(t / length));
  }
  let last = 0;
  for (const t of cuts.sort((a, b) => a - b)) {
    // 切口与控制点同帧时，浮点相减可能只差一个尾数。不要生成不足一个采样的音频段。
    if (t - last >= 1 / 48000 && length - t >= 1 / 48000) {
      interval(last, t, 0);
      last = t;
    }
  }
  interval(last, length, 0);
  // 连续线段用斜率差表达，避免嵌套条件改变切点时间。
  function piecewise(x, y, axis) {
    const terms = [String(number(points[0][y]))];
    let slope = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];
      const next = (b[y] - a[y]) / (b[x] - a[x]);
      if (Math.abs(next - slope) > 1e-8)
        terms.push(`(${Number((next - slope).toFixed(12))})*max(0,${axis}-${number(a[x])})`);
      slope = next;
    }
    return terms.join('+');
  }
  return {
    projectFps,
    fps,
    volumeRate: fps === analysis.FPS ? 300 : fps * 10,
    first,
    frames,
    duration,
    keepPitch: clip.keepPitch !== false,
    hasSpeedRamp: !!speedRamp,
    points,
    clock,
    get videoPTS() {
      // 纯音频无需生成画面表达式。fps 取同一时间戳的最后一帧，快放时向上对齐以保留入点。
      if (speedRamp) return rampVideoPTS(sourceFrames, length, clock, fps);
      const pts = piecewise('at', 'out', rate === 1 ? 'T' : `(round(T*${projectFps})/${projectFps})`);
      return rate === 1 ? pts : `(ceil((${pts})*${fps}-0.000001)+0.0000001)/${fps}`;
    },
    gain: piecewise('out', 'gain', 't'),
  };
}

// 解码已按工程帧率整帧取样。逐帧求首次生效的输出帧，相同取整结果的连续帧共用一条直线。
function rampVideoPTS(frames, length, clock, fps) {
  const runs = [];
  const tick = (i) => Math.ceil(clock((i * length) / frames) * fps - 1e-7);
  // setpts 还用 N = 帧数换算流结束时间，漏掉出点会使 fps 丢失最后一帧。
  for (let start = 0; start <= frames;) {
    const first = tick(start);
    let low = -Infinity,
      high = Infinity;
    let end = start + 1;
    for (; end <= frames; end++) {
      const delta = tick(end) - first;
      const min = Math.max(low, (delta - 0.5) / (end - start));
      const max = Math.min(high, (delta + 0.5) / (end - start));
      if (max - min < 1e-12) break;
      low = min;
      high = max;
    }
    const slope = end === start + 1 ? 0 : (low + high) / 2;
    runs.push({ start, text: slope ? `${first}+round((N-${start})*${slope})` : String(first) });
    start = end;
  }
  function expression(from, to) {
    if (to - from === 1) return runs[from].text;
    const mid = (from + to) >> 1;
    return `if(lt(N,${runs[mid].start}),${expression(from, mid)},${expression(mid, to)})`;
  }
  return `(${expression(0, runs.length)}+0.0000001)/${fps}`;
}

function tempoFilters(ratio, keepPitch, samples, available) {
  if (!Number.isFinite(ratio) || ratio <= 0) throw Error('音频变速区间无效，请核对控制点。');
  if (keepPitch === false && Math.abs(ratio - 1) > 0.000001)
    return {
      lead: 0,
      filters: ['asetrate=' + Math.round(48000 * ratio), 'aresample=48000', 'asetpts=PTS-STARTPTS'],
    };
  const factors = [];
  while (ratio > 2) {
    factors.push(2);
    ratio /= 2;
  }
  while (ratio < 0.5) {
    factors.push(0.5);
    ratio *= 2;
  }
  if (Math.abs(ratio - 1) > 0.000001) factors.push(number(ratio));
  if (!factors.length) return { lead: 0, filters: [] };

  // atempo 的重叠分析会提前读到短音。自由曲线逐级折回半窗作为前文，绝不越过素材入点。
  // 多级变速仅临时修改采样率标记，缩短累计分析窗口，处理后恢复 48 kHz，不重采样。
  const shortWindow = available !== undefined && factors.length > 1;
  const halfWindow = shortWindow ? 512 : 1024;
  const context = factors.reduceRight((tail, factor) => halfWindow + factor * tail, 0);
  const lead = Math.min(available ?? 0, Math.floor(samples / 2), Math.round(context));
  const tail = Math.min(2048, samples);
  const filters = [
    `aloop=loop=${Math.ceil(4096 / tail)}:size=${tail}:start=${samples + lead - tail}`,
    'asetpts=N/SR/TB',
    ...(shortWindow ? ['asetrate=24000'] : []),
    ...factors.map((factor) => 'atempo=' + factor),
    ...(shortWindow ? ['asetrate=48000'] : []),
    'asetpts=N/SR/TB',
  ];
  return { lead, filters };
}

function retimeAudio(graph, input, clock, index) {
  const segments = clock.points.slice(1);
  if (segments.length === 1) {
    const { at, out } = segments[0];
    const { filters } = tempoFilters(at / out, clock.keepPitch, Math.round(at * 48000));
    if (filters.length) filters.push('atrim=end_sample=' + Math.round(out * 48000));
    return [input, filters];
  }
  const outputs = segments.map((_, i) => `[piece${index}_${i}]`);
  graph.push(input + 'asplit=' + outputs.length + outputs.join(''));
  const timed = segments.map((end, i) => {
    const start = clock.points[i],
      label = `[timed${index}_${i}]`;
    const duration = end.out - start.out;
    const from = Math.round(start.at * 48000);
    const to = Math.round(end.at * 48000);
    const tempo = tempoFilters(
      (end.at - start.at) / duration,
      clock.keepPitch,
      to - from,
      clock.hasSpeedRamp ? from : undefined
    );
    const filters = [
      `atrim=start_sample=${from - tempo.lead}:end_sample=${to}`,
      'asetpts=PTS-STARTPTS',
      ...tempo.filters,
      'apad',
      'atrim=end_sample=' + Math.max(1, Math.round(end.out * 48000) - Math.round(start.out * 48000)),
    ];
    graph.push(outputs[i] + filters.join(',') + label);
    return label;
  });
  return [timed.join(''), [`concat=n=${timed.length}:v=0:a=1`]];
}
module.exports = { clipClock, retimeAudio, number, timelineFps, MAX_TIMELINE_SECONDS };
