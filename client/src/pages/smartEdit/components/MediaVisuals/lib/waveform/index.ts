// 将素材峰值投影到可见片段的输出坐标，按真实峰值绘制上下对称的闭合轮廓。
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import type { projectMediaWindow, TrackItem } from '@/pages/smartEdit/lib/timelineRows';

type EnvelopePoint = { x: number; height: number };

export function waveformPath(
  peaks: readonly number[],
  projection: ReturnType<typeof projectMediaWindow>,
  item: Pick<TrackItem, 'clip' | 'originalAudio' | 'timeMap' | 'fps'>,
  width: number
) {
  const { from, until, left, span, reverse, outputAt, timelineAt } = projection;
  if (!peaks.length || until <= from || !Number.isFinite(width) || width <= 0) return '';
  const { clip, originalAudio, timeMap } = item;
  const effects = clip?.effects?.disabled ? undefined : clip?.effects;
  const volume = effects?.keyframes?.volume;
  const offset = (effects?.keyframeOffset ?? 0) - (clip?.start ?? 0);
  const step = (until - from) / peaks.length;
  const position = (source: number) =>
    Math.min(width, Math.max(0, ((outputAt(source) - left) * width) / span));
  const columns: (EnvelopePoint & { first: number; end: number })[] = [];
  for (let i = 0; i < peaks.length; i++) {
    const index = reverse ? peaks.length - 1 - i : i;
    const peak = peaks[index];
    if (!Number.isFinite(peak) || peak < 0) return '';
    const source = from + (index + 0.5) * step;
    const time = timelineAt(source);
    const frame = time * (item.fps ?? 30) + offset;
    const db = sampleKeyframes(
      volume,
      Math.abs(frame - Math.round(frame)) < 1e-7 ? Math.round(frame) : frame,
      clip?.volume_db ?? 0
    );
    const gain = originalAudio && timeMap ? timeMap.at(time).gain : 1;
    const height = Math.min(1, peak * gain * 10 ** (db / 20)) * 100;
    const x = position(source);
    // 缩小时同一像素列只保留实测最大值及它的时间，不平均掉瞬态。
    const previous = columns.at(-1);
    if (previous && Math.floor(x) === Math.floor(previous.x)) {
      previous.end = i + 1;
      if (height > previous.height) {
        previous.x = x;
        previous.height = height;
      }
    } else columns.push({ x, height, first: i, end: i + 1 });
  }
  if (!columns.some((point) => point.height > 0)) return '';
  const boundary = (index: number) => position(from + (reverse ? peaks.length - index : index) * step);
  const contour: EnvelopePoint[] = [];
  for (const [index, point] of columns.entries()) {
    if (point.height) contour.push(point);
    else {
      // 连续静音仅保留左右边界。相邻的峰不能把静音区间重新填满。
      if (columns[index - 1]?.height !== 0) contour.push({ x: boundary(point.first), height: 0 });
      if (columns[index + 1]?.height !== 0) contour.push({ x: boundary(point.end), height: 0 });
    }
  }
  const first = contour[0];
  const last = contour[contour.length - 1];
  if (first.x > 0) contour.unshift({ x: 0, height: first.height });
  if (last.x < width) contour.push({ x: width, height: last.height });

  // 控制点只在相邻采样之间水平延伸，柔化轮廓且不会超出实际峰值。
  const round = (value: number) => Math.round(value * 1000) / 1000;
  function edge(direction: 1 | -1) {
    let current = direction === 1 ? 0 : contour.length - 1;
    let path = `${round(contour[current].x)} ${round(direction * contour[current].height)}`;
    for (current += direction; current >= 0 && current < contour.length; current += direction) {
      const a = contour[current - direction];
      const b = contour[current];
      const middle = round((a.x + b.x) / 2);
      const y = round(direction * b.height);
      path +=
        a.height === b.height
          ? `H${round(b.x)}`
          : `C${middle} ${round(direction * a.height)} ${middle} ${y} ${round(b.x)} ${y}`;
    }
    return path;
  }
  return `M${edge(1)}L${edge(-1)}Z`;
}
