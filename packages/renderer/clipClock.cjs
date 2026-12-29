// 为单个片段生成同一套画面和音频时钟。局部曲线只改变片内节奏，两端不漂移。
const analysis = require('./analysis-profile.cjs');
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
  const sourceLength = (clip.sourceDuration ?? clip.duration) / projectFps;
  const rate = sourceLength / length;
  const base = map.toOutput(origin);
  const first = Math.round(base * fps);
  const frames = Math.max(
    1,
    Math.round(map.toOutput((clip.start + clip.duration) / projectFps) * fps) - first
  );
  const duration = frames / fps;
  const bend = effects.ramp === 'slowMiddle' ? -0.52 : effects.ramp === 'fastMiddle' ? 0.52 : 0;
  const local = (t) => t + (length * bend * Math.sin((2 * Math.PI * t) / length)) / (2 * Math.PI);
  const projectTime = (t) => map.toOutput(origin + local(t)) - base;
  const end = projectTime(length);
  if (!(end > 0) || !Number.isFinite(rate) || rate <= 0) throw Error('片段变速时长无效。');
  // clock 的输入是轨道相对秒，供淡变和转场使用。解码时间戳和音频裁剪点使用素材秒。
  const clock = (t) => (t === length ? duration : (projectTime(t) * duration) / end);
  const points = [{ at: 0, out: 0, gain: map.at(origin).gain }];
  function interval(a, b, depth) {
    const from = clock(a),
      to = clock(b),
      mid = (a + b) / 2;
    const test = [0.25, 0.5, 0.75].some((u) => {
      const t = a + (b - a) * u;
      const gain = map.at(origin + t).gain;
      return (
        Math.abs(clock(t) - (from + (to - from) * u)) > 0.008 ||
        Math.abs(gain - (map.at(origin + a).gain * (1 - u) + map.at(origin + b).gain * u)) > 0.035
      );
    });
    if (test && depth < 8 && b - a > 0.055) {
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
      points.push({ at, out: to, gain: map.at(origin + b).gain });
    }
  }
  let last = 0;
  for (const point of map.points) {
    const t = point.at - origin;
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
  // fps 取同一时间戳的最后一帧。向上对齐到画面首次生效的输出帧，避免快放跳过入点。
  const pts = piecewise('at', 'out', rate === 1 ? 'T' : `(round(T*${projectFps})/${projectFps})`);
  return {
    projectFps,
    fps,
    volumeRate: fps === analysis.FPS ? 300 : fps * 10,
    first,
    frames,
    duration,
    keepPitch: clip.keepPitch !== false,
    points,
    clock,
    videoPTS: rate === 1 ? pts : `(ceil((${pts})*${fps}-0.000001)+0.0000001)/${fps}`,
    gain: piecewise('out', 'gain', 't'),
  };
}

function tempoFilters(ratio, keepPitch, samples) {
  if (!Number.isFinite(ratio) || ratio <= 0) throw Error('音频变速区间无效，请核对控制点。');
  if (keepPitch === false && Math.abs(ratio - 1) > 0.000001)
    return ['asetrate=' + Math.round(48000 * ratio), 'aresample=48000', 'asetpts=PTS-STARTPTS'];
  const filters = [];
  while (ratio > 2) {
    filters.push('atempo=2');
    ratio /= 2;
  }
  while (ratio < 0.5) {
    filters.push('atempo=0.5');
    ratio *= 2;
  }
  if (Math.abs(ratio - 1) > 0.000001) filters.push('atempo=' + number(ratio));
  if (filters.length) {
    // atempo 需要片尾之后的分析窗口。仅在本段内延拓末尾样本，输出再按绝对采样边界裁齐。
    const tail = Math.min(2048, samples);
    filters.unshift(
      `aloop=loop=${Math.ceil(4096 / tail)}:size=${tail}:start=${samples - tail}`,
      'asetpts=N/SR/TB'
    );
    filters.push('asetpts=N/SR/TB');
  }
  return filters;
}

function retimeAudio(graph, input, clock, index) {
  const segments = clock.points.slice(1);
  if (segments.length === 1) {
    const { at, out } = segments[0];
    const filters = tempoFilters(at / out, clock.keepPitch, Math.round(at * 48000));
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
    const filters = [
      `atrim=start_sample=${from}:end_sample=${to}`,
      'asetpts=PTS-STARTPTS',
      ...tempoFilters((end.at - start.at) / duration, clock.keepPitch, to - from),
      'apad',
      'atrim=end_sample=' + Math.max(1, Math.round(end.out * 48000) - Math.round(start.out * 48000)),
    ];
    graph.push(outputs[i] + filters.join(',') + label);
    return label;
  });
  return [timed.join(''), [`concat=n=${timed.length}:v=0:a=1`]];
}
module.exports = { clipClock, retimeAudio, number, timelineFps, MAX_TIMELINE_SECONDS };
