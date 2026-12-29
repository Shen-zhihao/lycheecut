// 多轨时间线标记、区间和轨道开关统一使用工程源帧与轨道标识。
import type { Timeline, TimelineTrack } from '@/domain/timeline';
import { timelineRows } from '@/pages/smartEdit/lib/timelineRows';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

export {
  adjustClip,
  clipProblem,
  incomingOverlap,
  snapStart,
  volumePosition,
  type DragMode,
} from './drag.ts';
export { planRipple, type RippleMode } from './ripple.ts';

export type TimelineMarker = NonNullable<Timeline['markers']>[number];
export type RangePoint = 'in' | 'out' | 'clear';
export type TrackSwitch = 'muted' | 'hidden' | 'solo' | 'locked' | 'syncLocked';

export const markerColors = [
  { name: '蓝', color: '#2F5FD0' },
  { name: '绿', color: '#137343' },
  { name: '橙', color: '#B93B16' },
  { name: '紫', color: '#6B4FD8' },
  { name: '红', color: '#B23C58' },
];

export function markerAt(timeline: Timeline, frame: number): TimelineMarker {
  const markers = timeline.markers ?? [];
  return (
    markers.find((marker) => marker.frame === frame) ?? {
      id: crypto.randomUUID(),
      frame,
      label: '标记 ' + (markers.length + 1),
      color: markerColors[markers.length % markerColors.length].color,
    }
  );
}

export function setRangePoint(timeline: Timeline, point: RangePoint, frame: number): Timeline {
  const next = { ...timeline };
  if (point === 'clear') {
    delete next.inFrame;
    delete next.outFrame;
  } else if (point === 'in') {
    next.inFrame = frame;
    if (next.outFrame !== undefined && next.outFrame <= frame) delete next.outFrame;
  } else {
    next.outFrame = frame + 1;
    if (next.inFrame !== undefined && next.inFrame > frame) delete next.inFrame;
  }
  return next;
}

export function loopFrames({ inFrame, outFrame, fps }: Timeline, map: EditorController['timeMap']) {
  if (
    inFrame === undefined ||
    outFrame === undefined ||
    inFrame < 0 ||
    outFrame <= inFrame ||
    inFrame >= Math.round(map.sourceDuration * fps)
  )
    return;
  const total = Math.max(1, Math.round(map.duration * fps));
  const start = Math.min(total - 1, Math.round(map.toOutput(inFrame / fps) * fps));
  const end = Math.min(total, Math.max(start + 1, Math.ceil(map.toOutput(outFrame / fps) * fps - 1e-7)));
  return { start, end };
}

export function editingRows(
  timeline: Timeline,
  assets: EditorController['assets'],
  map: EditorController['timeMap'],
  selected: string
) {
  const rows = timelineRows(timeline, assets, map, selected);
  // 旧投影会折叠未使用的默认轨。清空最后一段后仍要能关闭独奏或解除锁定。
  for (const [index, track] of timeline.tracks.entries()) {
    if ((!track.locked && !track.solo) || rows.some((row) => row.track === track)) continue;
    const below = rows.findIndex((row) => row.track && timeline.tracks.indexOf(row.track) < index);
    rows.splice(below < 0 ? rows.length : below, 0, {
      id: track.id,
      track,
      name: track.name,
      kind: track.kind,
      items: [],
      badge: track.kind === 'video' ? 'V' : 'A',
    });
  }
  // 后入的画面显示在叠化上层，不依赖导入顺序。
  for (const row of rows) row.items.sort((a, b) => a.start - b.start);
  return rows;
}

export function toggleTrack(timeline: Timeline, id: string, field: TrackSwitch): Timeline {
  const track = timeline.tracks.find((item) => item.id === id);
  if (!track || (track.locked && field !== 'locked')) return timeline;
  const tracks = timeline.tracks.map((item) => (item !== track ? item : { ...item, [field]: !item[field] }));
  return { ...timeline, tracks };
}

export function trackAudible(timeline: Timeline, track: TimelineTrack) {
  return !track.muted && (track.solo === true || !timeline.tracks.some((item) => item.solo));
}
