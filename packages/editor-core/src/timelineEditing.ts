// 剪辑上下文只含本轮临时编号和可公开的元数据，方案只接受明确的编辑动作。
import type { TimelineFps } from './timeline.ts';
import { isVisualChange, visualChangeKey, type VisualChange } from './visualActions.ts';
export { isVisualChange, type VisualChange };
export { applyVisualChanges } from './visualActions.ts';

// AI 上下文仍按单轮可核对的规模限制，独立于本机手动时间线容量。
export const timelineContextLimits = {
  seconds: 3600,
  tracks: 8,
  clips: 100,
  assets: 100,
  captions: 100,
  changes: 20,
} as const;

export type TimelineSkillId = 'proofread' | 'broll' | 'cleanup' | 'polish' | 'drama-trailer-montage';
export type TimelineSkillRequest =
  | { id: 'drama-trailer-montage'; version: 1; options: Record<string, never> }
  | { id: 'proofread'; version: 1; options: Record<string, never> }
  | { id: 'broll'; version: 1; options: { maxCount: number } }
  | { id: 'cleanup'; version: 1; options: { removeFillers: boolean } }
  | { id: 'polish'; version: 1; options: { removeFillers: boolean } };
export type SkillDecision =
  | { type: 'select'; captionId: string; reason: string }
  | { type: 'caption'; captionId: string; text: string; reason: 'typo' | 'punctuation' }
  | { type: 'overlay'; captionId: string; assetId: string; reason: string }
  | {
      type: 'omit';
      captionId: string;
      quote: string;
      occurrence: number;
      reason: 'filler' | 'retake' | 'repetition';
    }
  | { type: 'flag'; captionId: string; reason: 'tangent' }
  | { type: 'no_change'; reason: 'no_match' };
export interface TimelineSkillProposal {
  kind: 'timeline-skill';
  contextId: string;
  version: 1;
  skillId: TimelineSkillId;
  decisions: SkillDecision[];
}

export interface TimelineContext {
  skill?: TimelineSkillRequest;
  kind: 'timeline';
  id: string;
  fps: TimelineFps;
  durationFrames: number;
  playheadFrame: number;
  clips: {
    id: string;
    assetId: string;
    track: number;
    startFrame: number;
    durationFrames: number;
    volumeDb: number;
    selected: boolean;
  }[];
  captions: { id: string; startFrame: number; endFrame: number; text: string; selected: boolean }[];
  assets: { id: string; kind: 'video' | 'audio' | 'image'; name: string; durationFrames: number }[];
}

export type TimelineChange =
  | VisualChange
  | { type: 'cut'; captionId: string }
  | { type: 'caption'; captionId: string; text: string }
  | { type: 'volume'; clipId: string; volumeDb: number }
  | { type: 'overlay'; captionId: string; assetId: string };

export interface TimelineProposal {
  kind: 'timeline';
  contextId: string;
  changes: TimelineChange[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseTimelineProposal(value: unknown): TimelineProposal | undefined {
  if (
    !record(value) ||
    Object.keys(value).length !== 3 ||
    value.kind !== 'timeline' ||
    typeof value.contextId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.contextId) ||
    !Array.isArray(value.changes) ||
    !value.changes.length ||
    value.changes.length > timelineContextLimits.changes
  )
    return;
  const changes: TimelineChange[] = [];
  const seen = new Set<string>();
  for (const change of value.changes) {
    if (!record(change)) return;
    if (isVisualChange(change)) {
      const key = visualChangeKey(change);
      if (!/^c([1-9]\d?|100)$/.test(change.clipId) || seen.has(key)) return;
      seen.add(key);
      changes.push({ ...change });
      continue;
    }
    const { type, captionId, clipId, volumeDb, text, assetId } = change;
    if (Object.keys(change).length !== (type === 'cut' ? 2 : 3)) return;
    if (type === 'volume') {
      if (
        typeof clipId !== 'string' ||
        !/^c([1-9]\d?|100)$/.test(clipId) ||
        seen.has(clipId) ||
        typeof volumeDb !== 'number' ||
        !Number.isInteger(volumeDb) ||
        volumeDb < -60 ||
        volumeDb > 12
      )
        return;
      changes.push({ type, clipId, volumeDb });
      seen.add(clipId);
      continue;
    }
    if (
      typeof captionId !== 'string' ||
      !/^s([1-9]\d{0,2}|1\d{3}|2000)$/.test(captionId) ||
      typeof type !== 'string' ||
      seen.has(type + captionId) ||
      seen.has('cut' + captionId)
    )
      return;
    if (type === 'cut') {
      if (seen.has('caption' + captionId) || seen.has('overlay' + captionId)) return;
      changes.push({ type, captionId });
    } else if (
      type === 'caption' &&
      typeof text === 'string' &&
      text.trim() &&
      !text.includes('\0') &&
      Array.from(text).length <= 500
    ) {
      changes.push({ type, captionId, text });
    } else if (type === 'overlay' && typeof assetId === 'string' && /^a([1-9]\d?|100)$/.test(assetId)) {
      changes.push({ type, captionId, assetId });
    } else return;
    seen.add(type + captionId);
  }
  return { kind: 'timeline', contextId: value.contextId, changes };
}

export function parseTimelineSkills(value: unknown): TimelineSkillId[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<TimelineSkillId>();
  for (const item of value) {
    if (
      record(item) &&
      (item.id === 'proofread' ||
        item.id === 'broll' ||
        item.id === 'cleanup' ||
        item.id === 'polish' ||
        item.id === 'drama-trailer-montage') &&
      item.version === 1
    )
      ids.add(item.id);
  }
  return [...ids];
}

export function parseTimelineSkillProposal(value: unknown): TimelineSkillProposal | undefined {
  if (
    !record(value) ||
    Object.keys(value).length !== 5 ||
    value.kind !== 'timeline-skill' ||
    value.version !== 1 ||
    (value.skillId !== 'proofread' &&
      value.skillId !== 'broll' &&
      value.skillId !== 'cleanup' &&
      value.skillId !== 'polish' &&
      value.skillId !== 'drama-trailer-montage') ||
    typeof value.contextId !== 'string' ||
    !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value.contextId) ||
    !Array.isArray(value.decisions) ||
    value.decisions.length < 1 ||
    value.decisions.length > timelineContextLimits.changes
  )
    return;
  const decisions: SkillDecision[] = [];
  const used = new Set<string>();
  for (const item of value.decisions) {
    if (!record(item)) return;
    if (
      item.type === 'no_change' &&
      value.decisions.length === 1 &&
      Object.keys(item).length === 2 &&
      item.reason === 'no_match'
    ) {
      decisions.push({ type: item.type, reason: item.reason });
      continue;
    }
    const { type, captionId, text, reason, assetId } = item;
    if (value.skillId === 'drama-trailer-montage') {
      if (
        Object.keys(item).length !== 3 ||
        type !== 'select' ||
        typeof captionId !== 'string' ||
        !/^s(?:[1-9]\d{0,2}|1\d{3}|2000)$/.test(captionId) ||
        used.has(captionId) ||
        typeof reason !== 'string' ||
        !reason.trim() ||
        Array.from(reason).length > 80
      )
        return;
      used.add(captionId);
      decisions.push({ type, captionId, reason });
      continue;
    }
    if (value.skillId === 'broll') {
      if (
        Object.keys(item).length !== 4 ||
        type !== 'overlay' ||
        typeof captionId !== 'string' ||
        !/^s(?:[1-9]\d{0,2}|1\d{3}|2000)$/.test(captionId) ||
        used.has(captionId) ||
        typeof assetId !== 'string' ||
        !/^a([1-9]\d?|100)$/.test(assetId) ||
        typeof reason !== 'string' ||
        !reason.trim() ||
        Array.from(reason).length > 80
      )
        return;
      used.add(captionId);
      decisions.push({ type, captionId, assetId, reason });
      continue;
    }
    if (value.skillId === 'cleanup' || value.skillId === 'polish') {
      if (typeof captionId !== 'string' || !/^s(?:[1-9]\d{0,2}|1\d{3}|2000)$/.test(captionId)) return;
      if (type === 'flag') {
        if (Object.keys(item).length !== 3 || reason !== 'tangent' || used.has(captionId)) return;
        used.add(captionId);
        decisions.push({ type, captionId, reason });
        continue;
      }
      const { occurrence, quote } = item;
      if (
        Object.keys(item).length !== 5 ||
        type !== 'omit' ||
        typeof quote !== 'string' ||
        !quote.trim() ||
        quote.includes('\0') ||
        Array.from(quote).length > 500 ||
        typeof occurrence !== 'number' ||
        !Number.isInteger(occurrence) ||
        occurrence < 1 ||
        occurrence > 500 ||
        (reason !== 'filler' && reason !== 'retake' && reason !== 'repetition')
      )
        return;
      const key = JSON.stringify([captionId, quote, occurrence]);
      if (used.has(key)) return;
      used.add(key);
      decisions.push({ type, captionId, quote, occurrence, reason });
      continue;
    }
    if (
      Object.keys(item).length !== 4 ||
      type !== 'caption' ||
      typeof captionId !== 'string' ||
      !/^s(?:[1-9]\d{0,2}|1\d{3}|2000)$/.test(captionId) ||
      used.has(captionId) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.includes('\0') ||
      Array.from(text).length > 500 ||
      (reason !== 'typo' && reason !== 'punctuation')
    )
      return;
    used.add(captionId);
    decisions.push({ type, captionId, text, reason });
  }
  return {
    kind: value.kind,
    contextId: value.contextId,
    version: value.version,
    skillId: value.skillId,
    decisions,
  };
}
