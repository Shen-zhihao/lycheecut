// 校验画面动作，按原片段的局部帧在时间线副本上生成可核对的修改。
import { clipFitsSource, transcriptSource, type MultitrackTimeline } from './multitrack.ts';
import {
  timelineLimits,
  validateGraphics,
  type Timeline,
  type TimelineClip,
  type TimelineGraphic,
} from './timeline.ts';
import type { EditorAsset } from './types.ts';

const keyframeRanges = {
  x: [-100, 100],
  y: [-100, 100],
  scale: [10, 300],
  rotation: [-360, 360],
  opacity: [0, 100],
} as const;

export type VisualChange =
  | {
      type: 'grade';
      clipId: string;
      look: 'neutral' | 'cinema' | 'warm' | 'cool' | 'mono';
      intensity: number;
    }
  | { type: 'title'; clipId: string; text: string; preset: 'title' | 'price' | 'badge' }
  | { type: 'transition'; clipId: string; style: 'dissolve' | 'black' | 'wipe'; frames: number }
  | { type: 'keyframe'; clipId: string; channel: keyof typeof keyframeRanges; frame: number; value: number };

export function isVisualChange(raw: unknown): raw is VisualChange {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (![Object.prototype, null].includes(Object.getPrototypeOf(raw))) return false;
  const item = raw as Record<string, unknown>;
  const { type, clipId, look, intensity, text, preset, style, frames, channel, frame, value } = item;
  if (typeof clipId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(clipId)) return false;
  if (Object.keys(item).length !== (type === 'keyframe' ? 5 : 4)) return false;
  switch (type) {
    case 'grade':
      return (
        (look === 'neutral' || look === 'cinema' || look === 'warm' || look === 'cool' || look === 'mono') &&
        typeof intensity === 'number' &&
        Number.isInteger(intensity) &&
        intensity >= 0 &&
        intensity <= 100
      );
    case 'title':
      return (
        (preset === 'title' || preset === 'price' || preset === 'badge') &&
        typeof text === 'string' &&
        !!text.trim() &&
        Array.from(text).length <= 60 &&
        !/[\p{Cc}\p{Cs}]/u.test(text)
      );
    case 'transition':
      return (
        (style === 'dissolve' || style === 'black' || style === 'wipe') &&
        typeof frames === 'number' &&
        Number.isInteger(frames) &&
        frames >= 1 &&
        frames <= 60
      );
    case 'keyframe': {
      if (typeof channel !== 'string' || !Object.hasOwn(keyframeRanges, channel)) return false;
      const [min, max] = keyframeRanges[channel as keyof typeof keyframeRanges];
      return (
        typeof frame === 'number' &&
        Number.isSafeInteger(frame) &&
        frame >= 0 &&
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= min &&
        value <= max
      );
    }
    default:
      return false;
  }
}

// 同段可以组合不同效果，关键帧按通道和原片内帧区分。
export function visualChangeKey(change: VisualChange) {
  const target = change.type + ':' + change.clipId;
  return change.type === 'keyframe' ? target + ':' + change.channel + ':' + change.frame : target;
}

type Assets = Readonly<Record<string, EditorAsset>>;
type Transition = Extract<VisualChange, { type: 'transition' }>;

// 沿用图文工作区的画布百分比、字号和配色。文本只进图文轨，不改变字幕开关。
const textStyles = {
  title: { x: 50, y: 50, width: 80, height: 20, fontSize: 7 },
  price: { x: 24, y: 78, width: 38, height: 12, fontSize: 6, background: '#C63527' },
  badge: { x: 83, y: 9, width: 24, height: 8, fontSize: 4.5, background: '#20242C' },
};

function checkPicture(timeline: Timeline, clip: TimelineClip, assets?: Assets) {
  const track = timeline.tracks.find((item) => item.id === clip.track);
  if (!track || track.kind !== 'video' || track.hidden || clip.detachedFrom)
    throw Error('请选择可见视频轨上的画面片段。');
  if (track.locked) throw Error('请先解锁要修改的画面轨道。');
  if (clip.disabled || clip.effects?.disabled) throw Error('请先启用画面片段及其效果。');
  const asset = assets?.[clip.asset];
  if (
    assets &&
    (!asset ||
      asset.missing ||
      (asset.kind !== 'video' && asset.kind !== 'image') ||
      !clipFitsSource(clip, asset, timeline.fps))
  )
    throw Error('画面素材不可用或片段超出素材范围，请重新核对。');
}

// 只延伸或收回后一段的片头。切点、素材对应的时间线位置和片尾都保持不动。
function setTransition(
  timeline: Timeline,
  lane: TimelineClip[],
  index: number,
  change: Transition,
  assets?: Assets
) {
  const clip = lane[index];
  const previous = lane[index - 1];
  if (!previous) throw Error('转场需要同轨相邻的前一段画面。');
  checkPicture(timeline, previous, assets);
  if (clip.duration < 2 || previous.duration < 2) throw Error('转场两侧至少需要 2 帧画面。');
  const cut = previous.start + previous.duration;
  const overlap = cut - clip.start;
  if (overlap < 0 || overlap !== clip.fade_in || overlap >= clip.duration || overlap >= previous.duration)
    throw Error('转场两侧需要相邻，已有重叠须与淡入一致。');
  const start = cut - change.frames;
  const earlier = lane[index - 2];
  if (
    start <= previous.start ||
    start < previous.start + previous.fade_in ||
    (earlier && earlier.start + earlier.duration > start)
  )
    throw Error('前段转场余量不足，请缩短转场或调整已有淡入。');
  if (
    (previous.effects?.audioIn ?? previous.fade_in) +
      (previous.effects?.audioOut ?? Math.max(previous.fade_out, change.frames)) >
    previous.duration
  )
    throw Error('前段声音淡变会重叠，请缩短转场。');
  if (change.style === 'black') {
    // 过黑覆盖合成画布，不能顺带遮住未选择的下层画面。
    const lower = timeline.tracks
      .slice(
        0,
        timeline.tracks.findIndex((track) => track.id === clip.track)
      )
      .filter((track) => track.kind === 'video' && !track.hidden);
    if (
      lower.some((track) =>
        timeline.clips.some(
          (other) =>
            other.track === track.id &&
            !other.disabled &&
            other.start < cut &&
            other.start + other.duration > start
        )
      )
    )
      throw Error('过黑会遮住下层画面，请改用叠化或擦除。');
  }
  const added = change.frames - overlap;
  const effects = { ...clip.effects, transition: change.style };
  if (added) {
    if (
      clip.groupId ||
      clip.compoundId ||
      clip.splitLinked ||
      clip.stemPair ||
      timeline.clips.some((other) => other.splitLinked && other.detachedFrom === clip.id)
    )
      throw Error('转场会改变编组、复合片段或联动音画的相对位置，请先解除关联。');
    if (effects.regionMask?.keyframes?.length)
      throw Error('调整转场剪点会影响蒙版关键帧，请保留原重叠时长。');
    if (
      (clip.sourceDuration ?? clip.duration) !== clip.duration ||
      effects.freeze !== undefined ||
      effects.speedRamp !== undefined ||
      (effects.ramp && effects.ramp !== 'normal')
    )
      throw Error('变速或定格片段不能自动调整转场长度。');
    const asset = assets?.[clip.asset];
    const input = asset?.kind === 'image' || effects.reverse ? clip.in : clip.in - added;
    const duration = clip.duration + added;
    const next = lane[index + 1];
    const outgoing = next ? Math.max(0, clip.start + clip.duration - next.start) : 0;
    if (
      (effects.audioIn ?? change.frames) + (effects.audioOut ?? Math.max(clip.fade_out, outgoing)) >
        duration ||
      change.frames + clip.fade_out > duration
    )
      throw Error('后段淡变会重叠，请调整转场。');
    if (
      input < 0 ||
      (effects.reverse &&
        added > 0 &&
        asset?.kind !== 'image' &&
        (!asset?.duration || input + duration > Math.floor(asset.duration * timeline.fps + 0.01)))
    )
      throw Error('原素材余量不足，请缩短转场或先裁剪片头。');
    const limit = timelineLimits.projectSeconds * timeline.fps;
    if (effects.keyframes) {
      effects.keyframeOffset = (effects.keyframeOffset ?? 0) - added;
      if (Math.abs(effects.keyframeOffset) > limit) throw Error('转场后关键帧偏移超出范围。');
    }
    if (effects.motion && effects.motion !== 'still') {
      effects.motionOffset = (effects.motionOffset ?? 0) - added;
      effects.motionLength ??= clip.duration;
      if (effects.motionOffset < 0 || effects.motionOffset > limit)
        throw Error('片头运镜余量不足，请先调整运镜。');
    }
    clip.start = start;
    clip.in = input;
    clip.duration = duration;
    if (clip.sourceDuration !== undefined) clip.sourceDuration = duration;
  }
  clip.fade_in = change.frames;
  clip.effects = effects;
}

export function applyVisualChanges(timeline: Timeline, changes: VisualChange[], assets?: Assets): Timeline {
  if (!changes.length) return timeline;
  const seen = new Set<string>();
  const transitions = new Map<string, Transition>();
  const clips = timeline.clips.map((clip) => ({ ...clip }));
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  const targets = changes.map((change) => {
    if (!isVisualChange(change)) throw Error('画面修改参数无效，请重新生成方案。');
    const key = visualChangeKey(change);
    if (seen.has(key)) throw Error('同一画面参数不能重复修改。');
    seen.add(key);
    const clip = byId.get(change.clipId);
    if (!clip) throw Error('画面片段已变化，请重新选择。');
    checkPicture(timeline, clip, assets);
    return { change, clip, originalStart: clip.start };
  });
  for (const { change, clip } of targets) {
    if (change.type === 'transition') transitions.set(clip.id, change);
    if (change.type === 'grade') {
      clip.effects = { ...clip.effects, look: change.look, intensity: change.intensity };
    }
    if (change.type === 'keyframe') {
      const { channel, value } = change;
      const frame = change.frame + (clip.effects?.keyframeOffset ?? 0);
      if (
        change.frame >= clip.duration ||
        !Number.isSafeInteger(frame) ||
        Math.abs(frame) > timelineLimits.projectSeconds * timeline.fps
      )
        throw Error('关键帧超出片段可用范围。');
      const keyframes = { ...clip.effects?.keyframes };
      const points = [...(keyframes[channel] ?? [])];
      const index = points.findIndex((point) => point.frame === frame);
      if (index >= 0) points[index] = { ...points[index], value };
      else {
        if (points.length >= 32) throw Error('每个参数最多 32 个关键帧。');
        points.push({ frame, value });
        points.sort((left, right) => left.frame - right.frame);
      }
      keyframes[channel] = points;
      clip.effects = { ...clip.effects, keyframes };
    }
  }
  // 先按原片内时钟打点，再按接点顺序修改片头，输入顺序不影响关键帧位置。
  const result: MultitrackTimeline = { ...timeline, clips };
  if (transitions.size) {
    for (const track of timeline.tracks) {
      const lane = clips
        .filter((clip) => clip.track === track.id)
        .sort((left, right) => left.start - right.start);
      for (const [index, clip] of lane.entries()) {
        const change = transitions.get(clip.id);
        if (change) setTransition(timeline, lane, index, change, assets);
      }
    }
    // 延伸片头会改变主轨的范围记录，只延续原来已核对的时钟。
    if (assets && result.transcriptSource === transcriptSource(timeline, assets))
      result.transcriptSource = transcriptSource(result, assets);
  }
  const titles: TimelineGraphic[] = [];
  for (const { change, clip, originalStart } of targets) {
    if (change.type === 'keyframe' && originalStart + change.frame < clip.start)
      throw Error('缩短转场会移除本轮关键帧。');
    if (change.type !== 'title') continue;
    const start = Math.max(originalStart, clip.start);
    // 图文按画幅高度计算字号，渲染器不会自动折行。给全角字和描边留出宽度，
    // 只在最小字号仍放不下一行时折行，最多四行，左右保留 5% 安全边距。
    const style = textStyles[change.preset];
    const characters = Array.from(change.text);
    const minPixels = Math.max(1, Math.round(timeline.height / 100));
    const columns = Math.floor((timeline.width * 0.9 - 4) / minPixels);
    if (columns * 4 < characters.length) throw Error('当前画幅无法完整显示图文，请缩短文字。');
    const lines = Math.ceil(characters.length / columns);
    const length = Math.ceil(characters.length / lines);
    const width = Math.max(style.width, ((length * minPixels + 4) * 100) / timeline.width);
    const pixels = Math.floor(((timeline.width * width) / 100 - 4) / length);
    titles.push({
      id: crypto.randomUUID(),
      kind: 'text',
      text: Array.from({ length: lines }, (_, index) =>
        characters.slice(index * length, (index + 1) * length).join('')
      ).join('\n'),
      start,
      duration: Math.min(clip.start + clip.duration - start, 3 * timeline.fps),
      color: '#FFFFFF',
      align: 'center',
      opacity: 100,
      ...style,
      width,
      x: Math.min(95 - width / 2, Math.max(5 + width / 2, style.x)),
      fontSize: Math.min(style.fontSize, Math.max(1, (pixels * 100) / timeline.height)),
    });
  }
  if (titles.length)
    result.graphics = validateGraphics([...(timeline.graphics ?? []), ...titles], timeline.fps);
  return result;
}
