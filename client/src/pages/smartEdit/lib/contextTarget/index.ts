// 右键在打开时固定源帧、显示帧和命中对象，不改变播放头或工程内容。
import type { TimelineClip } from '@/domain/timeline';
import type { TrackItem, TrackRow } from '@/pages/smartEdit/lib/timelineRows';

export type ClipPart = 'in' | 'out' | 'transition' | 'gain' | 'fadeIn' | 'fadeOut';
export type SelectionMode = 'context' | 'toggle' | 'range' | 'single';
export type MenuTarget = {
  point: { x: number; y: number };
  frame: number;
  outputFrame: number;
  playhead: number;
  playheadOutput: number;
  row?: TrackRow;
  item?: TrackItem;
  part?: ClipPart;
  revision: string;
  tab: string;
  origin: HTMLElement;
};
export function contextPosition(x: number, left: number, pxSec: number, toSource: (time: number) => number) {
  const outputFrame = Math.max(0, Math.round(((x - left) * 30) / pxSec));
  const frame = Math.round(toSource(outputFrame / 30) * 30);
  return { frame, outputFrame };
}
export function hitPart(
  control: ClipPart | undefined,
  x: number,
  width: number,
  overlapWidth: number
): ClipPart | undefined {
  if (control) return control;
  const edge = Math.min(6, width / 4);
  if (x <= edge) return 'in';
  if (x >= width - edge) return 'out';
  if (x < overlapWidth) return 'transition';
}
export function adjacentGap(clips: readonly TimelineClip[], trackId: string, frame: number) {
  const lane = clips.filter((item) => item.track === trackId);
  if (lane.some((c) => c.start <= frame && c.start + c.duration > frame)) return;
  const next = lane.filter((c) => c.start > frame).sort((a, b) => a.start - b.start)[0];
  if (!next) return;
  const start = Math.max(0, ...lane.filter((c) => c.start < next.start).map((c) => c.start + c.duration));
  if (next.start > start) return { start, end: next.start, nextId: next.id };
}
export function selectionFor(
  clips: readonly TimelineClip[],
  selected: readonly string[],
  id: string,
  mode: SelectionMode
) {
  const target = clips.find((c) => c.id === id);
  if (!target) return [];
  const available = new Set(clips.map((c) => c.id));
  const ids = selected.filter((item) => available.has(item));
  if (mode === 'context' && ids.includes(id)) return ids;
  if (mode === 'toggle') return ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id];
  if (mode === 'range') {
    const first = clips.find((c) => c.id === ids[0]);
    if (first && first.track === target.track) {
      const start = Math.min(first.start, target.start),
        end = Math.max(first.start, target.start);
      return clips
        .filter((c) => c.track === first.track && c.start >= start && c.start <= end)
        .sort((a, b) => (first.start <= target.start ? a.start - b.start : b.start - a.start))
        .map((c) => c.id);
    }
  }
  return [id];
}
export function contextKey(event: { key: string; shiftKey: boolean }) {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}
