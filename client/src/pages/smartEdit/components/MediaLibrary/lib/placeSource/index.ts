// 由素材选段生成一次可撤销的上轨候选，覆盖候选同时给出受影响范围。
import { shiftMix, transcriptSource, type FrameRange, type MultitrackTimeline } from '@/domain/multitrack';
import {
  emptyTimeline,
  snapFrame,
  timelineLimits,
  type TimelineClip,
  type TimelineTrack,
} from '@/domain/timeline';
import { appendTrackAsset } from '@/lib/editorMedia';
import type { LocalAsset } from '@/native';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { clipProblem, trackAudible } from '@/pages/smartEdit/lib/timelineInteraction';
import { editProgram } from './programEdits.ts';
import { clipEnd, intersects, planTrackEdits, type OverwriteConflict } from './trackEdits.ts';

export type PlacementMode = 'append' | 'overlay' | 'insert' | 'overwrite';
export type PlacementAnchor = 'playhead' | 'sourceIn' | 'sourceOut';
export type SourceMapping = 'embedded' | 'picture' | 'separate' | 'audio';

type PlacementTiming = {
  range: FrameRange;
  playheadFrame: number;
  snap: boolean;
  anchor?: PlacementAnchor;
};
export type SourcePlacementOptions = PlacementTiming & {
  slot: string;
  mode: PlacementMode;
  mapping?: SourceMapping;
  trackId?: string;
  audioTrackId?: string;
};
export type SourcePlacementResult = Pick<EditorController, 'assets' | 'editing'> & {
  timeline: MultitrackTimeline;
  clip: TimelineClip;
  track: TimelineTrack;
  audioTrack?: TimelineTrack;
  overwrite?: {
    range: FrameRange;
    conflicts: OverwriteConflict[];
    removedCaptions: number;
  };
};

export function availableTracks(timeline: MultitrackTimeline, source: LocalAsset | TimelineTrack['kind']) {
  const kind = typeof source === 'string' ? source : source.kind === 'audio' ? 'audio' : 'video';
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
    ...timeline.clips.flatMap((clip) => [clip.start, clipEnd(clip)]),
    ...(timeline.markers ?? []).map((marker) => marker.frame),
  ];
  if (timeline.inFrame !== undefined) edges.push(timeline.inFrame);
  if (timeline.outFrame !== undefined) edges.push(timeline.outFrame);
  return snapFrame(frame, edges);
}

export function resolvePlacementRange(
  timeline: MultitrackTimeline,
  asset: LocalAsset,
  { range, playheadFrame, snap, anchor = 'playhead' }: PlacementTiming
) {
  const maxFrames = timeline.fps * timelineLimits.projectSeconds;
  let start: number;
  let source = range;
  if (anchor === 'playhead') {
    if (!Number.isSafeInteger(playheadFrame) || playheadFrame < 0)
      throw Error('播放头位置无效，请重新定位。');
    start = placementFrame(timeline, playheadFrame, snap);
  } else {
    const { inFrame, outFrame } = timeline;
    if (
      inFrame === undefined ||
      outFrame === undefined ||
      !Number.isSafeInteger(inFrame) ||
      !Number.isSafeInteger(outFrame) ||
      inFrame < 0 ||
      outFrame <= inFrame ||
      outFrame > maxFrames
    )
      throw Error('请在时间线上设置有效的节目入点和出点。');
    const duration = outFrame - inFrame;
    start = inFrame;
    source =
      anchor === 'sourceIn'
        ? { start: range.start, end: range.start + duration }
        : { start: range.end - duration, end: range.end };
  }
  if (
    !Number.isSafeInteger(source.start) ||
    !Number.isSafeInteger(source.end) ||
    source.start < 0 ||
    source.end <= source.start ||
    source.end > sourceFrames(asset, timeline.fps)
  )
    throw Error('选段已超出素材范围，请重新标记入点和出点。');
  const duration = source.end - source.start;
  if (start + duration > maxFrames) throw Error('上轨后将超过 120 分钟，请缩短选段或调整位置。');
  return { start, source, duration };
}

function overlayTrack(
  timeline: MultitrackTimeline,
  kind: TimelineTrack['kind'],
  start: number,
  duration: number
) {
  const sameKind = timeline.tracks.filter((track) => track.kind === kind);
  const available = availableTracks(timeline, kind);
  // 轨道从底向上保存。新画面不能藏到同时出现的高层画面下面。
  for (const track of sameKind.slice(1).reverse()) {
    const busy = timeline.clips.some(
      (clip) => clip.track === track.id && intersects(clip, start, start + duration)
    );
    if (busy && !track.hidden && kind === 'video') break;
    if (!busy && available.includes(track)) return track;
  }
  if (timeline.tracks.length >= timelineLimits.tracks) throw Error('没有空闲的上层轨道，已达到 24 轨上限。');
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
  options: SourcePlacementOptions
): SourcePlacementResult {
  const { slot, mode, mapping = 'embedded', trackId, audioTrackId } = options;
  const asset = assets[slot];
  if (!availableMedia(asset)) throw Error('请先重新关联工程素材。');
  if ((mapping === 'audio' || mapping === 'separate') && (asset.kind !== 'video' || asset.has_audio !== true))
    throw Error('该素材没有已确认可用的原声。');
  if (mapping === 'picture' && asset.kind !== 'video') throw Error('仅画面映射适用于视频素材。');
  const {
    source,
    duration,
    start: position,
  } = resolvePlacementRange(
    timeline,
    asset,
    mode === 'append'
      ? { ...options, anchor: 'playhead', playheadFrame: 0, snap: false }
      : mode === 'overlay'
        ? { ...options, anchor: 'playhead' }
        : options
  );
  const next: MultitrackTimeline = { ...timeline };
  const kind = asset.kind === 'audio' || mapping === 'audio' ? 'audio' : 'video';
  const targetTrack = (type: TimelineTrack['kind'], id?: string, upper = false) => {
    const tracks = availableTracks(next, type);
    const track = upper
      ? overlayTrack(next, type, position, duration)
      : id
        ? tracks.find((item) => item.id === id)
        : tracks[0];
    if (!track)
      throw Error(
        type === 'audio' ? '没有可编辑的音轨，请检查轨道状态或添加音轨。' : '请先添加或选择可编辑的视频轨道。'
      );
    if (!next.tracks.includes(track)) next.tracks = [...next.tracks, track];
    return track;
  };
  const track = targetTrack(
    kind,
    mapping === 'audio' ? (audioTrackId ?? trackId) : trackId,
    mode === 'overlay' && (mapping !== 'audio' || !audioTrackId)
  );
  const audioTrack = mapping === 'separate' ? targetTrack('audio', audioTrackId) : undefined;
  const targets = audioTrack ? [track, audioTrack] : [track];
  const lanes = timeline.clips.filter((clip) => targets.some((target) => target.id === clip.track));
  const start = mode === 'append' ? Math.max(0, ...lanes.map(clipEnd)) : position;
  const end = start + duration;
  if (mode === 'overlay' && lanes.some((item) => intersects(item, start, end)))
    throw Error('叠放范围与目标音轨已有片段重叠，请选择空闲音轨。');

  const trackEdits =
    mode === 'insert' || mode === 'overwrite'
      ? planTrackEdits(timeline, assets, targets, mode, start, duration)
      : undefined;
  if (trackEdits) next.clips = trackEdits.clips;
  if (mode === 'insert')
    Object.assign(
      next,
      shiftMix(
        next,
        [{ start, end: start, insert: duration }],
        new Set(targets.map((item) => item.id)),
        !!trackEdits?.affectsProgram
      )
    );
  if (next.clips.length + targets.length > timelineLimits.clips)
    throw Error('上轨后将超过 1000 个片段，请先减少片段。');
  const max = timeline.fps * timelineLimits.projectSeconds;
  if (end > max || next.clips.some((clip) => clipEnd(clip) > max))
    throw Error('上轨后将超过 120 分钟，请缩短选段或调整位置。');

  const binding = appendTrackAsset(assets, asset);
  const clip: TimelineClip = {
    id: crypto.randomUUID(),
    asset: binding.slot,
    track: track.id,
    start,
    in: asset.kind === 'image' ? 0 : source.start,
    duration,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
    ...(mapping === 'picture' && { audioMuted: true }),
    ...(audioTrack && { audioDetached: true }),
    // 渲染器允许无对应画面的分离原声，音轨可直接引用视频的音频流。
    ...(mapping === 'audio' && { detachedFrom: crypto.randomUUID() }),
  };
  const additions = [clip];
  if (audioTrack) {
    const { audioDetached, ...sound } = clip;
    additions.push({
      ...sound,
      id: crypto.randomUUID(),
      track: audioTrack.id,
      detachedFrom: clip.id,
      splitLinked: true,
    });
  }
  next.clips = [...next.clips, ...additions];
  for (const item of [...(trackEdits?.sliced ?? []), ...additions]) {
    const problem = clipProblem(next, item, item, binding.assets[item.asset]);
    if (problem) throw Error(problem);
  }

  const program =
    (mode === 'insert' || mode === 'overwrite') && trackEdits?.affectsProgram
      ? editProgram(next, editing, mode, start, duration)
      : undefined;
  const main = track === next.tracks.find((item) => item.kind === 'video');
  const appendAfterCaptions =
    (mode === 'append' || mode === 'overlay') &&
    main &&
    !editing.captions.some((caption) => caption.end > start / timeline.fps + 1e-7);
  if ((program || appendAfterCaptions) && timeline.transcriptSource !== undefined) {
    const nextSource = transcriptSource(next, binding.assets);
    if (timeline.transcriptSource === transcriptSource(timeline, assets)) next.transcriptSource = nextSource;
    else if (timeline.transcriptSource === nextSource) delete next.transcriptSource;
  }
  return {
    timeline: next,
    assets: binding.assets,
    editing: program?.editing ?? editing,
    clip,
    track,
    audioTrack,
    ...(mode === 'overwrite' && {
      overwrite: {
        range: { start, end },
        conflicts: trackEdits?.conflicts ?? [],
        removedCaptions: program?.removedCaptions ?? 0,
      },
    }),
  };
}
