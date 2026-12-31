// 多轨图文和附加字幕使用与源片段相同的半开帧区间。
import type { Timeline } from '../../editor-core/src/timeline';
import type { TimelineGraphic } from './graphics';
import type { Editing } from './editing';

type Cut = { start: number; end: number };
export function frameAfterCuts(frame: number, ordered: readonly Cut[]): number;
export function shiftProgramPoints(timeline: Timeline, ordered: readonly Cut[], total: number): Timeline;
export function cutGraphics(
  graphics: TimelineGraphic[] | undefined,
  ordered: readonly Cut[]
): TimelineGraphic[] | undefined;
export function shiftLanguageCaptions(
  editing: Editing,
  ranges: readonly Cut[],
  fps: number
): Pick<Editing, 'caption_tracks'>;
