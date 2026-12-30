// 桌面、无界面共用的候选合成。仅替换选定画面的构图或蒙版，其余轨道和特效保持原样。
import { brushSubject } from '../../renderer/runtime/subjectTracking.js';
import { bindMotion, motionFromSubject } from './motion.ts';
import type { Timeline, TimelineClip } from './timeline.ts';
import { validateFraming, type FramingTrack } from '../../renderer/runtime/autoReframe.js';
import { validateSubjectMask, type SubjectMask } from '../../renderer/runtime/subjectMask.js';
export const framingRatios = {
  '9:16': [9, 16],
  '16:9': [16, 9],
  '1:1': [1, 1],
  '4:5': [4, 5],
  '3:4': [3, 4],
  '4:3': [4, 3],
} as const;
export type FramingRatio = keyof typeof framingRatios;
export type FramingChange = { clipId: string; track: FramingTrack };
export function editablePicture(timeline: Timeline, clip: TimelineClip) {
  const track = timeline.tracks.find((item) => item.id === clip.track);
  return (
    track?.kind === 'video' &&
    !track.hidden &&
    !track.locked &&
    !clip.disabled &&
    !clip.detachedFrom &&
    !clip.effects?.disabled
  );
}
export function framingSize(timeline: Pick<Timeline, 'width' | 'height'>, ratio: FramingRatio) {
  if (!Object.hasOwn(framingRatios, ratio)) throw Error('画幅无效。');
  const [x, y] = framingRatios[ratio];
  const unit =
    Math.max(
      Math.ceil(8 / Math.min(x, y)),
      Math.floor(Math.max(timeline.width, timeline.height) / Math.max(x, y) / 2)
    ) * 2;
  return { width: x * unit, height: y * unit };
}
export function applyFraming(timeline: Timeline, ratio: FramingRatio, changes: FramingChange[]): Timeline {
  const size = framingSize(timeline, ratio);
  const requested = new Map(changes.map((item) => [item.clipId, item.track]));
  const aspectChanges = timeline.width * size.height !== timeline.height * size.width;
  if (timeline.clips.some((clip) => clip.effects?.regionMask && (aspectChanges || requested.has(clip.id))))
    throw Error('画布蒙版会因重构错位。请在副本中先移除钢笔蒙版或跟踪框，再按新画幅绑定。');
  if (!changes.length || requested.size !== changes.length) throw Error('请选择要重构的片段。');
  const clips = timeline.clips.map((clip) => {
    if (!requested.has(clip.id)) return clip;
    if (!editablePicture(timeline, clip)) throw Error('请先解锁并显示视频片段。');
    const reframe = validateFraming(requested.get(clip.id), timeline.fps);
    requested.delete(clip.id);
    return { ...clip, effects: { ...clip.effects, reframe } };
  });
  if (requested.size) throw Error('片段已变化，请重新分析。');
  return { ...timeline, ...size, clips };
}
export function applySubject(timeline: Timeline, clipId: string, mask: SubjectMask): Timeline {
  const clip = timeline.clips.find((item) => item.id === clipId);
  if (!clip || !editablePicture(timeline, clip)) throw Error('请先解锁并显示视频片段。');
  const subjectMask = validateSubjectMask(mask, clip, timeline.fps);
  return {
    ...timeline,
    clips: timeline.clips.map((item) =>
      item === clip ? { ...clip, effects: { ...clip.effects, subjectMask } } : item
    ),
  };
}

export type SubjectEffect = 'cutout' | 'blur' | 'blur_background' | 'track_blur' | 'track_label';
export type SubjectOutput = { mask: SubjectMask; width: number; height: number; uncertainFrames: number[] };
export type SubjectAction = { effect: SubjectEffect; feather?: number; text?: string };
export function subjectEdit(
  timeline: Timeline,
  clip: TimelineClip,
  output: SubjectOutput,
  options: SubjectAction
) {
  const { mask, width, height, uncertainFrames } = output;
  const { effect, feather = mask.feather, text } = options;
  if (effect === 'track_blur' || effect === 'track_label') {
    if (uncertainFrames.length) throw Error('有不稳定帧，请先在检查器中复查。');
    const motion = motionFromSubject(mask, clip, width, height);
    return bindMotion(
      timeline,
      motion,
      effect === 'track_label' ? { kind: 'label', text: text ?? '' } : { kind: 'blur', strength: 30 }
    );
  }
  if (!['cutout', 'blur', 'blur_background'].includes(effect)) throw Error('主体处理方式无效。');
  return applySubject(timeline, clip.id, {
    ...mask,
    mode: effect === 'cutout' ? 'cutout' : 'blur',
    inverted: effect === 'blur_background',
    feather,
  });
}

export type SceneRange = { start: number; end: number };
export type SceneHit = {
  assetId: string;
  startFrame: number;
  endFrame: number;
  posterFrame: number;
  labels: string[];
  score?: number;
};
export type IndexedScene = SceneHit & { feature: string };
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
const invalid = '画面分析结果无效，请重新分析。';
export function decodeFeature(value: unknown) {
  if (typeof value !== 'string' || value.length !== 2732 || !/^[A-Za-z0-9+/]+=$/.test(value))
    throw Error(invalid);
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (letter) => letter.charCodeAt(0));
  if (bytes.length !== 2048 || btoa(binary) !== value) throw Error(invalid);
  const view = new DataView(bytes.buffer);
  const vector = Float32Array.from({ length: 512 }, (_, i) => view.getFloat32(i * 4, true));
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || Math.abs(norm - 1) > 0.001) throw Error(invalid);
  return vector;
}
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
export function readSceneIndex(
  value: unknown,
  assetId: string,
  frames: number,
  ranges: SceneRange[] = [{ start: 0, end: frames }]
): IndexedScene[] {
  if (
    !record(value) ||
    !Array.isArray(value.scenes) ||
    !value.scenes.length ||
    value.scenes.length > 480 ||
    !integer(frames) ||
    frames < 1
  )
    throw Error(invalid);
  let group = 0,
    cursor = ranges[group]?.start;
  const scenes = value.scenes.map((item: unknown) => {
    if (!record(item) || Object.keys(item).length !== 5) throw Error(invalid);
    const { startFrame, endFrame, posterFrame, labels, feature } = item;
    if (
      !ranges[group] ||
      startFrame !== cursor ||
      !integer(endFrame) ||
      endFrame > ranges[group].end ||
      endFrame > frames ||
      !integer(posterFrame) ||
      posterFrame < cursor ||
      posterFrame >= endFrame ||
      !Array.isArray(labels) ||
      labels.length > 3 ||
      !labels.every((label: unknown) => typeof label === 'string' && /^\p{Script=Han}{1,16}$/u.test(label)) ||
      typeof feature !== 'string'
    )
      throw Error(invalid);
    decodeFeature(feature);
    cursor = endFrame === ranges[group].end ? ranges[++group]?.start : endFrame;
    return { assetId, startFrame, endFrame, posterFrame, labels, feature };
  });
  if (group !== ranges.length) throw Error(invalid);
  return scenes;
}
export function publicScene({
  assetId,
  startFrame,
  endFrame,
  posterFrame,
  labels,
  score,
}: SceneHit): SceneHit {
  return { assetId, startFrame, endFrame, posterFrame, labels, ...(score === undefined ? {} : { score }) };
}
export function searchScenes(rows: IndexedScene[], feature: unknown): SceneHit[] {
  const query = decodeFeature(feature);
  const sorted = rows
    .map((row) => {
      const vector = decodeFeature(row.feature);
      let dot = 0;
      for (let i = 0; i < vector.length; i++) dot += vector[i] * query[i];
      return { ...publicScene(row), score: Math.min(1, Math.max(-1, Math.round(dot * 10000) / 10000)) };
    })
    .sort((a, b) => b.score - a.score);
  // 只展示接近头部的相关结果。相似度用于排序，不代表识别概率。
  const floor = Math.max(0.35, (sorted[0]?.score ?? 0) - 0.055);
  return sorted.filter((row) => row.score >= floor);
}
export function readSubjectOutput(value: unknown, clip: TimelineClip, fps: number): SubjectOutput {
  if (
    !record(value) ||
    !integer(value.width) ||
    !integer(value.height) ||
    value.width < 1 ||
    value.height < 1 ||
    !Array.isArray(value.uncertainFrames) ||
    !value.uncertainFrames.every((frame: unknown) => integer(frame) && frame >= 0 && frame < clip.duration) ||
    new Set(value.uncertainFrames).size !== value.uncertainFrames.length
  )
    throw Error(invalid);
  return {
    mask: validateSubjectMask(value.mask, clip, fps),
    width: value.width,
    height: value.height,
    uncertainFrames: value.uncertainFrames,
  };
}
export function readFramingOutput(value: unknown, clip: TimelineClip, fps: number) {
  if (
    !record(value) ||
    !integer(value.samples) ||
    value.samples < 1 ||
    value.samples > 300 ||
    !integer(value.uncertain) ||
    value.uncertain < 0 ||
    value.uncertain > value.samples
  )
    throw Error(invalid);
  const track = validateFraming(value.track, fps);
  if (
    track.points[0].frame !== clip.in ||
    track.points[track.points.length - 1].frame >= clip.in + (clip.sourceDuration ?? clip.duration)
  )
    throw Error(invalid);
  return { track, samples: value.samples, uncertain: value.uncertain };
}

// 手动修补与取景只接受有界的片内帧和百分比，不能直接注入蒙版数据或滤镜表达式。
function coordinates(value: unknown) {
  if (!record(value)) throw Error(invalid);
  const { x, y } = value;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    x > 100 ||
    y < 0 ||
    y > 100
  )
    throw Error(invalid);
  return { x: x / 100, y: y / 100 };
}
export function manualFraming(clip: TimelineClip, fps: number, points: unknown): FramingTrack {
  if (!Array.isArray(points) || !points.length || points.length > 32) throw Error(invalid);
  return validateFraming(
    {
      points: points.map((item: unknown) => {
        if (
          !record(item) ||
          !integer(item.frame) ||
          item.frame < 0 ||
          item.frame >= (clip.sourceDuration ?? clip.duration) ||
          Object.keys(item).some((key) => !['frame', 'x', 'y', 'cut'].includes(key)) ||
          (item.cut !== undefined && item.cut !== true)
        )
          throw Error(invalid);
        return { frame: clip.in + item.frame, ...coordinates(item), ...(item.cut ? { cut: true } : {}) };
      }),
    },
    fps
  );
}
export function repairSubject(clip: TimelineClip, fps: number, strokes: unknown) {
  let mask = validateSubjectMask(clip.effects?.subjectMask, clip, fps);
  if (strokes === undefined) return mask;
  if (!Array.isArray(strokes) || strokes.length < 1 || strokes.length > 16) throw Error(invalid);
  for (const stroke of strokes) {
    if (!record(stroke) || Object.keys(stroke).length !== 4) throw Error(invalid);
    const { frame, radius, mode, points } = stroke;
    if (
      !integer(frame) ||
      frame < 0 ||
      frame >= clip.duration ||
      !integer(radius) ||
      radius < 1 ||
      radius > 48 ||
      (mode !== 'restore' && mode !== 'erase') ||
      !Array.isArray(points) ||
      !points.length ||
      points.length > 32
    )
      throw Error(invalid);
    const path = points.map((point: unknown) => {
      if (!record(point) || Object.keys(point).length !== 2) throw Error(invalid);
      return coordinates(point);
    });
    mask = brushSubject(mask, clip.in + frame, path, radius, mode === 'restore');
  }
  return mask;
}
