// 当前时间线沿用工程顶层字段，只有非当前时间线在标签中保留快照。
import type { MultitrackTimeline } from '@/domain/multitrack';
import {
  isTimelineFps,
  timelineFrames,
  timelineLimits,
  type SequenceInstance,
  validateGraphics,
  validCompositing,
  validLayerBindings,
  validateColorGrade,
  validateRegionMask,
  validateSubjectMask,
  validateFraming,
  validateSpeedRamp,
} from '../../../../packages/editor-core/src/timeline.ts';
import { createTimeMap } from '../../../../packages/renderer/runtime/automation.js';
import { normalizeEditing, type Editing } from '../../../../packages/renderer/runtime/editing.js';
import {
  validMixChannel,
  validRouting,
  validStem,
} from '../../../../packages/renderer/runtime/mixerBounds.js';
import { sequenceLayers, validClipOverlaps } from '../../../../packages/renderer/runtime/timelineBounds.js';

export type TimelineContent = { timeline: MultitrackTimeline; editing: Editing; subtitles: boolean };
export type RenderTimeline = MultitrackTimeline & { sequenceSources?: Record<string, TimelineContent> };
export type TimelineBook = {
  activeId: string;
  tabs: { id: string; name: string; purpose: string; draft?: TimelineContent }[];
};

export function initialTimelineBook(): TimelineBook {
  return { activeId: 'main', tabs: [{ id: 'main', name: '主剪辑', purpose: '工程主时间线' }] };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 工程内容可能来自旧版本。仅在出现对应字段时校验新功能。
const ranges = new Map<string, readonly [number, number]>([
  ['x', [-100, 100]],
  ['y', [-100, 100]],
  ['scale', [10, 300]],
  ['opacity', [0, 100]],
  ['volume', [-60, 12]],
  ['rotation', [-360, 360]],
]);
function bounded(value: unknown, low: number, high: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
}

const sequenceFields = new Set([
  'id',
  'sourceId',
  'start',
  'in',
  'duration',
  'muted',
  'disabled',
  'volumeDb',
  'transparent',
]);
function sequenceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(value) &&
    !['__proto__', 'constructor', 'prototype'].includes(value)
  );
}

function validReferences(raw: unknown, fps: number): raw is SequenceInstance[] {
  if (!Array.isArray(raw) || raw.length > 64) return false;
  const maximum = timelineLimits.projectSeconds * fps;
  const ids = new Set<string>();
  for (const item of raw) {
    if (
      !record(item) ||
      Object.keys(item).some((key) => !sequenceFields.has(key)) ||
      !sequenceId(item.id) ||
      !sequenceId(item.sourceId) ||
      ids.has(item.id) ||
      !bounded(item.duration, 1, maximum) ||
      !Number.isSafeInteger(item.duration) ||
      !bounded(item.start, 0, maximum - item.duration) ||
      !Number.isSafeInteger(item.start) ||
      !bounded(item.in, 0, maximum - item.duration) ||
      !Number.isSafeInteger(item.in) ||
      (item.volumeDb !== undefined && !bounded(item.volumeDb, -60, 12)) ||
      [item.muted, item.disabled, item.transparent].some(
        (flag) => flag !== undefined && typeof flag !== 'boolean'
      )
    )
      return false;
    ids.add(item.id);
  }
  return true;
}

function renderedFrames(content: TimelineContent) {
  const { fps } = content.timeline;
  const frames = timelineFrames(content.timeline);
  if (!frames) return 0;
  const speed = content.editing.automation;
  if (!speed?.points.some((point) => point.speed !== 1)) return frames;
  return Math.max(1, Math.round(createTimeMap(speed, frames / fps, fps).duration * fps));
}

// 子序列引用只有编号。每次预览、导出或批量提交时解析本轮草稿，避免旧版本混入。
export function resolveSequences(
  book: TimelineBook,
  active: TimelineContent,
  rootId = book.activeId,
  rootContent?: TimelineContent
) {
  const tabs = new Map(book.tabs.map((tab) => [tab.id, tab]));
  const slots = new Set<string>();
  const sources: Record<string, TimelineContent> = Object.create(null);
  const visiting = new Set<string>();
  const lengths = new Map<string, number>();
  const depths = new Map<string, number>();
  function visit(id: string, depth: number): number {
    if (visiting.has(id)) throw Error('不能循环引用时间线。');
    if (depth > 4) throw Error('嵌套序列最多 4 层。');
    const visited = depths.get(id);
    if (visited !== undefined && visited >= depth) return lengths.get(id)!;
    const tab = tabs.get(id);
    const source = id === rootId && rootContent ? rootContent : id === book.activeId ? active : tab?.draft;
    if (!source || !tab) throw Error('引用的子序列已丢失，请检查时间线。');
    const { timeline } = source;
    if (timeline.nested !== undefined && !validReferences(timeline.nested, timeline.fps))
      throw Error('嵌套序列参数无效，请检查起点、时长或音量。');
    if (timeline.clips.length + (timeline.nested?.length ?? 0) > timelineLimits.clips)
      throw Error('时间线和嵌套片段合计超过 1000 段。');
    if (timeline.nested?.length) sequenceLayers(timeline.nested, timeline.tracks.length);
    visiting.add(id);
    for (const instance of timeline.nested ?? []) {
      const available = visit(instance.sourceId, depth + 1);
      const child = sources[instance.sourceId];
      if (child.timeline.fps !== timeline.fps) throw Error('子序列与父时间线的帧率不同。');
      if (instance.in + instance.duration > available)
        throw Error(
          '「' + tabs.get(instance.sourceId)?.name + '」的取用范围超出子序列片尾，请在嵌套序列中修剪。'
        );
    }
    visiting.delete(id);
    for (const clip of timeline.clips) slots.add(clip.asset);
    for (const layer of timeline.graphics ?? []) if (layer.kind === 'image') slots.add(layer.asset);
    if (id !== rootId) sources[id] = { timeline, editing: source.editing, subtitles: source.subtitles };
    const frames = renderedFrames(source);
    lengths.set(id, frames);
    depths.set(id, depth);
    return frames;
  }
  visit(rootId, 0);
  return { sources, slots };
}

export function sequenceChoices(book: TimelineBook, active: TimelineContent) {
  return book.tabs
    .filter((tab) => tab.id !== book.activeId)
    .map((tab) => {
      const { id, name, draft } = tab;
      let frames = 0;
      let problem: string | undefined;
      try {
        if (!draft || !sequenceId(id)) throw Error('无法读取此时间线。');
        const source = resolveSequences(book, active, id);
        if (Object.hasOwn(source.sources, book.activeId)) throw Error('不能循环引用时间线。');
        if (draft.timeline.fps !== active.timeline.fps) throw Error('时间线帧率不同。');
        frames = renderedFrames(draft);
        if (frames < 1) throw Error('时间线为空。');
      } catch (reason) {
        problem = reason instanceof Error ? reason.message : '无法读取此时间线。';
      }
      return { id, name, frames, problem };
    });
}
function validAnimation(effects: unknown, maxFrames: number, duration: unknown) {
  if (effects === undefined) return true;
  if (!record(effects) || !validCompositing(effects)) return false;
  if (effects.colorGrade !== undefined) validateColorGrade(effects.colorGrade);
  if (effects.speedRamp !== undefined) validateSpeedRamp(effects.speedRamp);
  if (effects.regionMask !== undefined) {
    const region = validateRegionMask(effects.regionMask);
    if (typeof duration !== 'number' || region.keyframes?.some((key) => key.frame >= duration)) return false;
  }
  const { keyframes, keyframeOffset, rotation } = effects;
  if (rotation !== undefined && !bounded(rotation, -360, 360)) return false;
  if (
    keyframeOffset !== undefined &&
    (!bounded(keyframeOffset, -maxFrames, maxFrames) || !Number.isInteger(keyframeOffset))
  )
    return false;
  if (keyframes === undefined) return true;
  if (!record(keyframes)) return false;
  for (const [key, points] of Object.entries(keyframes)) {
    const limits = ranges.get(key);
    if (!limits || !Array.isArray(points) || points.length > 32) return false;
    let last = -Infinity;
    for (const point of points) {
      if (
        !record(point) ||
        !bounded(point.frame, -maxFrames, maxFrames) ||
        !Number.isInteger(point.frame) ||
        point.frame <= last ||
        !bounded(point.value, limits[0], limits[1])
      )
        return false;
      if (
        point.curve !== undefined &&
        point.curve !== 'linear' &&
        point.curve !== 'hold' &&
        point.curve !== 'bezier'
      )
        return false;
      const ease = point.ease;
      if (
        ease !== undefined &&
        (!Array.isArray(ease) ||
          ease.length !== 4 ||
          !ease.every((v) => bounded(v, 0, 1)) ||
          ease[0] > ease[2])
      )
        return false;
      last = point.frame;
    }
  }
  return true;
}
function validAdjustments(layers: unknown, maxFrames: number) {
  if (layers === undefined) return true;
  if (!Array.isArray(layers) || layers.length > 8) return false;
  const ids = new Set<string>();
  for (const layer of layers) {
    if (
      !record(layer) ||
      typeof layer.id !== 'string' ||
      !layer.id ||
      ids.has(layer.id) ||
      typeof layer.name !== 'string' ||
      !layer.name.trim() ||
      Array.from(layer.name).length > 80 ||
      !bounded(layer.start, 0, maxFrames - 1) ||
      !Number.isInteger(layer.start) ||
      !bounded(layer.duration, 1, maxFrames - layer.start) ||
      !Number.isInteger(layer.duration) ||
      (layer.disabled !== undefined && typeof layer.disabled !== 'boolean') ||
      !record(layer.effects) ||
      layer.effects.reframe !== undefined ||
      layer.effects.subjectMask !== undefined
    )
      return false;
    ids.add(layer.id);
    for (const [k, v] of Object.entries(layer.effects)) {
      if (k === 'disabled' && typeof v !== 'boolean') return false;
      if (k === 'exposure' && !bounded(v, -2, 2)) return false;
      if (['contrast', 'saturation', 'temperature', 'tint'].includes(k) && !bounded(v, -100, 100))
        return false;
      if (k === 'grain' && !bounded(v, 0, 100)) return false;
    }
  }
  return true;
}
function validTimeline(value: unknown): value is MultitrackTimeline {
  if (!record(value) || !isTimelineFps(value.fps) || !validLayerBindings(value)) return false;
  if ('sequenceSources' in value || (value.nested !== undefined && !validReferences(value.nested, value.fps)))
    return false;
  if (value.graphics !== undefined) validateGraphics(value.graphics, value.fps);
  const maxFrames = timelineLimits.projectSeconds * value.fps;
  const maxSourceFrames = timelineLimits.assetSeconds * value.fps;
  if (
    !validAdjustments(value.adjustments, maxFrames) ||
    !validRouting(value) ||
    (value.master !== undefined && !validMixChannel(value.master)) ||
    value.version !== 1 ||
    (value.inFrame !== undefined &&
      (!bounded(value.inFrame, 0, maxFrames - 1) || !Number.isInteger(value.inFrame))) ||
    (value.outFrame !== undefined &&
      (!bounded(value.outFrame, 1, maxFrames) || !Number.isInteger(value.outFrame))) ||
    (value.inFrame !== undefined && value.outFrame !== undefined && value.inFrame >= value.outFrame) ||
    (value.markers !== undefined &&
      (!Array.isArray(value.markers) ||
        value.markers.some(
          (marker: unknown) =>
            !record(marker) || !bounded(marker.frame, 0, maxFrames - 1) || !Number.isInteger(marker.frame)
        ))) ||
    ![value.width, value.height].every(
      (n) => typeof n === 'number' && Number.isInteger(n) && n >= 16 && n <= 4096 && n % 2 === 0
    ) ||
    !Array.isArray(value.tracks) ||
    !value.tracks.length ||
    value.tracks.length > timelineLimits.tracks ||
    !Array.isArray(value.clips) ||
    value.clips.length > timelineLimits.clips
  )
    return false;
  const tracks = new Set<string>(),
    clips = new Set<string>();
  for (const track of value.tracks) {
    if (
      !record(track) ||
      typeof track.id !== 'string' ||
      !track.id ||
      tracks.has(track.id) ||
      typeof track.name !== 'string' ||
      (track.kind !== 'video' && track.kind !== 'audio') ||
      typeof track.muted !== 'boolean' ||
      typeof track.hidden !== 'boolean' ||
      (track.syncLocked !== undefined && typeof track.syncLocked !== 'boolean') ||
      (track.height !== undefined &&
        (typeof track.height !== 'number' ||
          !Number.isInteger(track.height) ||
          track.height < 48 ||
          track.height > 132)) ||
      (track.color !== undefined &&
        (typeof track.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(track.color))) ||
      !validMixChannel(track) ||
      (track.duckDb !== undefined &&
        (typeof track.duckDb !== 'number' ||
          !Number.isFinite(track.duckDb) ||
          track.duckDb < 0 ||
          track.duckDb > 24)) ||
      (track.duckUnder !== undefined && (typeof track.duckUnder !== 'string' || track.duckUnder === track.id))
    )
      return false;
    tracks.add(track.id);
  }
  if (value.tracks.some((track) => track.duckUnder !== undefined && !tracks.has(track.duckUnder)))
    return false;
  for (const clip of value.clips) {
    if (record(clip) && record(clip.effects) && clip.effects.reframe !== undefined) {
      if (!value.tracks.some((track) => track.id === clip.track && track.kind === 'video')) return false;
      validateFraming(clip.effects.reframe, value.fps);
    }
    if (record(clip) && record(clip.effects) && clip.effects.subjectMask !== undefined) {
      if (
        !value.tracks.some((track) => track.id === clip.track && track.kind === 'video') ||
        typeof clip.in !== 'number' ||
        typeof clip.duration !== 'number' ||
        (clip.sourceDuration !== undefined && typeof clip.sourceDuration !== 'number')
      )
        return false;
      validateSubjectMask(
        clip.effects.subjectMask,
        { in: clip.in, duration: clip.duration, sourceDuration: clip.sourceDuration },
        value.fps
      );
    }
    if (
      !record(clip) ||
      typeof clip.id !== 'string' ||
      clips.has(clip.id) ||
      typeof clip.asset !== 'string' ||
      typeof clip.track !== 'string' ||
      !tracks.has(clip.track) ||
      typeof clip.volume_db !== 'number' ||
      !Number.isFinite(clip.volume_db) ||
      !validAnimation(clip.effects, maxFrames, clip.duration) ||
      !validStem(clip) ||
      [clip.compoundId, clip.groupId].some(
        (id) => id !== undefined && (typeof id !== 'string' || !id || id.length > 80)
      ) ||
      (clip.compoundName !== undefined &&
        (typeof clip.compoundName !== 'string' ||
          !clip.compoundName.trim() ||
          clip.compoundName.length > 60)) ||
      (clip.splitLinked === true && !clip.detachedFrom) ||
      (clip.sourceDuration !== undefined &&
        (!bounded(clip.sourceDuration, 1, maxSourceFrames - Number(clip.in)) ||
          !Number.isInteger(clip.sourceDuration) ||
          clip.sourceDuration * 10 < Number(clip.duration) ||
          clip.sourceDuration > 100 * Number(clip.duration))) ||
      [clip.disabled, clip.audioMuted, clip.audioDetached, clip.splitLinked, clip.keepPitch].some(
        (flag) => flag !== undefined && typeof flag !== 'boolean'
      ) ||
      (clip.detachedFrom !== undefined &&
        (typeof clip.detachedFrom !== 'string' ||
          !clip.detachedFrom ||
          clip.detachedFrom === clip.id ||
          clip.audioDetached === true)) ||
      ![clip.in, clip.start, clip.duration, clip.fade_in, clip.fade_out].every(
        (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
      ) ||
      !clip.duration ||
      Number(clip.in) > maxSourceFrames ||
      Number(clip.start) + Number(clip.duration) > maxFrames ||
      Number(clip.fade_in) + Number(clip.fade_out) > Number(clip.duration)
    )
      return false;
    clips.add(clip.id);
  }
  return validClipOverlaps(value.clips);
}
export function readTimeline(raw: unknown) {
  const timeline = record(raw) && !Object.hasOwn(raw, 'fps') ? { ...raw, fps: 30 } : raw;
  if (!validTimeline(timeline)) throw Error('时间线存档不完整，请打开其他保存版本。');
  return timeline;
}
export function readTimelineBook(raw: unknown): TimelineBook {
  if (raw === undefined || raw === null) return initialTimelineBook();
  const invalid = '时间线存档不完整，请打开其他保存版本。';
  if (!record(raw) || typeof raw.activeId !== 'string' || !Array.isArray(raw.tabs)) throw Error(invalid);
  const activeId = raw.activeId;
  const ids = new Set<string>();
  const tabs = raw.tabs.map((tab: unknown) => {
    if (
      !record(tab) ||
      typeof tab.id !== 'string' ||
      !tab.id ||
      ids.has(tab.id) ||
      typeof tab.name !== 'string' ||
      !tab.name.trim() ||
      typeof tab.purpose !== 'string'
    )
      throw Error(invalid);
    ids.add(tab.id);
    const header = { id: tab.id, name: tab.name, purpose: tab.purpose };
    if (tab.id === activeId) {
      if (tab.draft !== undefined) throw Error(invalid);
      return header;
    }
    const draft = tab.draft;
    if (!record(draft) || typeof draft.subtitles !== 'boolean' || !record(draft.editing))
      throw Error(invalid);
    return {
      ...header,
      draft: {
        timeline: readTimeline(draft.timeline),
        subtitles: draft.subtitles,
        editing: normalizeEditing(draft.editing),
      },
    };
  });
  if (!ids.has(activeId)) throw Error(invalid);
  return { activeId, tabs };
}

export function changeTimeline(
  book: TimelineBook,
  current: TimelineContent,
  id: string,
  create: boolean | { timeline: MultitrackTimeline; name: string; copyCurrent?: true } = false
) {
  const target = book.tabs.find((tab) => tab.id === id);
  if (!id || (create ? !!target : !target?.draft)) throw Error('无法切换到指定时间线。');
  const content =
    target?.draft ??
    (typeof create === 'object'
      ? create.copyCurrent
        ? structuredClone({ ...current, timeline: create.timeline })
        : { timeline: create.timeline, editing: normalizeEditing(), subtitles: false }
      : structuredClone(current));
  const tabs: TimelineBook['tabs'] = book.tabs.map((tab) => {
    if (tab.id === book.activeId) return { ...tab, draft: current };
    if (tab.id === id) return { id, name: tab.name, purpose: tab.purpose };
    return tab;
  });
  if (create)
    tabs.push({
      id,
      name: (typeof create === 'object' && create.name.trim()) || '时间线 ' + (tabs.length + 1),
      purpose: '独立草稿，共用工程素材',
    });
  return { book: { activeId: id, tabs }, content };
}
