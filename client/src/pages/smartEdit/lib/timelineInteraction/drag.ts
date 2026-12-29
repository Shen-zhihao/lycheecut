// 拖动以按下时的片段和时间映射为基准，落点复用预览与导出的叠化校验。
import { clipFitsSource } from '@/domain/multitrack';
import { timelineLimits, type Timeline, type TimelineClip } from '@/domain/timeline';
import type { LocalAsset } from '@/native';
import { extendedOutput, extendedSource, validClipOverlaps, type TimeMap } from './runtime.ts';

export type DragMode =
  'move' | 'left' | 'right' | 'volume' | 'fade_in' | 'fade_out' | 'audioIn' | 'audioOut' | 'transition';

export function clipProblem(timeline: Timeline, clip: TimelineClip, next: TimelineClip, asset?: LocalAsset) {
  const from = timeline.tracks.find((track) => track.id === clip.track);
  const to = timeline.tracks.find((track) => track.id === next.track);
  if (!from || !to || from.kind !== to.kind || next.id !== clip.id) return '请选择同类型的目标轨道。';
  if (from.locked || to.locked) return '轨道已锁定，请先解锁。';
  const maxFrames = timelineLimits.projectSeconds * timeline.fps;
  if (
    (clip.in !== next.in || clip.duration !== next.duration) &&
    clip.effects?.speedRamp &&
    next.effects?.speedRamp
  )
    return '请先恢复匀速，再修剪自由变速片段。';
  if (
    next.effects?.regionMask?.keyframes?.length &&
    clip.effects?.regionMask === next.effects.regionMask &&
    (clip.duration !== next.duration || clip.in !== next.in)
  )
    return '请先调整蒙版关键帧再修剪，或用分割保留两侧轨迹。';
  if (
    ![next.start, next.in, next.duration, next.fade_in, next.fade_out].every(
      (value) => Number.isSafeInteger(value) && value >= 0
    ) ||
    !next.duration ||
    (next.effects?.keyframeOffset !== undefined &&
      (!Number.isSafeInteger(next.effects.keyframeOffset) ||
        Math.abs(next.effects.keyframeOffset) > maxFrames)) ||
    (next.sourceDuration !== undefined &&
      (!Number.isSafeInteger(next.sourceDuration) ||
        next.sourceDuration * 10 < next.duration ||
        next.sourceDuration > 100 * next.duration)) ||
    next.start + next.duration > maxFrames ||
    next.in > timelineLimits.assetSeconds * timeline.fps ||
    !Number.isFinite(next.volume_db) ||
    next.volume_db < -60 ||
    next.volume_db > 12
  )
    return '片段时间或音量超出范围。';
  if (asset && !clipFitsSource(next, asset, timeline.fps)) return '裁剪范围超过素材时长。';
  if (next.fade_in + next.fade_out > next.duration) return '淡入和淡出不能超过片段时长。';
  if ((next.effects?.audioIn ?? next.fade_in) + (next.effects?.audioOut ?? next.fade_out) > next.duration)
    return '请先缩短声音淡变。';
  if (next.effects?.freeze !== undefined && next.effects.freeze >= next.duration) return '请先调整定格帧。';
  if (!validClipOverlaps(timeline.clips.map((item) => (item.id === clip.id ? next : item))))
    return '同轨片段不能直接重叠，请调整转场或先移动片段。';
  return '';
}

export function incomingOverlap(timeline: Timeline, clip: TimelineClip) {
  return (
    clip.fade_in > 0 &&
    timeline.clips.some(
      (item) =>
        item.track === clip.track &&
        item.start < clip.start &&
        item.start + item.duration === clip.start + clip.fade_in
    )
  );
}

// 在输出像素上比较首、尾两端的吸附距离，最终写回目标的精确源帧。
export function snapStart(
  timeline: Timeline,
  clip: TimelineClip,
  start: number,
  map: TimeMap,
  frame: number,
  px: number
) {
  const edges = [
    0,
    frame,
    ...timeline.clips
      .filter((item) => item.id !== clip.id)
      .flatMap((item) => [item.start, item.start + item.duration]),
    ...(timeline.markers ?? []).map((marker) => marker.frame),
  ];
  if (timeline.inFrame !== undefined) edges.push(timeline.inFrame);
  if (timeline.outFrame !== undefined) edges.push(timeline.outFrame);
  const output = (value: number) => extendedOutput(map, value / timeline.fps) * timeline.fps * px;
  const maxStart = timelineLimits.projectSeconds * timeline.fps - clip.duration;
  let nearest = Math.max(0, Math.min(maxStart, Math.round(start)));
  let distance = Infinity;
  for (const offset of [0, clip.duration]) {
    const at = output(start + offset);
    for (const edge of edges) {
      const difference = Math.abs(at - output(edge));
      if (
        difference <= 8 &&
        difference < distance &&
        edge >= offset &&
        Number.isSafeInteger(edge) &&
        edge - offset <= maxStart
      ) {
        nearest = edge - offset;
        distance = difference;
      }
    }
  }
  return nearest;
}

// 负增益用平方根分配空间，零分贝附近的微调在小波形上仍可操作。
export function volumePosition(db: number) {
  return db >= 0 ? 0.4 - db / 40 : 0.4 + 0.5 * Math.sqrt(-db / 60);
}

export function adjustClip(
  timeline: Timeline,
  clip: TimelineClip,
  mode: DragMode,
  delta: number,
  map: TimeMap,
  asset?: LocalAsset
): TimelineClip {
  if (!delta) return clip;
  if (mode === 'volume') {
    const offset = volumePosition(clip.volume_db) + delta - 0.4;
    const db = Math.round(offset > 0 ? -240 * offset * offset : -40 * offset);
    return { ...clip, volume_db: db === 0 ? 0 : Math.max(-60, Math.min(12, db)) };
  }
  const { fps } = timeline;
  const maxFrames = timelineLimits.projectSeconds * fps;
  const end = clip.start + clip.duration;
  const audioIn = clip.effects?.audioIn ?? clip.fade_in;
  const audioOut = clip.effects?.audioOut ?? clip.fade_out;
  const anchor =
    mode === 'right'
      ? end
      : mode === 'audioIn'
        ? clip.start + audioIn
        : mode === 'audioOut'
          ? end - audioOut
          : mode === 'fade_out'
            ? end - clip.fade_out
            : mode === 'fade_in'
              ? clip.start + clip.fade_in
              : clip.start;
  const frame = Math.round(extendedSource(map, extendedOutput(map, anchor / fps) + delta / fps) * fps);
  const change = frame - anchor;
  if (!change) return clip;
  if (mode === 'move') return { ...clip, start: Math.max(0, Math.min(maxFrames - clip.duration, frame)) };
  if (mode === 'audioIn' || mode === 'audioOut') {
    const value =
      mode === 'audioIn'
        ? Math.min(clip.duration - audioOut, audioIn + change)
        : Math.min(clip.duration - audioIn, audioOut - change);
    return { ...clip, effects: { ...clip.effects, [mode]: Math.max(0, value) } };
  }
  if (mode === 'fade_in')
    return { ...clip, fade_in: Math.max(0, Math.min(clip.duration - clip.fade_out, clip.fade_in + change)) };
  if (mode === 'fade_out')
    return { ...clip, fade_out: Math.max(0, Math.min(clip.duration - clip.fade_in, clip.fade_out - change)) };
  const reverse = clip.effects?.reverse && !clip.effects.disabled;
  const available =
    asset?.kind === 'image'
      ? maxFrames
      : asset?.duration === undefined
        ? (clip.sourceDuration ?? clip.duration)
        : Math.floor(Math.min(timelineLimits.assetSeconds, asset.duration) * fps + 0.01) - clip.in;
  if (clip.sourceDuration !== undefined && (mode === 'left' || mode === 'right')) {
    const rate = clip.sourceDuration / clip.duration;
    const head = mode === 'left';
    const room = head !== !!reverse ? clip.in : available - clip.sourceDuration;
    const extra = Math.max(0, Math.floor(room / rate));
    const duration = Math.max(
      1,
      clip.duration +
        Math.min(extra, head ? Math.min(clip.start, -change) : Math.min(maxFrames - end, change))
    );
    const used = Math.max(1, Math.round(duration * rate));
    const trim = clip.duration - duration;
    if (!trim) return clip;
    return {
      ...clip,
      duration,
      sourceDuration: used,
      start: clip.start + (head ? trim : 0),
      in: clip.in + (head !== !!reverse ? clip.sourceDuration - used : 0),
      fade_in: head ? 0 : Math.min(clip.fade_in, duration),
      fade_out: head ? Math.min(clip.fade_out, duration) : 0,
      ...(head &&
        clip.effects?.keyframes && {
          effects: { ...clip.effects, keyframeOffset: (clip.effects.keyframeOffset ?? 0) + trim },
        }),
    };
  }
  const headroom = reverse || asset?.kind === 'image' ? Math.max(0, available - clip.duration) : clip.in;
  if (mode === 'transition') {
    if (clip.sourceDuration !== undefined) return clip;
    // 延长叠化只借用当前片段前方真实存在的素材，保留片尾、后续镜头和字幕的位置。
    const before = timeline.clips
      .filter((item) => item.track === clip.track && item.start < clip.start)
      .sort((a, b) => b.start - a.start);
    const previous = before[0];
    if (!previous || previous.start + previous.duration !== clip.start + clip.fade_in) return clip;
    const first = Math.max(
      previous.start + 1,
      before[1] ? before[1].start + before[1].duration : 0,
      clip.start - headroom
    );
    const shift = Math.max(first - clip.start, Math.min(clip.fade_in, change));
    return {
      ...clip,
      start: clip.start + shift,
      in: asset?.kind === 'image' || reverse ? clip.in : clip.in + shift,
      duration: clip.duration - shift,
      fade_in: clip.fade_in - shift,
    };
  }
  if (mode === 'left') {
    const shift = Math.max(-Math.min(headroom, clip.start), Math.min(clip.duration - 1, change));
    if (!shift) return clip;
    return {
      ...clip,
      start: clip.start + shift,
      in: asset?.kind === 'image' || reverse ? clip.in : clip.in + shift,
      duration: clip.duration - shift,
      ...(clip.effects?.keyframes && {
        effects: { ...clip.effects, keyframeOffset: (clip.effects.keyframeOffset ?? 0) + shift },
      }),
      fade_in: 0,
      fade_out: Math.min(clip.fade_out, clip.duration - shift),
    };
  }
  const duration = Math.max(
    1,
    Math.min(maxFrames - clip.start, reverse ? clip.in + clip.duration : available, clip.duration + change)
  );
  if (duration === clip.duration) return clip;
  return {
    ...clip,
    in: reverse ? clip.in + clip.duration - duration : clip.in,
    duration,
    fade_out: 0,
    fade_in: Math.min(clip.fade_in, duration),
  };
}
