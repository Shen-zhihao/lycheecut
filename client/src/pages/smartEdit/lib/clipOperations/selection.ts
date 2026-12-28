// 所选对象以工程片段为准，联动原声与画面共享一次校验、一次编辑。
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { TimelineClip, TimelineTrack } from '@/domain/timeline';
import type { LocalAsset } from '@/native';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { clipProblem } from '@/pages/smartEdit/lib/timelineInteraction';

export type ClipProject = Pick<EditorController, 'timeline' | 'editing' | 'assets'>;

export function currentTimeline(app: ClipProject) {
  if (!app.timeline) throw Error('请先打开多轨时间线。');
  return app.timeline;
}

export function editableTrack(timeline: MultitrackTimeline, id: string) {
  const track = timeline.tracks.find((item) => item.id === id);
  if (!track) throw Error('轨道已变化，请重新选择。');
  if (track.locked) throw Error('轨道已锁定，请先解锁。');
  return track;
}

export function clipKind(clip: TimelineClip, asset: LocalAsset): TimelineTrack['kind'] {
  return clip.detachedFrom || asset.kind === 'audio' ? 'audio' : 'video';
}

export function checkClip(timeline: MultitrackTimeline, assets: ClipProject['assets'], clip: TimelineClip) {
  const track = editableTrack(timeline, clip.track);
  const asset = assets[clip.asset];
  if (!availableMedia(asset)) throw Error('工程素材已离线或不可用，请重新关联。');
  if (!sourceFrames(asset)) throw Error('无法读取素材时长，请重新导入。');
  if (clip.detachedFrom !== undefined) {
    if (!clip.detachedFrom || asset.kind !== 'video' || !asset.has_audio)
      throw Error('分离的原声缺少对应的有声视频素材。');
    // 删除画面后原声仍独立可用，原画面存在时则必须仍是同一段已分离的视频。
    const source = timeline.clips.find((item) => item.id === clip.detachedFrom);
    if (
      source &&
      (!source.audioDetached ||
        source.asset !== clip.asset ||
        !timeline.tracks.some((item) => item.id === source.track && item.kind === 'video'))
    )
      throw Error('原画面已变化，请重新核对分离原声。');
  }
  const kind = clipKind(clip, asset);
  if (track.kind !== kind || (clip.audioDetached && (kind !== 'video' || asset.kind !== 'video')))
    throw Error('请选择与片段类型相同的轨道。');
  const { audioIn, audioOut, freeze } = clip.effects ?? {};
  if (
    [audioIn, audioOut, freeze].some(
      (frame) => frame !== undefined && (!Number.isSafeInteger(frame) || frame < 0)
    )
  )
    throw Error('声音淡变和定格帧必须使用非负整数帧。');
  const problem = clipProblem(timeline, clip, clip, asset);
  if (problem) throw Error(problem);
  return asset;
}

export function selectedClips(app: ClipProject, ids: string[]) {
  const timeline = currentTimeline(app);
  const selected = new Set(ids);
  if (!selected.size) throw Error('请先选择片段。');
  const clips = timeline.clips
    .filter((clip) => selected.has(clip.id))
    .sort((left, right) => left.start - right.start);
  if (clips.length !== selected.size) throw Error('片段已变化，请重新选择。');
  const assetIds = Object.fromEntries(
    clips.map((clip) => [clip.asset, checkClip(timeline, app.assets, clip).asset_id])
  );
  return { timeline, clips, assetIds };
}
