// 只生成片段编辑结果，由时间线统一确认、更新选区和记录撤销。
import { cleanMembership } from '@/pages/smartEdit/lib/clipCollections';
import type { MultitrackTimeline } from '@/domain/multitrack';
import { timelineLimits, type TimelineClip, type TimelineTrack } from '@/domain/timeline';
import {
  checkClip,
  clipKind,
  currentTimeline,
  editableTrack,
  selectedClips,
  type ClipProject,
} from './selection.ts';

export { joinClips } from './join.ts';
export { copyAttributes, pasteAttributes, type AttributeClipboard } from './attributes.ts';
export { closeAllGaps, rippleDeleteClips } from './ripple.ts';

export type ClipClipboard = {
  kind: TimelineTrack['kind'];
  clips: TimelineClip[];
  assetIds: Record<string, string>;
  preserveTracks?: boolean;
};

type AddedClips = { timeline: MultitrackTimeline; ids: string[] };

export function copyClips(app: ClipProject, ids: string[]): ClipClipboard {
  const { clips, assetIds } = selectedClips(app, ids);
  const kind = clipKind(clips[0], app.assets[clips[0].asset]);
  if (
    clips.length > 1 &&
    clips.every(
      (clip) =>
        (clip.compoundId && clip.compoundId === clips[0].compoundId) ||
        (clip.groupId && clip.groupId === clips[0].groupId)
    )
  ) {
    return { kind, clips: structuredClone(clips), assetIds, preserveTracks: true };
  }
  for (const clip of clips) {
    if (clipKind(clip, app.assets[clip.asset]) !== kind)
      throw Error('不同类型的片段请分开复制，或一起复制到各自轨尾。');
    if (
      clips.some(
        (other) =>
          other.track !== clip.track && other.start <= clip.start && other.start + other.duration > clip.start
      )
    )
      throw Error('跨轨重叠片段无法一起粘贴到单轨，请改用复制到轨尾。');
  }
  return { kind, clips: structuredClone(clips), assetIds };
}

function addCopies(
  app: ClipProject,
  clips: TimelineClip[],
  position: (clip: TimelineClip) => Pick<TimelineClip, 'track' | 'start'>
): AddedClips {
  const timeline = currentTimeline(app);
  if (timeline.clips.length + clips.length > timelineLimits.clips) throw Error('单工程最多 1000 个片段。');
  const ids = clips.map(() => crypto.randomUUID());
  const newIds = new Map(clips.map((clip, index) => [clip.id, ids[index]]));
  const groups = new Map<string, string>();
  const copies = clips.map((clip, index) => {
    const copy = { ...structuredClone(clip), ...position(clip), id: ids[index] };
    if (clip.detachedFrom) copy.detachedFrom = newIds.get(clip.detachedFrom) ?? clip.detachedFrom;
    if (clip.detachedFrom && !newIds.has(clip.detachedFrom)) delete copy.splitLinked;
    for (const field of ['groupId', 'compoundId', 'stemPair'] as const) {
      const previous = clip[field];
      if (!previous) continue;
      if (!groups.has(previous)) groups.set(previous, crypto.randomUUID());
      copy[field] = groups.get(previous);
    }
    return copy;
  });
  const next = { ...timeline, clips: [...timeline.clips, ...cleanMembership(copies)] };
  for (const copy of copies) {
    // 选区内部可保留叠化，但落点不能借任何一侧的淡入覆盖现有片段。
    if (
      timeline.clips.some(
        (item) =>
          item.track === copy.track &&
          item.start < copy.start + copy.duration &&
          copy.start < item.start + item.duration
      )
    )
      throw Error('粘贴位置已被占用，请选择足够的空白区域。');
    checkClip(next, app.assets, copy);
  }
  return { timeline: next, ids };
}

export function pasteClips(
  app: ClipProject,
  clipboard: ClipClipboard,
  trackId: string,
  frame: number
): AddedClips {
  const timeline = currentTimeline(app);
  if (clipboard.preserveTracks) {
    if (!clipboard.clips.some((c) => c.track === trackId)) throw Error('请在原组合所在的轨道上粘贴。');
    for (const clip of clipboard.clips) editableTrack(timeline, clip.track);
  } else if (editableTrack(timeline, trackId).kind !== clipboard.kind)
    throw Error('请选择与片段类型相同的目标轨道。');
  if (!Number.isSafeInteger(frame) || frame < 0) throw Error('请选择有效的时间线帧。');
  const { clips, assetIds } = clipboard;
  if (!clips.length) throw Error('请先复制片段。');
  for (const clip of clips) {
    if (!assetIds[clip.asset] || app.assets[clip.asset]?.asset_id !== assetIds[clip.asset])
      throw Error('剪贴板中的素材已变化，请重新复制。');
  }
  const first = Math.min(...clips.map((clip) => clip.start));
  return addCopies(app, clips, (clip) => ({
    track: clipboard.preserveTracks ? clip.track : trackId,
    start: frame + clip.start - first,
  }));
}

export function duplicateClips(app: ClipProject, ids: string[]): AddedClips {
  const { timeline, clips } = selectedClips(app, ids);
  if (clips.length > 1 && clips.some((c) => c.groupId || c.compoundId || c.splitLinked)) {
    const tracks = new Set(clips.map((c) => c.track));
    const offset =
      Math.max(...timeline.clips.filter((c) => tracks.has(c.track)).map((c) => c.start + c.duration)) -
      clips[0].start;
    return addCopies(app, clips, (clip) => ({ track: clip.track, start: clip.start + offset }));
  }
  const offsets = new Map<string, number>();
  return addCopies(app, clips, (clip) => {
    let offset = offsets.get(clip.track);
    if (offset === undefined) {
      const lane = timeline.clips.filter((item) => item.track === clip.track);
      offset = Math.max(...lane.map((item) => item.start + item.duration)) - clip.start;
      offsets.set(clip.track, offset);
    }
    return { track: clip.track, start: clip.start + offset };
  });
}

export function removeClips(app: ClipProject, ids: string[]): MultitrackTimeline {
  const { timeline, clips } = selectedClips(app, ids);
  return { ...timeline, clips: cleanMembership(timeline.clips.filter((clip) => !clips.includes(clip))) };
}

export function replaceClip(app: ClipProject, id: string, slot: string): MultitrackTimeline {
  const {
    timeline,
    clips: [clip],
  } = selectedClips(app, [id]);
  if (clip.stem) throw Error('请先恢复完整声音再替换素材。');
  if (clip.detachedFrom || clip.audioDetached) throw Error('画面与原声已分离，请先重新链接再替换。');
  if (clip.effects?.reframe && slot !== clip.asset) throw Error('请先移除智能构图，再替换为其他素材。');
  if (clip.effects?.subjectMask && slot !== clip.asset)
    throw Error('请先移除主体遮罩，再替换为其他视频素材。');
  const replacement = { ...clip, asset: slot, in: 0 };
  const asset = checkClip(timeline, app.assets, replacement);
  if (asset.kind !== app.assets[clip.asset].kind) throw Error('请选择同类型的工程素材。');
  return { ...timeline, clips: timeline.clips.map((item) => (item === clip ? replacement : item)) };
}
