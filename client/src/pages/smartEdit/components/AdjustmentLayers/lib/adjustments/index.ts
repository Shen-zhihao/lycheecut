// 调整图层使用时间线源帧的左闭右开区间，不改变片段、素材或轨道。
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { Timeline, TimelineAdjustment } from '@/domain/timeline';
import type { TimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

export type AdjustmentDraft = Omit<TimelineAdjustment, 'id'>;

export function layerEnabled(layer: AdjustmentDraft) {
  return !layer.disabled && !layer.effects.disabled;
}

export function setLayerEnabled(layer: AdjustmentDraft, enabled: boolean): AdjustmentDraft {
  const effects = { ...layer.effects };
  delete effects.disabled;
  return { ...layer, disabled: !enabled, effects };
}

export const adjustmentLimit = 8;
const nameLimit = 80;

// 单位、步长沿用片段调色，提交时沿用渲染器的数值上下限。
export const adjustmentParameters = [
  { channel: 'exposure', label: '曝光', min: -2, max: 2, step: 0.05, unit: 'EV' },
  { channel: 'contrast', label: '对比度', min: -100, max: 100 },
  { channel: 'saturation', label: '饱和度', min: -100, max: 100 },
  { channel: 'temperature', label: '色温', min: -100, max: 100 },
  { channel: 'tint', label: '色调', min: -100, max: 100 },
  { channel: 'grain', label: '颗粒', min: 0, max: 100, unit: '%' },
] as const;

export function timelineFrames(timeline: Timeline) {
  return Math.min(
    3600 * timeline.fps,
    Math.max(0, ...timeline.clips.map((clip) => clip.start + clip.duration))
  );
}

export function newAdjustment(
  timeline: Timeline,
  selectedIds: readonly string[],
  frame: number
): AdjustmentDraft | undefined {
  const { inFrame, outFrame, clips, adjustments = [] } = timeline;
  const total = timelineFrames(timeline);
  if (!total) return;
  let start = frame;
  let end = total;
  if (
    inFrame !== undefined &&
    outFrame !== undefined &&
    inFrame >= 0 &&
    inFrame < outFrame &&
    outFrame <= total
  ) {
    start = inFrame;
    end = outFrame;
  } else {
    const selected = clips.filter((clip) => selectedIds.includes(clip.id));
    if (selected.length) {
      start = Math.min(...selected.map((clip) => clip.start));
      end = Math.max(...selected.map((clip) => clip.start + clip.duration));
    }
  }
  if (!Number.isSafeInteger(start) || start < 0 || start >= end) return;
  let index = 1;
  while (adjustments.some((item) => item.name === '调整图层 ' + index)) index++;
  return { name: '调整图层 ' + index, start, duration: end - start, effects: {} };
}

export function adjustmentProblem(timeline: Timeline, draft: AdjustmentDraft) {
  const { name, start, duration, effects } = draft;
  if (!name.trim() || Array.from(name.trim()).length > nameLimit || /[\r\n]/u.test(name))
    return '请输入 1 至 ' + nameLimit + ' 个字符的单行图层名称。';
  const total = timelineFrames(timeline);
  if (!Number.isSafeInteger(start) || start < 0 || start >= total) return '起点必须是时间线内的整数帧。';
  if (!Number.isSafeInteger(duration) || duration < 1 || start + duration > total)
    return '时长必须是 1 至 ' + (total - start) + ' 之间的整数帧。';
  for (const { channel, label, min, max } of adjustmentParameters) {
    const value = effects[channel];
    if (value !== undefined && (!Number.isFinite(value) || value < min || value > max))
      return label + '超出范围，请输入 ' + min + ' 至 ' + max + ' 之间的数值。';
  }
  return '';
}

export type AdjustmentChange =
  | { kind: 'save'; original?: TimelineAdjustment; draft: AdjustmentDraft }
  | { kind: 'remove'; original: TimelineAdjustment };

export function applyAdjustment(timeline: MultitrackTimeline, change: AdjustmentChange): MultitrackTimeline {
  const layers = timeline.adjustments ?? [];
  const { original } = change;
  if (original && !layers.includes(original)) throw Error('图层已变化，请重新选择。');
  if (change.kind === 'remove') {
    const next = { ...timeline };
    if (layers.length === 1) delete next.adjustments;
    else next.adjustments = layers.filter((layer) => layer !== original);
    return next;
  }

  if (!original && layers.length >= adjustmentLimit) throw Error('最多可添加 8 个调整图层。');
  const { draft } = change;
  const problem = adjustmentProblem(timeline, draft);
  if (problem) throw Error(problem);
  const name = draft.name.trim();
  if (
    original &&
    original.name === name &&
    original.start === draft.start &&
    original.duration === draft.duration &&
    layerEnabled(original) === layerEnabled(draft) &&
    adjustmentParameters.every(
      ({ channel }) => (original.effects[channel] ?? 0) === (draft.effects[channel] ?? 0)
    )
  )
    return timeline;

  const edited = { ...draft, name, id: original?.id ?? crypto.randomUUID() };
  return {
    ...timeline,
    adjustments: original
      ? layers.map((layer) => (layer === original ? edited : layer))
      : [...layers, edited],
  };
}

type Interval = Pick<TimelineAdjustment, 'start' | 'duration'>;

export function outputRange(range: Interval, map: Pick<TimeMap, 'toOutput'>) {
  return {
    start: Math.round(map.toOutput(range.start / 30) * 30),
    end: Math.round(map.toOutput((range.start + range.duration) / 30) * 30),
  };
}

export function affectedClips(timeline: Timeline, range: Interval) {
  const visible = timeline.tracks.filter((track) => track.kind === 'video' && !track.hidden);
  return timeline.clips.filter(
    (clip) =>
      !clip.disabled &&
      visible.some((track) => track.id === clip.track) &&
      clip.start < range.start + range.duration &&
      clip.start + clip.duration > range.start
  ).length;
}

export function adjustmentBounds(range: Interval, map: Pick<TimeMap, 'toOutput'>, pxSec: number) {
  const left = map.toOutput(range.start / 30) * pxSec;
  const right = map.toOutput((range.start + range.duration) / 30) * pxSec;
  return { left, width: Math.max(3, right - left) };
}

export function adjustmentBars(timeline: Timeline, map: Pick<TimeMap, 'toOutput'>, pxSec: number) {
  // 只为显示分行，不改相叠图层在工程中的合成顺序。
  const layers = [...(timeline.adjustments ?? [])].sort((first, second) => first.start - second.start);
  const ends: number[] = [];
  return layers.map((layer) => {
    const { left, width } = adjustmentBounds(layer, map, pxSec);
    const available = ends.findIndex((end) => end <= left);
    const row = available === -1 ? ends.length : available;
    ends[row] = left + width;
    return { layer, left, width, row };
  });
}
