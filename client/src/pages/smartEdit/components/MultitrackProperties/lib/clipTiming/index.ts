// 片段时间按全局速度曲线换算，转场仅操作同轨相接或已正确重叠的切点。
import type { ClipEffects, Timeline, TimelineClip } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { LocalAsset } from '@/native';

type TimeMap = EditorController['timeMap'];
type TimeKey = 'start' | 'in' | 'duration' | 'fade_in' | 'fade_out';

// 裁掉或借入片头后，同一原片帧应保持原有的关键帧、推拉进度和定格位置。
export function trimEffectTiming(clip: TimelineClip, headShift: number): ClipEffects {
  const current = clip.effects;
  const changes: ClipEffects = {};
  if (headShift && current?.keyframes) changes.keyframeOffset = (current.keyframeOffset ?? 0) + headShift;
  if (headShift && current?.freeze !== undefined) changes.freeze = current.freeze - headShift;
  if (current?.motion && current.motion !== 'still') {
    changes.motionLength = current.motionLength ?? clip.duration;
    if (headShift) changes.motionOffset = (current.motionOffset ?? 0) + headShift;
  }
  return changes;
}

export function clipTiming(clip: TimelineClip, map: TimeMap, asset?: LocalAsset, fps = 30) {
  // 编辑可能超出原有曲线末尾，超出部分保持最后一个速度。
  const speed = map.at(map.sourceDuration).speed;
  const output = (frame: number) =>
    map.toOutput(frame / fps) + Math.max(0, frame / fps - map.sourceDuration) / speed;
  const source = (seconds: number) =>
    Math.round((map.toSource(seconds) + Math.max(0, seconds - map.duration) * speed) * fps);
  const start = output(clip.start);
  const last = clip.start + clip.duration;
  const end = output(last);
  const values = {
    start,
    in: clip.in / fps,
    duration: end - start,
    fade_in: output(clip.start + clip.fade_in) - start,
    fade_out: end - output(last - clip.fade_out),
  };

  function change(key: TimeKey, seconds: number) {
    if (
      !Number.isFinite(seconds) ||
      seconds < 0 ||
      (key === 'fade_out' && seconds > values.duration + 1 / 60)
    ) {
      throw Error('时间范围超过片段或素材时长');
    }
    const frames =
      key === 'start'
        ? source(seconds)
        : key === 'in'
          ? Math.round(seconds * fps)
          : key === 'fade_out'
            ? last - source(end - seconds)
            : source(start + seconds) - clip.start;
    if (key === 'duration' && clip.sourceDuration !== undefined && frames !== clip.duration)
      throw Error('请在变速与倒放中调整变速片段时长。');
    const next = { ...clip, [key]: frames };
    if (
      !Number.isSafeInteger(frames) ||
      next.start < 0 ||
      next.in < 0 ||
      next.in > 3600 * fps ||
      next.duration < 1 ||
      next.start + next.duration > 7200 * fps ||
      next.fade_in < 0 ||
      next.fade_out < 0 ||
      next.fade_in + next.fade_out > next.duration ||
      (asset?.kind !== 'image' &&
        next.in + (next.sourceDuration ?? next.duration) > Math.floor((asset?.duration || 0) * fps + 0.01))
    ) {
      throw Error('时间范围超过片段或素材时长');
    }
    const effects = next.effects;
    if ((effects?.audioIn ?? next.fade_in) + (effects?.audioOut ?? next.fade_out) > next.duration) {
      throw Error('请先缩短声音淡变。');
    }
    if (effects?.freeze !== undefined && effects.freeze >= next.duration) {
      throw Error('请先调整定格帧。');
    }
    if (key === 'duration' && frames !== clip.duration && effects?.motion && effects.motion !== 'still') {
      return { duration: frames, effects: { ...effects, ...trimEffectTiming(clip, 0) } };
    }
    return { [key]: frames };
  }
  return { values, change };
}

export type TransitionMode = 'extend' | 'move';

export function transitionRange(
  timeline: Timeline,
  clip: TimelineClip,
  map: TimeMap,
  asset: LocalAsset | undefined,
  mode: TransitionMode
) {
  if (clip.sourceDuration !== undefined && mode === 'extend')
    return { problem: '请改用移动整段，或先恢复原速。' } as const;
  const lane = timeline.clips
    .filter((item) => item.track === clip.track)
    .sort((left, right) => left.start - right.start);
  const index = lane.findIndex((item) => item.id === clip.id);
  const previous = lane[index - 1];
  if (!previous) return { problem: '请先选择同轨前一片段之后的片段。' } as const;
  if (previous.duration < 2 || clip.duration < 2)
    return { problem: '片段过短，转场两侧至少需要 2 帧。' } as const;
  const cut = previous.start + previous.duration;
  const overlap = cut - clip.start;
  if (overlap < 0) return { problem: `前方相隔 ${-overlap} 帧，请先将两个片段接齐。` } as const;
  if (overlap !== clip.fade_in)
    return {
      problem: overlap ? '重叠区与淡入不一致，请先调整切点。' : '请先将独立淡入归零，再添加转场。',
    } as const;

  const earlier = lane[index - 2];
  const next = lane[index + 1];
  const left = cut - Math.max(previous.start + 1, earlier ? earlier.start + earlier.duration : 0);
  const image = asset?.kind === 'image';
  const effects = clip.effects;
  const reverse = !!effects?.reverse && !effects.disabled && effects.freeze === undefined;
  const sourceFrames = Math.floor((asset?.duration ?? 0) * timeline.fps + 0.01);
  const audioTail =
    effects?.audioOut ?? Math.max(clip.fade_out, next ? clip.start + clip.duration - next.start : 0);
  const outgoing = !!next && next.start < clip.start + clip.duration;
  let minimum = 0;
  let right: number;
  if (mode === 'extend') {
    // 保持片尾和原来的素材对齐。倒放从素材尾部取额外帧，图片不受素材时长限制。
    const available = reverse ? Math.max(0, sourceFrames - clip.in - clip.duration) : clip.in;
    right = image ? left : overlap + available;
    if (effects?.motion && effects.motion !== 'still') {
      const offset = effects.motionOffset ?? 0;
      right = Math.min(right, overlap + offset);
      minimum = Math.max(minimum, overlap + offset - 7200 * timeline.fps);
    }
    const body = clip.duration - overlap;
    // 两个转场恰好相接时，收回全部片头会让本段与下一段同帧起始。
    if (next) minimum = Math.max(minimum, cut - next.start + 1);
    if (effects?.audioIn !== undefined) minimum = Math.max(minimum, effects.audioIn + audioTail - body);
    if (effects?.freeze !== undefined) minimum = Math.max(minimum, overlap - effects.freeze);
  } else {
    // 原有整段平移方式。不能破坏片尾转场，也不能恢复到后续片段之内。
    minimum = outgoing ? overlap : Math.max(0, cut + clip.duration - (next?.start ?? 7200 * timeline.fps));
    right = outgoing
      ? overlap
      : clip.duration - Math.max(1, clip.fade_out, effects?.audioIn === undefined ? audioTail : 0);
  }
  const maximum = Math.min(left, right);
  const halfSecond = Math.round(
    (cut / timeline.fps - map.toSource(Math.max(0, map.toOutput(cut / timeline.fps) - 0.5))) * timeline.fps
  );
  const initial =
    overlap ||
    Math.min(halfSecond, Math.floor(previous.duration / 2), Math.floor(clip.duration / 2), maximum);
  return {
    cut,
    overlap,
    minimum,
    maximum,
    left,
    right,
    initial,
    following: Boolean(next),
    outgoing,
    mode,
    image,
    reverse,
    clip,
  };
}

export type TransitionRange = Extract<ReturnType<typeof transitionRange>, { cut: number }>;

export function transitionPatch(
  range: TransitionRange,
  frames: number,
  transition: ClipEffects['transition']
) {
  const { clip, overlap, cut, mode, reverse, image } = range;
  if (
    !Number.isSafeInteger(frames) ||
    frames < range.minimum ||
    frames > range.maximum ||
    (frames === 0 && !overlap)
  ) {
    throw Error('没有足够的重叠余量，请先检查相邻片段。');
  }
  if (frames === 0 ? transition !== undefined : transition === undefined)
    throw Error('转场样式与重叠时长不一致。');
  const timing: Partial<TimelineClip> = { start: cut - frames, fade_in: frames };
  const effects: ClipEffects = { transition };
  const added = frames - overlap;
  if (mode === 'extend' && added !== 0) {
    timing.duration = clip.duration + added;
    if (!image && !reverse) timing.in = clip.in - added;
    Object.assign(effects, trimEffectTiming(clip, -added));
  }
  return { timing, effects };
}
