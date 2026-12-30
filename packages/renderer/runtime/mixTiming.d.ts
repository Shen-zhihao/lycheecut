// 自动化的源帧读写和随动操作。
import type { MixPoint, Timeline } from '../../editor-core/src/timeline';
export function mixAt(points: MixPoint[], frame: number): MixPoint;
export function shiftMix(
  timeline: Timeline,
  cuts: readonly { start: number; end: number; insert?: number }[],
  trackIds?: ReadonlySet<string>,
  program?: boolean
): Partial<Pick<Timeline, 'tracks' | 'master'>>;
