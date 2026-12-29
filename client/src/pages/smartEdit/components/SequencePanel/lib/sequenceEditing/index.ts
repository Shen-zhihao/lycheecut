// 校验子序列的输出帧区间，并将父时间线上的拖动换算为工程源帧。
import { timelineLimits, type SequenceInstance, type TimelineFps } from '@/domain/timeline';
import type { SequenceChoice } from '@/pages/smartEdit/components/SequencePanel';
import {
  extendedOutput,
  extendedSource,
  type TimeMap,
} from '@/pages/smartEdit/lib/timelineInteraction/runtime';

export type SequenceEdge = 'left' | 'right' | 'move';

export function choiceProblem(choice: SequenceChoice) {
  if (choice.problem) return choice.problem;
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(choice.id)) return '子序列标识无效';
  if (!Number.isSafeInteger(choice.frames) || choice.frames < 1) return '子序列没有可用画面';
  return '';
}

export function sequenceProblem(
  instance: Omit<SequenceInstance, 'id'>,
  choice: SequenceChoice | undefined,
  fps: TimelineFps
) {
  if (!choice || choice.id !== instance.sourceId) return '找不到子序列';
  const problem = choiceProblem(choice);
  if (problem) return problem;
  const { start, in: sourceIn, duration, volumeDb = 0 } = instance;
  const maximum = fps * timelineLimits.projectSeconds;
  const sourceEnd = Math.min(maximum, choice.frames);
  if (!Number.isSafeInteger(start) || start < 0) return '起点需为非负整数帧';
  if (!Number.isSafeInteger(sourceIn) || sourceIn < 0 || sourceIn >= sourceEnd)
    return '源起点需在第 0 至 ' + (sourceEnd - 1) + ' 帧之间';
  if (!Number.isSafeInteger(duration) || duration < 1) return '时长需为正整数帧';
  if (sourceIn + duration > sourceEnd) return '源区间越界，最多可用 ' + (sourceEnd - sourceIn) + ' 帧';
  if (start + duration > maximum) return '超出父时间线时长上限';
  if (!Number.isFinite(volumeDb) || volumeDb < -60 || volumeDb > 12) return '音量应在 -60 至 12 dB 之间';
  return '';
}

export function dragSequence(
  instance: SequenceInstance,
  choice: SequenceChoice | undefined,
  edge: SequenceEdge,
  delta: number,
  map: TimeMap,
  fps: TimelineFps,
  pxSec: number
) {
  if (!choice || !delta) return instance;
  const { start, duration } = instance;
  const end = start + duration;
  const anchor = edge === 'right' ? end : start;
  const output = extendedOutput(map, anchor / fps) + delta / pxSec;
  const frame = Math.round(extendedSource(map, Math.max(0, output)) * fps);
  const maximum = fps * timelineLimits.projectSeconds;
  const next = { ...instance };
  if (edge === 'move') next.start = Math.max(0, Math.min(maximum - duration, frame));
  else if (edge === 'left') {
    next.start = Math.max(0, start - instance.in, Math.min(end - 1, frame));
    next.in = instance.in + next.start - start;
    next.duration = end - next.start;
  } else {
    const available = Math.min(maximum - start, Math.min(maximum, choice.frames) - instance.in);
    if (duration > available && frame >= end) return instance;
    next.duration = Math.min(available, Math.max(1, frame - start));
  }
  if (next.start === start && next.duration === duration) return instance;
  return sequenceProblem(next, choice, fps) ? instance : next;
}
