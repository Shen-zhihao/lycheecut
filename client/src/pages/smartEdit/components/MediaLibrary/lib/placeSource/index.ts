// 由素材选段生成一次可撤销的上轨结果。所有校验完成后才交由界面写入。
import { transcriptSource, type FrameRange, type MultitrackTimeline } from '@/domain/multitrack';
import {
  emptyTimeline,
  snapFrame,
  splitClip,
  type TimelineClip,
  type TimelineTrack,
} from '@/domain/timeline';
import { collectionIds } from '@/pages/smartEdit/lib/clipCollections';
import { appendTrackAsset } from '@/lib/editorMedia';
import type { LocalAsset } from '@/native';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { clipProblem, trackAudible } from '@/pages/smartEdit/lib/timelineInteraction';

export type PlacementMode = 'append' | 'overlay' | 'insert';
type Placement = {
  slot: string;
  range: FrameRange;
  mode: PlacementMode;
  playheadFrame: number;
  snap: boolean;
  trackId?: string;
};

export function availableTracks(timeline: MultitrackTimeline, asset: LocalAsset) {
  const kind = asset.kind === 'audio' ? 'audio' : 'video';
  return timeline.tracks.filter(
    (track) =>
      track.kind === kind &&
      !track.locked &&
      !track.hidden &&
      !track.muted &&
      !track.id.startsWith('overlay_') &&
      (kind === 'video' || trackAudible(timeline, track))
  );
}

export function placementFrame(timeline: MultitrackTimeline, frame: number, snap: boolean) {
  if (!snap) return frame;
  const edges = [
    0,
    ...timeline.clips.flatMap((clip) => [clip.start, clip.start + clip.duration]),
    ...(timeline.markers ?? []).map((marker) => marker.frame),
  ];
  if (timeline.inFrame !== undefined) edges.push(timeline.inFrame);
  if (timeline.outFrame !== undefined) edges.push(timeline.outFrame);
  return snapFrame(frame, edges);
}

function overlayTrack(timeline: MultitrackTimeline, asset: LocalAsset, start: number, duration: number) {
  const kind = asset.kind === 'audio' ? 'audio' : 'video';
  const sameKind = timeline.tracks.filter((track) => track.kind === kind);
  const available = availableTracks(timeline, asset);
  // 轨道从底向上保存。新画面不能藏到同时出现的高层画面下面。
  for (const track of sameKind.slice(1).reverse()) {
    const busy = timeline.clips.some(
      (clip) => clip.track === track.id && clip.start < start + duration && start < clip.start + clip.duration
    );
    if (busy && !track.hidden && kind === 'video') break;
    if (!busy && available.includes(track)) return track;
  }
  if (timeline.tracks.length >= 8) throw Error('没有空闲的上层轨道，已达到 8 轨上限。');
  if (kind === 'audio' && timeline.tracks.some((track) => track.solo))
    throw Error('请先取消独奏，或选择空闲的独奏音频轨道。');
  const track: TimelineTrack = {
    id: crypto.randomUUID(),
    kind,
    name: (kind === 'video' ? '视频 ' : '音频 ') + (sameKind.length + 1),
    muted: false,
    hidden: false,
  };
  return track;
}

export function placeSource(
  { timeline = emptyTimeline(), assets, editing }: Pick<EditorController, 'timeline' | 'assets' | 'editing'>,
  { slot, range, mode, playheadFrame, snap, trackId }: Placement
) {
  const asset = assets[slot];
  if (!availableMedia(asset)) throw Error('请先重新关联工程素材。');
  const duration = range.end - range.start;
  if (
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    duration < 1 ||
    range.end > sourceFrames(asset)
  ) {
    throw Error('选段已超出素材范围，请重新标记入点和出点。');
  }
  if (mode !== 'append' && (!Number.isSafeInteger(playheadFrame) || playheadFrame < 0)) {
    throw Error('播放头位置无效，请重新定位。');
  }
  const next: MultitrackTimeline = { ...timeline };
  let start = mode === 'append' ? 0 : placementFrame(timeline, playheadFrame, snap);
  const tracks = availableTracks(timeline, asset);
  const track =
    mode === 'overlay'
      ? overlayTrack(timeline, asset, start, duration)
      : trackId
        ? tracks.find((item) => item.id === trackId)
        : tracks[0];
  if (!track) throw Error('请先添加或启用同类型的可编辑轨道。');
  if (!timeline.tracks.includes(track)) next.tracks = [...timeline.tracks, track];

  const lane = timeline.clips.filter((clip) => clip.track === track.id);
  if (mode === 'append') start = Math.max(0, ...lane.map((clip) => clip.start + clip.duration));
  const main = track === next.tracks.find((item) => item.kind === 'video');
  const touchesCaptions =
    main && editing.captions.some((caption) => caption.end > start / timeline.fps + 1e-7);
  if (mode === 'insert') {
    if (touchesCaptions) throw Error('插入会错开主轨关联字幕，请移到字幕末尾或改用叠放。');
    const moved = lane.filter((clip) => clip.start >= start).map((clip) => clip.id);
    if (collectionIds(timeline.clips, moved, undefined, true).length !== moved.length)
      throw Error('插入会拆散编组、复合片段或音画联动，请先展开并解除关联。');
    const crossing = lane.find((clip) => clip.start < start && start < clip.start + clip.duration);
    // 分割沿用核心的转场边界、源入点及特效处理，后半段与后续片段一起顺移。
    if (crossing) {
      if (crossing.groupId || crossing.compoundId) throw Error('插入会拆开编组或复合片段，请先解除关联。');
      const split = splitClip(timeline, crossing.id, start);
      for (const part of split.clips) {
        if (timeline.clips.includes(part)) continue;
        const problem = clipProblem(split, part, part, assets[part.asset]);
        if (problem) throw Error(problem);
      }
      next.clips = split.clips;
    }
    next.clips = next.clips.map((clip) =>
      clip.track === track.id && clip.start >= start ? { ...clip, start: clip.start + duration } : clip
    );
  }
  if (next.clips.length >= 100) throw Error('上轨后将超过 100 个片段，请先减少片段。');
  if (start + duration > 108000 || next.clips.some((clip) => clip.start + clip.duration > 108000)) {
    throw Error('上轨后将超过 60 分钟，请缩短选段或调整位置。');
  }
  const binding = appendTrackAsset(assets, asset);
  const clip: TimelineClip = {
    id: crypto.randomUUID(),
    asset: binding.slot,
    track: track.id,
    start,
    in: asset.kind === 'image' ? 0 : range.start,
    duration,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  };
  next.clips = [...next.clips, clip];
  const problem = clipProblem(next, clip, clip, asset);
  if (problem) throw Error(problem);
  if (main && !touchesCaptions && timeline.transcriptSource === transcriptSource(timeline, assets)) {
    next.transcriptSource = transcriptSource(next, binding.assets);
  }
  return { timeline: next, assets: binding.assets, clip, track };
}
