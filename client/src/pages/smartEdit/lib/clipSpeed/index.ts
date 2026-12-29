// 恒速只改轨道占时，逐次调整始终从同一段已裁好的素材计算。
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { KeyframeChannel, TimelineClip } from '@/domain/timeline';
import { collectionIds } from '@/pages/smartEdit/lib/clipCollections';
import {
  checkClip,
  selectedClips,
  type ClipProject,
} from '@/pages/smartEdit/lib/clipOperations/selection.ts';
import { retimeCaptions } from './captions.ts';

export type ClipSpeedChange = ({ speed: number; duration?: never } | { duration: number; speed?: never }) & {
  keepPitch?: boolean;
  moveFollowing?: boolean;
};

export type ClipSpeedPlan = {
  timeline: MultitrackTimeline;
  editing: ClipProject['editing'];
  speed: number;
  duration: number;
  moved: number;
  captions: number;
};

function resizeClip(clip: TimelineClip, duration: number, keepPitch: boolean): TimelineClip {
  const source = clip.sourceDuration ?? clip.duration;
  const next = { ...clip, duration };
  if (source === duration) delete next.sourceDuration;
  else next.sourceDuration = source;
  if (keepPitch) delete next.keepPitch;
  else next.keepPitch = false;
  if (duration === clip.duration || !clip.effects) return next;

  const effects = { ...clip.effects };
  if (effects.regionMask?.keyframes?.length) {
    const keys = effects.regionMask.keyframes.map((key) => ({
      ...key,
      frame: Math.round((key.frame * (duration - 1)) / Math.max(1, clip.duration - 1)),
    }));
    if (keys.some((key, index) => key.frame >= duration || (index > 0 && key.frame <= keys[index - 1].frame)))
      throw Error('变速后蒙版关键帧重合或越界，请先精简轨迹。');
    effects.regionMask = { ...effects.regionMask, keyframes: keys };
  }
  if (effects.keyframes) {
    const channels = { ...effects.keyframes };
    for (const key of Object.keys(channels) as KeyframeChannel[]) {
      const points = channels[key];
      if (!points?.length) continue;
      if (effects.keyframeOffset || points.some((point) => point.frame < 0 || point.frame >= clip.duration))
        throw Error('分割片段的关键帧跨越片段边界，请先整理关键帧。');
      const scaled = points.map((point) => ({
        ...point,
        frame: Math.round((point.frame * (duration - 1)) / Math.max(1, clip.duration - 1)),
      }));
      if (scaled.some((point, index) => index > 0 && point.frame <= scaled[index - 1].frame))
        throw Error('变速后关键帧会重合，请减少关键帧或延长片段。');
      channels[key] = scaled;
    }
    effects.keyframes = channels;
  }
  if (effects.freeze !== undefined) {
    // 与渲染端采用相同的向下取整规则，避免恢复时定格在相邻画面。
    const frame = Math.floor((effects.freeze * source) / clip.duration);
    const local = Math.ceil((frame * duration) / source);
    if (Math.floor((local * source) / duration) !== frame)
      throw Error('变速后无法保留当前定格画面，请先取消定格。');
    effects.freeze = local;
  }
  if (effects.motion && effects.motion !== 'still' && effects.motionLength !== undefined) {
    if (effects.motionOffset || effects.motionLength !== clip.duration)
      throw Error('运动进度跨越片段边界，请先重置运动进度。');
    effects.motionLength = duration;
  }
  return { ...next, effects };
}

export function planClipSpeed(app: ClipProject, id: string, change: ClipSpeedChange): ClipSpeedPlan {
  const {
    timeline,
    clips: [clip],
  } = selectedClips(app, [id]);
  if (app.assets[clip.asset].kind === 'image') throw Error('图片请直接调整显示时长。');
  if (
    [change.keepPitch, change.moveFollowing].some((flag) => flag !== undefined && typeof flag !== 'boolean')
  )
    throw Error('保持音调和移动后续片段的开关无效。');
  const source = clip.sourceDuration ?? clip.duration;
  let duration: number;
  if (change.speed !== undefined) {
    if (!Number.isFinite(change.speed) || change.speed < 0.1 || change.speed > 100)
      throw Error('请输入 0.1 至 100 之间的倍率。');
    if (source < change.speed) throw Error('变速后不足一帧，请降低倍率。');
    duration = Math.max(Math.ceil(source / 100), Math.round(source / change.speed));
  } else {
    duration = change.duration;
    if (!Number.isSafeInteger(duration) || duration < 1) throw Error('占用时长须为正整数帧。');
    if (source * 10 < duration || source > 100 * duration)
      throw Error('指定帧数对应的倍率超出 0.1 至 100 倍范围。');
  }
  const delta = duration - clip.duration;
  if (delta && (clip.groupId || clip.compoundId)) throw Error('请先取消编组或拆开复合片段再改变时长。');
  const later = timeline.clips.filter((item) => item.track === clip.track && item.start > clip.start);
  const moving = delta && change.moveFollowing ? later : [];
  if (
    moving.length &&
    collectionIds(
      timeline.clips,
      moving.map((item) => item.id),
      undefined,
      true
    ).length !== moving.length
  )
    throw Error('移动后续片段会拆散编组、复合片段或音画联动，请先解除关联。');
  const cut = Math.min(...later.map((item) => item.start));
  const overlap = Math.max(0, clip.start + clip.duration - cut);
  if (delta && !moving.length && overlap) throw Error('请同时移动本轨后续片段以保留转场。');
  if (!moving.length && clip.start + duration > cut && delta)
    throw Error('变速后会与后续片段重叠，请勾选移动本轨后续片段。');
  if (
    (clip.effects?.audioIn ?? clip.fade_in) + (clip.effects?.audioOut ?? Math.max(clip.fade_out, overlap)) >
    duration
  )
    throw Error('变速后声音淡变超出片段，请先缩短淡变。');

  const resized = resizeClip(clip, duration, change.keepPitch ?? clip.keepPitch ?? true);
  const clips = timeline.clips.map((item) =>
    item === clip ? resized : moving.includes(item) ? { ...item, start: item.start + delta } : item
  );
  const next = { ...timeline, clips };
  for (const [index, item] of clips.entries()) {
    if (item !== timeline.clips[index]) checkClip(next, app.assets, item);
  }
  const result = delta
    ? retimeCaptions(app, timeline, next)
    : { timeline: next, editing: app.editing, captions: 0 };
  return { ...result, duration, speed: source / duration, moved: moving.length };
}
