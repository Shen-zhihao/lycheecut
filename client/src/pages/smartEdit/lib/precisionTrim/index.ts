// 在源帧坐标上滚动切点、滑移素材或滑动整段，校验全部受影响片段后返回一份候选。
import type { MultitrackTimeline } from '@/domain/multitrack';
import { timelineLimits, trimRegionMask, type TimelineClip } from '@/domain/timeline';
import {
  checkClip,
  currentTimeline,
  type ClipProject,
} from '@/pages/smartEdit/lib/clipOperations/selection.ts';

export type TrimMode = 'rollIn' | 'rollOut' | 'slip' | 'slide';

// 左段动片尾，右段动片头。倒放时素材入点在片尾，关键帧始终使用正向轨道时钟。
function moveEdge(
  clip: TimelineClip,
  head: boolean,
  delta: number,
  image: boolean,
  maxFrames: number
): TimelineClip {
  const duration = clip.duration + (head ? -delta : delta);
  if (duration < 1) throw Error('相邻片段至少要保留一帧。');
  const original = clip.sourceDuration ?? clip.duration;
  const used = (original * duration) / clip.duration;
  if (!Number.isSafeInteger(used) || used > maxFrames)
    throw Error('修剪后无法保持原速率，请将切点移到完整素材帧。');
  const reverse = Boolean(clip.effects?.reverse && !clip.effects.disabled);
  const next = {
    ...clip,
    start: head ? clip.start + delta : clip.start,
    in: !image && head !== reverse ? clip.in + original - used : clip.in,
    duration,
    ...(clip.sourceDuration !== undefined && { sourceDuration: used }),
  };
  const effects = clip.effects;
  if (head && effects?.keyframes) {
    const offset = (effects.keyframeOffset ?? 0) + delta;
    if (Math.abs(offset) > maxFrames) throw Error('修剪后关键帧偏移超出范围。');
    next.effects = { ...effects, keyframeOffset: offset };
  }
  if (effects?.motion && effects.motion !== 'still') {
    const offset = (effects.motionOffset ?? 0) + (head ? delta : 0);
    if (offset < 0 || offset > maxFrames) throw Error('片头运镜没有足够余量，请先调整运镜。');
    next.effects = {
      ...next.effects,
      motionOffset: offset,
      motionLength: effects.motionLength ?? clip.duration,
    };
  }
  if (effects?.regionMask?.keyframes?.length) {
    if (duration > clip.duration) throw Error('扩展的素材不在动态蒙版跟踪范围内，请先调整蒙版。');
    next.effects = {
      ...next.effects,
      regionMask: trimRegionMask(effects.regionMask, head ? delta : 0, duration),
    };
  }
  return next;
}

export function trimPair(app: ClipProject, id: string, mode: TrimMode, delta: number): MultitrackTimeline {
  const timeline = currentTimeline(app);
  const maxFrames = timelineLimits.projectSeconds * timeline.fps;
  if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > maxFrames)
    throw Error('请输入范围内的非零整数帧。');
  const clip = timeline.clips.find((item) => item.id === id);
  if (!clip) throw Error('片段已变化，请重新选择。');
  const lane = timeline.clips.filter((item) => item.track === clip.track).sort((a, b) => a.start - b.start);
  const index = lane.indexOf(clip);
  const previous = lane[index - 1];
  const following = lane[index + 1];
  const head = mode === 'rollIn' || mode === 'slide';
  const tail = mode === 'rollOut' || mode === 'slide';
  if (head && (!previous || previous.start + previous.duration !== clip.start))
    throw Error('片头需要同轨相邻片段，请先处理间隙或转场。');
  if (tail && (!following || clip.start + clip.duration !== following.start))
    throw Error('片尾需要同轨相邻片段，请先处理间隙或转场。');

  const affected = lane.slice(index - Number(head), index + 1 + Number(tail));
  for (const item of affected) {
    checkClip(timeline, app.assets, item);
    if (item.groupId || item.compoundId) throw Error('请先取消编组或拆开复合片段。');
    if (
      lane.some(
        (other) =>
          other !== item &&
          other.start < item.start + item.duration &&
          other.start + other.duration > item.start
      )
    )
      throw Error('修剪会影响转场，请先移除相邻转场。');
    const effects = item.effects;
    if (
      effects &&
      !effects.disabled &&
      (effects.freeze !== undefined || effects.speedRamp || (effects.ramp && effects.ramp !== 'normal'))
    )
      throw Error('请先取消片内曲线变速或定格。');
  }
  if (
    mode === 'slide' &&
    (clip.splitLinked || timeline.clips.some((item) => item.splitLinked && item.detachedFrom === id))
  )
    throw Error('滑动会错开已展开的音画，请先解除联动。');

  // 滚动只改切点扫过的区间；滑动和滑移会改变整个中段对应的素材。
  const primary = timeline.tracks.find((track) => track.kind === 'video');
  const mainSound = affected.some(
    (item) =>
      item.detachedFrom &&
      timeline.clips.some((video) => video.id === item.detachedFrom && video.track === primary?.id)
  );
  if (clip.track === primary?.id || mainSound) {
    const end = clip.start + clip.duration;
    const shift = mode === 'slip' ? 0 : delta;
    const from = (mode === 'rollOut' ? end : clip.start) + Math.min(shift, 0);
    const until = (mode === 'rollIn' ? clip.start : end) + Math.max(shift, 0);
    const overlaps = (caption: ClipProject['editing']['captions'][number]) =>
      caption.start < until / timeline.fps - 1e-7 && caption.end > from / timeline.fps + 1e-7;
    if (
      app.editing.captions.some(overlaps) ||
      app.editing.caption_tracks?.some((track) => track.captions.some(overlaps))
    )
      throw Error('修剪范围内有字幕，请先核对并调整字幕。');
  }

  const clips = timeline.clips.map((item) => {
    if (!affected.includes(item)) return item;
    const image = app.assets[item.asset].kind === 'image';
    if (mode === 'slip') {
      if (image) throw Error('图片没有可滑移的素材区间。');
      if (item.effects?.regionMask?.keyframes?.length)
        throw Error('滑移会改变动态蒙版对应的源画面，请先调整蒙版。');
      const moved = (delta * (item.sourceDuration ?? item.duration)) / item.duration;
      if (!Number.isSafeInteger(moved)) throw Error('滑移量未落在完整素材帧，请调整帧数。');
      return { ...item, in: item.in + moved };
    }
    if (mode === 'slide' && item === clip) return { ...item, start: item.start + delta };
    return moveEdge(item, item === affected.at(-1), delta, image, maxFrames);
  });
  const next = { ...timeline, clips };
  for (const [position, item] of clips.entries()) {
    if (item !== timeline.clips[position]) checkClip(next, app.assets, item);
  }
  return next;
}
