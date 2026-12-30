// 分离只新增对同一素材音频流的引用，重链时只把声音编辑写回原画面。
import {
  clipFitsSource,
  type MultitrackTimeline,
} from '../../../../../../packages/editor-core/src/multitrack.ts';
import {
  timelineLimits,
  type ClipEffects,
  type TimelineClip,
  type TimelineTrack,
} from '../../../../../../packages/editor-core/src/timeline.ts';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

const soundKeys = [
  'audioIn',
  'audioOut',
  'audioCurve',
  'bass',
  'mid',
  'treble',
  'denoise',
  'voice',
  'duck',
] as const satisfies readonly (keyof ClipEffects)[];

function videoSource(timeline: MultitrackTimeline, id: string, assets: EditorController['assets']) {
  const video = timeline.clips.find((clip) => clip.id === id);
  const track = timeline.tracks.find((item) => item.id === video?.track);
  if (!video || track?.kind !== 'video') throw Error('找不到对应的视频片段。');
  if (track.locked) throw Error('请先解锁视频轨道。');
  const asset = assets[video.asset];
  if (!asset?.path || asset.missing) throw Error('请先重新关联视频素材。');
  if (asset.kind !== 'video' || asset.has_audio !== true) throw Error('该素材没有可用的原声。');
  const used = video.sourceDuration ?? video.duration;
  if (
    used * 10 < video.duration ||
    used > video.duration * 100 ||
    (video.keepPitch !== undefined && typeof video.keepPitch !== 'boolean') ||
    asset.duration === undefined ||
    !clipFitsSource(video, asset, timeline.fps)
  )
    throw Error('原声范围超过素材时长，请核对入点与时长。');
  return { video, track };
}

// 相邻片段的叠化也会让前段淡出，移到独立轨时不能丢掉这个隐式淡变。
function fadeOut(timeline: MultitrackTimeline, clip: TimelineClip) {
  const next = timeline.clips.find(
    (item) =>
      !item.disabled &&
      item.track === clip.track &&
      item.start > clip.start &&
      item.start < clip.start + clip.duration
  );
  return Math.max(clip.fade_out, next ? clip.start + clip.duration - next.start : 0);
}

// 选用空闲音轨时核对整条信号链。不同的声像和动态处理也会改变原声。
export function sameMix(left: TimelineTrack, right: TimelineTrack) {
  return (
    left.muted === right.muted &&
    left.busId === right.busId &&
    left.noiseReduction === right.noiseReduction &&
    left.dereverb === right.dereverb &&
    ['equalizer', 'disabledProcessors', 'processorOrder', 'mixAutomation'].every(
      (key) => JSON.stringify(Reflect.get(left, key)) === JSON.stringify(Reflect.get(right, key))
    ) &&
    Boolean(left.solo) === Boolean(right.solo) &&
    (left.gainDb ?? 0) === (right.gainDb ?? 0) &&
    (left.pan ?? 0) === (right.pan ?? 0) &&
    left.compressor?.thresholdDb === right.compressor?.thresholdDb &&
    left.compressor?.ratio === right.compressor?.ratio &&
    (left.deEss ?? 0) === (right.deEss ?? 0) &&
    (left.reverb ?? 0) === (right.reverb ?? 0) &&
    left.limiterDb === right.limiterDb &&
    Boolean(left.bypass) === Boolean(right.bypass) &&
    left.duckUnder === right.duckUnder &&
    (left.duckDb ?? 0) === (right.duckDb ?? 0)
  );
}
export function detachAudio(
  timeline: MultitrackTimeline,
  id: string,
  assets: EditorController['assets']
): MultitrackTimeline {
  return separateAudio(timeline, id, assets, false);
}

export function expandAudio(
  timeline: MultitrackTimeline,
  id: string,
  assets: EditorController['assets']
): MultitrackTimeline {
  return separateAudio(timeline, id, assets, true);
}

function separateAudio(
  timeline: MultitrackTimeline,
  id: string,
  assets: EditorController['assets'],
  splitLinked: boolean
): MultitrackTimeline {
  const { video, track } = videoSource(timeline, id, assets);
  if (video.audioDetached || timeline.clips.some((item) => item.detachedFrom === id))
    throw Error('原声已经分离，请先重新链接。');
  if (timeline.clips.length >= timelineLimits.clips) throw Error('分离后将超过 1000 个片段，请先减少片段。');

  const tracks = [...timeline.tracks];
  // 避开正在触发其他轨闪避的音轨，也不修改已有轨道的混音和独奏状态。
  let destination = tracks.find(
    (item) =>
      item.kind === 'audio' &&
      !item.locked &&
      !item.hidden &&
      sameMix(item, track) &&
      !tracks.some((other) => other.duckUnder === item.id) &&
      !timeline.clips.some(
        (clip) =>
          clip.track === item.id &&
          clip.start < video.start + video.duration &&
          clip.start + clip.duration > video.start
      )
  );
  if (!destination) {
    if (tracks.length >= timelineLimits.tracks)
      throw Error('已达 24 轨上限，请先腾出未锁定且混音设置相同的音轨。');
    const audioTracks = tracks.filter((item) => item.kind === 'audio');
    const last = audioTracks.at(-1);
    destination = {
      id: crypto.randomUUID(),
      kind: 'audio',
      name: '音频 ' + (audioTracks.length + 1),
      muted: track.muted,
      hidden: false,
      ...(track.solo && { solo: true }),
      ...(track.gainDb !== undefined && { gainDb: track.gainDb }),
      ...(track.pan !== undefined && { pan: track.pan }),
      ...(track.busId && { busId: track.busId }),
      ...(track.equalizer && { equalizer: structuredClone(track.equalizer) }),
      ...(track.dereverb !== undefined && { dereverb: track.dereverb }),
      ...(track.noiseReduction !== undefined && { noiseReduction: track.noiseReduction }),
      ...(track.processorOrder && { processorOrder: track.processorOrder.slice() }),
      ...(track.disabledProcessors && { disabledProcessors: track.disabledProcessors.slice() }),
      ...(track.mixAutomation && { mixAutomation: structuredClone(track.mixAutomation) }),
      ...(track.compressor && { compressor: { ...track.compressor } }),
      ...(track.limiterDb !== undefined && { limiterDb: track.limiterDb }),
      ...(track.reverb !== undefined && { reverb: track.reverb }),
      ...(track.deEss !== undefined && { deEss: track.deEss }),
      ...(track.bypass && { bypass: true }),
      ...(track.duckUnder && { duckUnder: track.duckUnder, duckDb: track.duckDb }),
    };
    tracks.splice(last ? tracks.indexOf(last) + 1 : 0, 0, destination);
  }
  const audio: TimelineClip = {
    ...video,
    id: crypto.randomUUID(),
    track: destination.id,
    detachedFrom: video.id,
  };
  delete audio.audioDetached;
  delete audio.groupId;
  delete audio.compoundId;
  delete audio.compoundName;
  if (splitLinked) audio.splitLinked = true;
  else delete audio.splitLinked;
  if (video.effects) {
    const keys = [...soundKeys, 'disabled', 'reverse', 'ramp', 'speedRamp'] as const;
    audio.effects = Object.fromEntries(
      keys.filter((key) => video.effects?.[key] !== undefined).map((key) => [key, video.effects?.[key]])
    );
    // 画面保留原始参数用于单独删除声段后的恢复。独立声段只编辑自己的音量曲线。
    const volume = video.effects.keyframes?.volume;
    if (volume) {
      audio.effects.keyframes = { volume: structuredClone(volume) };
      if (video.effects.keyframeOffset !== undefined)
        audio.effects.keyframeOffset = video.effects.keyframeOffset;
    }
  }
  const tail = fadeOut(timeline, video);
  if (tail + audio.fade_in <= audio.duration) audio.fade_out = tail;
  else {
    // 合法画面淡变可能与隐式声音淡出相交，不能把它写成越界的片段淡变。
    if (audio.effects?.disabled) throw Error('请先缩短与叠化重叠的淡入。');
    audio.effects = { ...audio.effects, audioOut: audio.effects?.audioOut ?? tail };
  }
  const clips = timeline.clips.map((item) => (item === video ? { ...item, audioDetached: true } : item));
  return { ...timeline, tracks, clips: [...clips, audio] };
}

function audioPair(timeline: MultitrackTimeline, id: string, assets: EditorController['assets']) {
  const selected = timeline.clips.find((item) => item.id === id);
  const { video } = videoSource(timeline, selected?.detachedFrom ?? id, assets);
  if (!video.audioDetached) throw Error('该视频没有分离原声。');
  const matches = timeline.clips.filter((item) => item.detachedFrom === video.id);
  if (matches.some((sound) => sound.stem)) throw Error('请先合并分离声部或恢复完整声音。');
  if (matches.length > 1) throw Error('有多段分离原声，请先保留唯一的对应片段。');
  const audio = matches[0];
  if (audio) {
    const track = timeline.tracks.find((item) => item.id === audio.track);
    if (track?.kind !== 'audio' || audio.asset !== video.asset) throw Error('分离音频与原视频素材不一致。');
    if (track.locked) throw Error('请先解锁分离音频所在轨道。');
    if (audio.compoundId || audio.groupId) throw Error('请先取消声音编组或拆开复合片段。');
  }
  return { video, audio };
}

export function alignAudio(
  timeline: MultitrackTimeline,
  id: string,
  assets: EditorController['assets']
): MultitrackTimeline {
  const { video, audio } = audioPair(timeline, id, assets);
  if (!audio) throw Error('找不到对应的独立原声。');
  const overlaps = (item: TimelineClip, range: TimelineClip) =>
    item.start < range.start + range.duration && item.start + item.duration > range.start;
  if (
    timeline.clips.some(
      (item) =>
        item !== audio && item.track === audio.track && (overlaps(item, audio) || overlaps(item, video))
    )
  )
    throw Error('对齐会影响相邻声音或转场，请先腾出音轨空间。');
  if (
    audio.fade_in + audio.fade_out > video.duration ||
    (audio.effects?.audioIn ?? audio.fade_in) + (audio.effects?.audioOut ?? audio.fade_out) > video.duration
  )
    throw Error('声音淡变超过画面时长，请先缩短淡变。');

  const aligned = { ...audio, start: video.start, in: video.in, duration: video.duration };
  for (const key of ['sourceDuration', 'keepPitch'] as const) {
    if (video[key] === undefined) delete aligned[key];
    else Object.assign(aligned, { [key]: video[key] });
  }
  // 整段平移不改变片内关键帧。只补回独立裁头消耗的轨道帧，倒放从素材尾部计算。
  if (audio.effects?.keyframes?.volume) {
    const used = video.sourceDuration ?? video.duration;
    const trimmed =
      video.effects?.reverse && !video.effects.disabled
        ? video.in + used - audio.in - (audio.sourceDuration ?? audio.duration)
        : audio.in - video.in;
    // J/L 整段移动时两侧同移，起点之差就是独立修边量，慢放时不受素材帧舍入干扰。
    const elapsed = audio.splitLinked
      ? audio.start - video.start
      : Math.round((trimmed * video.duration) / used);
    const offset = (audio.effects.keyframeOffset ?? 0) - elapsed;
    if (!Number.isSafeInteger(offset) || Math.abs(offset) > timelineLimits.projectSeconds * timeline.fps)
      throw Error('声音关键帧偏移超出范围，请先调整声音入点。');
    aligned.effects = { ...audio.effects };
    if (offset || video.effects?.keyframeOffset !== undefined) aligned.effects.keyframeOffset = offset;
    else delete aligned.effects.keyframeOffset;
  }
  return { ...timeline, clips: timeline.clips.map((item) => (item === audio ? aligned : item)) };
}

export function relinkAudio(
  timeline: MultitrackTimeline,
  id: string,
  assets: EditorController['assets']
): MultitrackTimeline {
  const { video, audio } = audioPair(timeline, id, assets);
  // 单独分割画面后右半段会得到新 ID，原独立声段可能仍覆盖它，直接恢复会双响。
  if (
    !audio &&
    timeline.clips.some(
      (item) =>
        item.detachedFrom &&
        item.asset === video.asset &&
        item.start < video.start + video.duration &&
        item.start + item.duration > video.start &&
        item.in < video.in + (video.sourceDuration ?? video.duration) &&
        item.in + (item.sourceDuration ?? item.duration) > video.in
    )
  )
    throw Error('同一素材的分离原声仍覆盖此处，请先核对音画位置。');
  const restored = { ...video };
  delete restored.audioDetached;
  // 独立声段已被删除时，由用户从画面明确恢复原声，不按文件名查找别的片段。
  if (audio) {
    if (video.start !== audio.start || video.in !== audio.in || video.duration !== audio.duration)
      throw Error('音画时码或时长不一致，请先对齐声音到画面。');
    if (
      (audio.sourceDuration ?? audio.duration) !== (video.sourceDuration ?? video.duration) ||
      (audio.keepPitch ?? true) !== (video.keepPitch ?? true)
    )
      throw Error('音画速率或保持音调设置不一致，请先对齐声音到画面。');
    const visual = video.effects;
    const sound = audio.effects;
    if (Boolean(sound?.disabled) !== Boolean(visual?.disabled))
      throw Error('请先统一音画的效果开关再重新链接。');
    if (
      !sound?.disabled &&
      (Boolean(sound?.reverse) !== Boolean(visual?.reverse) ||
        (sound?.ramp ?? 'normal') !== (visual?.ramp ?? 'normal') ||
        JSON.stringify(sound?.speedRamp) !== JSON.stringify(visual?.speedRamp))
    )
      throw Error('音画倒放或变速设置不一致，请先同步。');
    const effects: ClipEffects = { ...visual };
    for (const key of soundKeys) {
      if (sound?.[key] === undefined) delete effects[key];
      else Object.assign(effects, { [key]: sound[key] });
    }
    const volume = sound?.keyframes?.volume;
    if (volume || visual?.keyframes?.volume) {
      const keyframes: NonNullable<ClipEffects['keyframes']> = structuredClone(visual?.keyframes ?? {});
      delete keyframes.volume;
      if (volume) {
        // 先转为画面坐标。裁剪区外的点仍参与缓动，不能直接丢弃或截到第一帧。
        const offset = visual?.keyframeOffset ?? 0;
        const delta = offset - (sound?.keyframeOffset ?? 0);
        keyframes.volume = structuredClone(volume).map((point) => ({ ...point, frame: point.frame + delta }));
        const points = Object.values(keyframes).flatMap((channel) => channel ?? []);
        const maxFrames = timelineLimits.projectSeconds * timeline.fps;
        const first = Math.min(0, ...points.map((point) => point.frame));
        const last = Math.max(maxFrames, ...points.map((point) => point.frame));
        if (first < 0 || last > maxFrames) {
          const shift = first < 0 ? -first : maxFrames - last;
          if (
            Math.abs(offset + shift) > maxFrames ||
            points.some((point) => point.frame + shift < 0 || point.frame + shift > maxFrames)
          )
            throw Error('音画关键帧无法共用同一时间范围，请先调整关键帧。');
          for (const point of points) point.frame += shift;
          effects.keyframeOffset = offset + shift;
        }
      }
      if (Object.keys(keyframes).length) effects.keyframes = keyframes;
      else delete effects.keyframes;
    }
    const tail = fadeOut(timeline, audio);
    const originalTail = fadeOut(timeline, video);
    if (sound?.disabled && (audio.fade_in !== video.fade_in || tail !== originalTail))
      throw Error('声音淡变已独立调整，请先启用两侧效果再重新链接。');
    if (sound?.audioIn === undefined && audio.fade_in !== video.fade_in) effects.audioIn = audio.fade_in;
    if (sound?.audioOut === undefined && tail !== originalTail) effects.audioOut = tail;
    if (Object.keys(effects).length || visual) restored.effects = effects;
    restored.volume_db = audio.volume_db;
    if (audio.disabled && !video.disabled) restored.audioMuted = true;
    else if (audio.audioMuted === undefined) delete restored.audioMuted;
    else restored.audioMuted = audio.audioMuted;
  }
  const clips = timeline.clips
    .filter((item) => item !== audio)
    .map((item) => (item === video ? restored : item));
  return { ...timeline, clips };
}
