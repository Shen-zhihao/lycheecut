// 当前时间线沿用工程顶层字段，只有非当前时间线在标签中保留快照。
import type { MultitrackTimeline } from '@/domain/multitrack';
import {
  isTimelineFps,
  timelineLimits,
  validateGraphics,
  validateColorGrade,
  validateRegionMask,
  validateSpeedRamp,
} from '../../../../packages/editor-core/src/timeline.ts';
import { normalizeEditing, type Editing } from '../../../../packages/renderer/runtime/editing.js';
import { validMixChannel, validStem } from '../../../../packages/renderer/runtime/mixerBounds.js';
import { validClipOverlaps } from '../../../../packages/renderer/runtime/timelineBounds.js';

export type TimelineContent = { timeline: MultitrackTimeline; editing: Editing; subtitles: boolean };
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
function validAnimation(effects: unknown, maxFrames: number, duration: unknown) {
  if (effects === undefined) return true;
  if (!record(effects)) return false;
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
      !record(layer.effects)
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
  if (!record(value) || !isTimelineFps(value.fps)) return false;
  if (value.graphics !== undefined) validateGraphics(value.graphics, value.fps);
  const maxFrames = timelineLimits.projectSeconds * value.fps;
  const maxSourceFrames = timelineLimits.assetSeconds * value.fps;
  if (
    !validAdjustments(value.adjustments, maxFrames) ||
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

export function changeTimeline(book: TimelineBook, current: TimelineContent, id: string, create = false) {
  const target = book.tabs.find((tab) => tab.id === id);
  if (!id || (create ? !!target : !target?.draft)) throw Error('无法切换到指定时间线。');
  const content = target?.draft ?? structuredClone(current);
  const tabs: TimelineBook['tabs'] = book.tabs.map((tab) => {
    if (tab.id === book.activeId) return { ...tab, draft: current };
    if (tab.id === id) return { id, name: tab.name, purpose: tab.purpose };
    return tab;
  });
  if (create) tabs.push({ id, name: '时间线 ' + (tabs.length + 1), purpose: '独立草稿，共用工程素材' });
  return { book: { activeId: id, tabs }, content };
}
