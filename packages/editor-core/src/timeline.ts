// 多轨基础结构、工程素材绑定与分割规则。
export {
  observeSubject,
  trackSubject,
  brushSubject,
  type SubjectObservation,
} from '../../renderer/runtime/subjectTracking.js';
import type { FramingTrack } from '../../renderer/runtime/autoReframe.js';
export {
  validateFraming,
  sampleFraming,
  framingWindow,
  type FramingTrack,
  type FollowPace,
} from '../../renderer/runtime/autoReframe.js';
import type { EditorAsset } from './types.ts';
import type { AdvancedGrade } from '../../renderer/runtime/colorGrade.js';
import { sampleMask, type RegionMask } from '../../renderer/runtime/regionMask.js';
import { trimSubjectMask, type SubjectMask } from '../../renderer/runtime/subjectMask.js';
export {
  decodeSubjectFrame,
  encodeSubjectFrame,
  validateSubjectMask,
  subjectCovers,
  trimSubjectMask,
  type SubjectMask,
} from '../../renderer/runtime/subjectMask.js';
import type { SpeedPoint } from '../../renderer/runtime/speedRamp.js';
import type { blendModes } from '../../renderer/runtime/compositing.js';
export { blendModes, validCompositing, validLayerBindings } from '../../renderer/runtime/compositing.js';
export {
  validateColorGrade,
  gradeCurve,
  maxGradePoints,
  type AdvancedGrade,
} from '../../renderer/runtime/colorGrade.js';
export { validateRegionMask, sampleMask, type RegionMask } from '../../renderer/runtime/regionMask.js';
export { validateSpeedRamp, type SpeedPoint } from '../../renderer/runtime/speedRamp.js';
import { validClipOverlaps } from '../../renderer/runtime/timelineBounds.js';
import { graphicEnd, type TimelineGraphic } from '../../renderer/runtime/graphics.js';
export {
  graphicEnd,
  graphicPose,
  resolveGraphic,
  bindGraphic,
  validateGraphics,
  motionAt,
  sliceMotion,
  type GraphicMotionPoint,
  type TimelineGraphic,
} from '../../renderer/runtime/graphics.js';

export type ProcessorId = 'equalizer' | 'noiseReduction' | 'dereverb' | 'deEss' | 'compressor' | 'reverb';
export type EqualizerBand = { frequencyHz: number; gainDb: number; q: number; disabled?: boolean };
export type ChannelEqualizer = { highPassHz?: number; lowPassHz?: number; bands: EqualizerBand[] };
export type MixPoint = { frame: number; gainDb: number; pan: number; curve?: 'linear' | 'hold' };
export interface MixChannel {
  equalizer?: ChannelEqualizer;
  noiseReduction?: number;
  dereverb?: number;
  processorOrder?: ProcessorId[];
  disabledProcessors?: ProcessorId[];
  mixAutomation?: MixPoint[];
  gainDb?: number;
  pan?: number;
  compressor?: { thresholdDb: number; ratio: number };
  deEss?: number;
  reverb?: number;
  limiterDb?: number;
  bypass?: boolean;
}
export type MixBus = MixChannel & { id: string; name: string; muted?: boolean };
export type MasterMix = MixChannel & { muted?: boolean; buses?: MixBus[] };
export type StemPart = 'voice' | 'background';

export interface TimelineTrack extends MixChannel {
  busId?: string;
  id: string;
  name: string;
  kind: 'video' | 'audio';
  muted: boolean;
  hidden: boolean;
  locked?: boolean;
  /** 未设置时沿用旧工程规则，只在主轨波纹操作中跟随空闲轨。 */
  syncLocked?: boolean;
  solo?: boolean;
  height?: number;
  color?: string;
  duckUnder?: string;
  duckDb?: number;
}

export type FadeCurve = 'linear' | 'in' | 'out' | 'smooth';
export type KeyframeChannel = 'x' | 'y' | 'scale' | 'opacity' | 'rotation' | 'volume';
export type KeyframePoint = {
  frame: number;
  value: number;
  curve?: 'linear' | 'hold' | 'bezier';
  ease?: [number, number, number, number];
};
export type ClipEffects = {
  colorGrade?: AdvancedGrade;
  regionMask?: RegionMask;
  subjectMask?: SubjectMask;
  reframe?: FramingTrack;
  speedRamp?: SpeedPoint[];
  rotation?: number;
  keyframes?: Partial<Record<KeyframeChannel, KeyframePoint[]>>;
  keyframeOffset?: number;
  disabled?: boolean;
  motion?: 'in' | 'out' | 'pulse' | 'still';
  scale?: number;
  x?: number;
  y?: number;
  fit?: 'contain' | 'cover';
  motionOffset?: number;
  motionLength?: number;
  opacity?: number;
  transition?: 'dissolve' | 'black' | 'wipe';
  curve?: FadeCurve;
  audioIn?: number;
  audioOut?: number;
  audioCurve?: FadeCurve;
  look?: 'neutral' | 'cinema' | 'warm' | 'cool' | 'mono' | 'custom';
  lut?: { name: string; size: number; values: number[] };
  intensity?: number;
  exposure?: number;
  contrast?: number;
  saturation?: number;
  temperature?: number;
  tint?: number;
  shadows?: string;
  midtones?: string;
  highlights?: string;
  grain?: number;
  mask?: 'none' | 'circle' | 'round';
  feather?: number;
  shadow?: number;
  chroma?: string;
  similarity?: number;
  chromaSoftness?: number;
  spillSuppression?: number;
  invertKey?: boolean;
  alphaMode?: 'straight' | 'premultiplied' | 'opaque';
  blend?: (typeof blendModes)[number];
  reverse?: boolean;
  freeze?: number;
  ramp?: 'slowMiddle' | 'fastMiddle' | 'normal';
  bass?: number;
  mid?: number;
  treble?: number;
  denoise?: number;
  voice?: boolean;
  duck?: number;
};

export interface TimelineClip {
  stem?: StemPart;
  stemPair?: string;
  id: string;
  asset: string;
  track: string;
  start: number;
  in: number;
  duration: number;
  volume_db: number;
  fade_in: number;
  fade_out: number;
  effects?: ClipEffects;
  audioMuted?: boolean;
  audioDetached?: boolean;
  detachedFrom?: string;
  splitLinked?: boolean;
  groupId?: string;
  compoundId?: string;
  compoundName?: string;
  sourceDuration?: number;
  keepPitch?: boolean;
  disabled?: boolean;
}

export interface TimelineAdjustment {
  id: string;
  name: string;
  start: number;
  duration: number;
  disabled?: boolean;
  effects: ClipEffects;
}
// 这些关系要求移动时保留成员间的起点差。普通分离原声可独立移动。
export function linkedClipGroups(clips: readonly TimelineClip[]): TimelineClip[][] {
  const groups = new Map<string, TimelineClip[]>();
  const pictures = new Set(
    clips.flatMap((clip) => (clip.splitLinked && clip.detachedFrom ? [clip.detachedFrom] : []))
  );
  for (const clip of clips) {
    const link = clip.splitLinked ? clip.detachedFrom : pictures.has(clip.id) ? clip.id : undefined;
    for (const key of [
      clip.groupId && 'group:' + clip.groupId,
      clip.compoundId && 'compound:' + clip.compoundId,
      clip.stemPair && 'stem:' + clip.stemPair,
      link && 'audio:' + link,
    ]) {
      if (!key) continue;
      const members = groups.get(key);
      if (members) members.push(clip);
      else groups.set(key, [clip]);
    }
  }
  return [...groups.values()];
}

export const timelineLimits = {
  assetSeconds: 3600,
  projectSeconds: 7200,
  tracks: 24,
  clips: 1000,
  assets: 1024,
} as const;

export type TimelineFps = 24 | 25 | 30 | 50 | 60;

export function isTimelineFps(value: unknown): value is TimelineFps {
  return value === 24 || value === 25 || value === 30 || value === 50 || value === 60;
}

// start 在父序列的源时钟上，in 在子序列的成片时钟上。两个序列使用相同工程帧率。
export interface SequenceInstance {
  id: string;
  sourceId: string;
  start: number;
  in: number;
  duration: number;
  muted?: boolean;
  disabled?: boolean;
  volumeDb?: number;
  transparent?: boolean;
}

export interface Timeline {
  master?: MasterMix;
  nested?: SequenceInstance[];
  adjustments?: TimelineAdjustment[];
  graphics?: TimelineGraphic[];
  version: 1;
  fps: TimelineFps;
  width: number;
  height: number;
  tracks: TimelineTrack[];
  markers?: { id: string; frame: number; label: string; color: string }[];
  inFrame?: number;
  outFrame?: number;
  clips: TimelineClip[];
}

// 片尾图文与隐藏图层也决定节目时长，隐藏时仍保持时钟。
export function timelineFrames(timeline: Pick<Timeline, 'clips' | 'graphics' | 'nested'>) {
  return Math.max(
    graphicEnd(timeline.graphics),
    ...(timeline.nested ?? []).map((item) => item.start + item.duration),
    ...timeline.clips.map((clip) => clip.start + clip.duration)
  );
}

export function emptyTimeline(fps: TimelineFps = 30): Timeline {
  if (!isTimelineFps(fps)) throw Error('不支持该时间线帧率。');
  return {
    version: 1,
    fps,
    width: 1080,
    height: 1440,
    // 轨道从底层向上保存，时间轴从上到下显示。
    tracks: [
      { id: 'a1', name: '音频 1', kind: 'audio', muted: false, hidden: false },
      { id: 'v1', name: '视频 1', kind: 'video', muted: false, hidden: false },
    ],
    clips: [],
  };
}

export function timelineAssetSlot() {
  return 'asset_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20);
}

function checkAssetCount(assets: Record<string, EditorAsset>) {
  if (Object.keys(assets).length > timelineLimits.assets)
    throw Error('单工程最多 1024 项素材，请先清理未使用的素材。');
}

// 只有当前工程明确绑定的素材可以沿用，不能按文件名或摘要猜测旧项目的来源。
export function bindTimelineAssets(timeline: Timeline, assets: Record<string, EditorAsset>) {
  const slots = new Map<string, string>();
  const bound = { ...assets };
  const clips = timeline.clips.map((clip) => {
    if (clip.asset.startsWith('asset_') || clip.asset.startsWith('lib_')) return clip;
    const existing = slots.get(clip.asset);
    if (existing) return { ...clip, asset: existing };

    const file = assets[clip.asset] ?? (clip.asset === 'main' ? assets.source_main : undefined);
    const ambiguous =
      clip.asset === 'main' &&
      assets.main &&
      assets.source_main &&
      assets.main.asset_id !== assets.source_main.asset_id;
    const slot = timelineAssetSlot();
    slots.set(clip.asset, slot);
    if (!ambiguous && file?.asset_id && (clip.asset !== 'main' || file.kind === 'video')) {
      bound[slot] = file.path && !file.missing ? file : { ...file, path: '', missing: true };
    }
    return { ...clip, asset: slot };
  });
  checkAssetCount(bound);
  return slots.size ? { timeline: { ...timeline, clips }, assets: bound } : { timeline, assets };
}

export function freeEditTimeline(timeline: Timeline | undefined, assets: Record<string, EditorAsset>) {
  const base = timeline ?? emptyTimeline();
  if (base.clips.length) return bindTimelineAssets(base, assets);
  const main = assets.main ?? assets.source_main;
  const duration = Math.floor((main?.duration ?? 0) * base.fps + 0.01);
  const track = base.tracks.find((item) => item.kind === 'video');
  if (
    !track ||
    main?.kind !== 'video' ||
    main.missing ||
    !main.path ||
    !main.asset_id ||
    !main.duration ||
    !Number.isFinite(main.duration) ||
    duration < 1
  ) {
    checkAssetCount(assets);
    return { timeline: base, assets };
  }
  if (main.duration > timelineLimits.assetSeconds) throw Error('单个素材不能超过 60 分钟。');
  const slot = timelineAssetSlot();
  const clip = {
    id: crypto.randomUUID(),
    asset: slot,
    track: track.id,
    start: 0,
    in: 0,
    duration,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  };
  const bound = { ...assets, [slot]: main };
  checkAssetCount(bound);
  return { timeline: { ...base, clips: [clip] }, assets: bound };
}

// 自动导入只使用正常播放的轨道，保留静音、隐藏及助手空镜轨的设置。
export function planTrackAppend(timeline: Timeline, asset: EditorAsset, trackId?: string) {
  const kind = asset.kind === 'audio' ? 'audio' : 'video';
  const track = timeline.tracks.find(
    (item) =>
      item.kind === kind &&
      !item.locked &&
      (trackId ? item.id === trackId : !item.hidden && !item.muted && !item.id.startsWith('overlay_'))
  );
  if (!track) throw Error(`请先添加或启用${kind === 'video' ? '视频' : '音频'}轨道。`);
  if (timeline.clips.length >= timelineLimits.clips) throw Error('单工程最多 1000 个片段。');
  if (asset.kind !== 'image' && (asset.duration ?? 0) > timelineLimits.assetSeconds)
    throw Error('单个素材不能超过 60 分钟。');
  const duration =
    asset.kind === 'image' ? 5 * timeline.fps : Math.floor((asset.duration ?? 0) * timeline.fps + 0.01);
  if (!Number.isSafeInteger(duration) || duration < 1) throw Error('无法读取素材时长，请重新导入。');
  const start = Math.max(
    0,
    ...timeline.clips.filter((clip) => clip.track === track.id).map((clip) => clip.start + clip.duration)
  );
  if (start + duration > timelineLimits.projectSeconds * timeline.fps)
    throw Error('加入后将超过 120 分钟，请先缩短时间线。');
  return { track, start, duration };
}

export function splitProblem(timeline: Timeline, id: string, frame: number): string {
  const clip = timeline.clips.find((item) => item.id === id);
  if (clip && timeline.tracks.some((track) => track.id === clip.track && track.locked))
    return '请先解锁轨道。';
  if (!clip || !Number.isSafeInteger(frame) || frame < clip.start || frame > clip.start + clip.duration) {
    return '播放头须位于片段内部。';
  }
  if (clip.splitLinked || timeline.clips.some((audio) => audio.splitLinked && audio.detachedFrom === id))
    return '请先合拢音画或解除拆分编辑联动。';
  if (timeline.clips.length >= timelineLimits.clips) return '分割后将超过 1000 个片段，请先减少片段。';
  // 切后两部分必须各有至少一帧处于叠化区之外。
  let first = clip.start + 1;
  let last = clip.start + clip.duration - 1;
  for (const other of timeline.clips) {
    if (other.track !== clip.track || other === clip) continue;
    if (other.start < clip.start) first = Math.max(first, other.start + other.duration + 1);
    else last = Math.min(last, other.start - 1);
  }
  if (first > last) return '片段过短或叠化占满画面，请先延长片段或缩短叠化。';
  if (frame < first || frame > last) {
    return `该位置在片段边界或叠化区内，请移到第 ${Math.min(last, Math.max(first, frame))} 帧再分割（首帧为 0）。`;
  }
  if (
    (clip.effects?.audioIn ?? 0) > frame - clip.start ||
    (clip.effects?.audioOut ?? 0) > clip.start + clip.duration - frame
  )
    return '此处切分会截断独立声音淡变，请先缩短声音淡变。';
  if (clip.effects?.speedRamp) return '该片段有自由变速曲线，请先恢复原速再分割。';
  if (clip.effects?.keyframes) {
    const offset = (clip.effects.keyframeOffset ?? 0) + frame - clip.start;
    if (!Number.isSafeInteger(offset) || Math.abs(offset) > timelineLimits.projectSeconds * timeline.fps)
      return '分割后关键帧偏移超出范围。';
  }
  if (clip.sourceDuration !== undefined) {
    const left = frame - clip.start;
    const used = Math.round((clip.sourceDuration * left) / clip.duration);
    const right = clip.duration - left;
    const rest = clip.sourceDuration - used;
    if (used * 10 < left || rest * 10 < right || used > 100 * left || rest > 100 * right)
      return '切分后素材帧数不足或超出可用变速范围。';
  }
  return '';
}
// 蒙版点按片段局部帧保存，剪头后保留首尾采样，避免剪点附近跳变。
export function trimRegionMask(mask: RegionMask, from: number, duration: number): RegionMask {
  if (!mask.keyframes?.length) return mask;
  const to = from + duration - 1;
  const keys = mask.keyframes
    .filter((key) => key.frame >= from && key.frame <= to)
    .map((key) => ({ ...key, frame: key.frame - from }));
  const first = sampleMask(mask, from);
  if (!keys.length || keys[0].frame !== 0) keys.unshift({ frame: 0, points: first });
  if (duration > 1 && keys.at(-1)?.frame !== duration - 1)
    keys.push({ frame: duration - 1, points: sampleMask(mask, to) });
  if (keys.length > 32) throw Error('修剪后蒙版超过 32 个关键帧，请先精简关键帧。');
  return { ...mask, points: first, keyframes: keys };
}

export function splitClip(timeline: Timeline, id: string, frame: number): Timeline {
  const problem = splitProblem(timeline, id, frame);
  if (problem) throw Error(problem);
  const clip = timeline.clips.find((item) => item.id === id)!;
  const left = frame - clip.start;
  const right = clip.duration - left;
  const leftMedia = Math.round(((clip.sourceDuration ?? clip.duration) * left) / clip.duration);
  const rightMedia = (clip.sourceDuration ?? clip.duration) - leftMedia;
  const fx = clip.effects;
  const sides = (second: boolean) => {
    if (!fx) return {};
    const effects = { ...fx };
    if (fx.regionMask)
      effects.regionMask = trimRegionMask(fx.regionMask, second ? left : 0, second ? right : left);
    if (fx.subjectMask) {
      const offset = fx.reverse && !fx.disabled ? (second ? 0 : rightMedia) : second ? leftMedia : 0;
      effects.subjectMask = trimSubjectMask(
        fx.subjectMask,
        clip.in + offset,
        second ? rightMedia : leftMedia
      );
    }
    if (fx.motion && fx.motion !== 'still') {
      effects.motionLength = fx.motionLength ?? clip.duration;
      effects.motionOffset = (fx.motionOffset ?? 0) + (second ? left : 0);
    }
    if (second) {
      if (fx.keyframes) effects.keyframeOffset = (fx.keyframeOffset ?? 0) + left;
      delete effects.transition;
      effects.audioIn = 0;
    } else effects.audioOut = 0;
    if (fx.freeze !== undefined)
      effects.freeze = Math.max(0, Math.min((second ? right : left) - 1, fx.freeze - (second ? left : 0)));
    return { effects };
  };
  const clips = timeline.clips.flatMap((item) =>
    item !== clip
      ? [item]
      : [
          {
            ...clip,
            ...sides(false),
            in: clip.in + (fx?.reverse && !fx.disabled ? rightMedia : 0),
            ...(clip.sourceDuration !== undefined && { sourceDuration: leftMedia }),
            duration: left,
            fade_in: Math.min(clip.fade_in, left),
            fade_out: 0,
          },
          {
            ...clip,
            ...sides(true),
            id: crypto.randomUUID(),
            start: frame,
            in: clip.in + (fx?.reverse && !fx.disabled ? 0 : leftMedia),
            ...(clip.sourceDuration !== undefined && { sourceDuration: rightMedia }),
            duration: right,
            fade_in: 0,
            fade_out: Math.min(clip.fade_out, right),
          },
        ]
  );
  if (!validClipOverlaps(clips)) throw Error('同轨叠化不合法，请检查后再分割。');
  return { ...timeline, clips };
}

export function snapFrame(frame: number, edges: number[], distance = 5) {
  const nearest = edges.reduce(
    (a, b) => (Math.abs(b - frame) < Math.abs(a - frame) ? b : a),
    frame + distance + 1
  );
  return Math.max(0, Math.round(Math.abs(nearest - frame) <= distance ? nearest : frame));
}
