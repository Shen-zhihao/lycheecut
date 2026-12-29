// 将本次共享中已上轨的素材和片段映射到既有编辑动作，工程内编号始终留在桌面。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { splitClip, timelineFrames } from '@/domain/timeline';
import { transcriptSource, type FrameRange } from '@/domain/multitrack';
import { createTimeMap, hasAutomation } from '../../../../../../packages/renderer/runtime/automation.js';
import { isVisualChange, parseTimelineProposal } from '@/domain/timelineEditing';
import { captureTimeline, planTimeline } from '@/pages/smartEdit/lib/editProposal';
import {
  planSemanticEdits,
  semanticWords,
  SemanticEditError,
  SEMANTIC_REASONS,
  type SemanticCutRequest,
  type SemanticReason,
} from '@/domain/semanticEdit';
import type { TimelineSpeech } from '@/domain/timelineSpeech';
import type { Caption } from '../../../../../../packages/renderer/runtime/editing';
import { captionStyleChange } from '../../../../../../packages/editor-core/src/editCandidates.ts';
import type { WholeResult } from './index';
import { wholeSource } from '../../../../../../packages/renderer/runtime/wholeEdit.js';

export type SharedClip = {
  clipId: string;
  assetId: string;
  startFrame: number;
  endFrame: number;
  sourceStartFrame: number;
};
type ProposalResult = WholeResult | { code: 'invalid_input' | 'snapshot_stale' | 'not_ready' };

function selectedClips(timeline: NonNullable<EditorController['timeline']>, shared: SharedClip[]) {
  if (timeline.clips.length !== shared.length) return;
  const sorted = [...timeline.clips].sort((a, b) => a.start - b.start);
  return sorted.every((clip, index) => {
    const range = shared[index];
    return (
      range.startFrame === clip.start &&
      range.endFrame === clip.start + clip.duration &&
      range.sourceStartFrame === clip.in
    );
  })
    ? sorted
    : undefined;
}

export function captionSettings(app: EditorController) {
  const style = app.editing.caption_style;
  return {
    status: 'succeeded',
    visible: app.subtitles === true,
    captionCount: app.editing.captions.length,
    style: {
      fontSize: style.font_size,
      color: style.color,
      x: style.x,
      y: style.y,
      outlineWidth: style.outline_width,
      outlineColor: style.outline_color,
      background: style.background,
    },
  };
}

export function captionStyleProposal(app: EditorController, args: Record<string, unknown>): ProposalResult {
  const hasVisible = Object.hasOwn(args, 'visible');
  if (!hasVisible && !Object.hasOwn(args, 'style')) return { code: 'invalid_input' };
  let visible = app.subtitles;
  if (hasVisible) {
    if (typeof args.visible !== 'boolean') return { code: 'invalid_input' };
    visible = args.visible;
  }
  const style = captionStyleChange(app.editing.caption_style, args.style);
  if ('code' in style) return { code: 'invalid_input' };
  if (!app.timeline?.clips.length) return { code: 'not_ready' };
  const { nextStyle, changes } = style;
  if (visible !== app.subtitles)
    changes.push({ kind: 'caption_style', frame: 0, label: visible ? '显示字幕' : '隐藏字幕' });
  if (!changes.length) return { code: 'invalid_input' };
  const sourceFrames = timelineFrames(app.timeline);
  const sourceDuration = sourceFrames / 30;
  return {
    id: crypto.randomUUID(),
    mode: 'caption_style',
    rows: [],
    visual: [],
    changes,
    frames: sourceFrames,
    sourceFrames,
    music: 'unchecked',
    keepFrames: 0,
    expires: Date.now() + 900000,
    plan: {
      timeline: app.timeline,
      editing: { ...app.editing, caption_style: nextStyle },
      subtitles: visible,
      sourceDuration,
      timeMap: createTimeMap(app.editing.automation, sourceDuration),
    },
  };
}

export function transcriptProposal(
  app: EditorController,
  speech: TimelineSpeech,
  style?: unknown
): ProposalResult {
  const settings = captionStyleChange(app.editing.caption_style, style);
  if ('code' in settings) return { code: 'invalid_input' };
  if (!app.timeline?.clips.length || !speech.captions.length) return { code: 'not_ready' };
  const sourceFrames = timelineFrames(app.timeline);
  const sourceDuration = sourceFrames / 30;
  const timeline = { ...app.timeline, transcriptSource: transcriptSource(app.timeline, app.assets) };
  return {
    id: crypto.randomUUID(),
    mode: 'transcript',
    rows: [],
    visual: [],
    changes: [
      { kind: 'transcript', frame: 0, label: `按本轮本地实录更新 ${speech.captions.length} 句工程字幕` },
      ...settings.changes,
    ],
    frames: sourceFrames,
    sourceFrames,
    music: 'unchecked',
    keepFrames: 0,
    expires: Date.now() + 900000,
    plan: {
      timeline,
      editing: { ...app.editing, captions: speech.captions, caption_style: settings.nextStyle },
      subtitles: true,
      sourceDuration,
      timeMap: createTimeMap(app.editing.automation, sourceDuration),
    },
  };
}

export function splitProposal(
  app: EditorController,
  shared: SharedClip[],
  clipId: string,
  frames: number[]
): ProposalResult {
  const original = app.timeline;
  if (!original?.clips.length || app.captionProblem || hasAutomation(app.editing.automation))
    return { code: 'not_ready' };
  const index = shared.findIndex((item) => item.clipId === clipId);
  const source = selectedClips(original, shared)?.[index];
  if (!source) return { code: 'snapshot_stale' };
  if (frames.some((frame) => frame <= source.start || frame >= shared[index].endFrame))
    return { code: 'invalid_input' };
  if (source.fade_in || source.fade_out) return { code: 'not_ready' };
  let timeline = original;
  const sorted = [...frames].sort((a, b) => b - a);
  try {
    for (const frame of sorted) timeline = splitClip(timeline, source.id, frame);
  } catch {
    return { code: 'not_ready' };
  }
  const sourceFrames = timelineFrames(timeline);
  const sourceDuration = sourceFrames / 30;
  const plan = {
    timeline,
    editing: app.editing,
    subtitles: app.subtitles,
    sourceDuration,
    timeMap: createTimeMap(app.editing.automation, sourceDuration),
  };
  return {
    id: crypto.randomUUID(),
    rows: [],
    visual: [],
    plan,
    frames: sourceFrames,
    sourceFrames,
    music: 'unchecked',
    keepFrames: 0,
    changes: sorted
      .reverse()
      .map((frame) => ({ kind: 'split', frame, label: '在第 ' + frame + ' 帧分割片段，保留两侧音画' })),
    expires: Date.now() + 900000,
  };
}

function semanticReason(value: unknown): value is SemanticReason {
  return typeof value === 'string' && SEMANTIC_REASONS.some((reason) => reason === value);
}

function semanticWordsList(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 100) return;
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !/^w[1-9][0-9]{0,4}$/.test(item)) return;
    ids.push(item);
  }
  return ids;
}

function semanticPlan(app: EditorController, result: ReturnType<typeof planSemanticEdits>) {
  const timeline = { ...result.timeline, transcriptSource: transcriptSource(result.timeline, app.assets) };
  const sourceDuration = result.frames / timeline.fps;
  return {
    timeline,
    editing: result.editing,
    subtitles: app.subtitles,
    sourceDuration,
    timeMap: createTimeMap(result.editing.automation, sourceDuration),
  };
}

export function semanticReport(
  app: EditorController,
  initial: ReturnType<typeof planSemanticEdits>,
  captions: Caption[],
  blocked: FrameRange[]
): WholeResult {
  return {
    id: crypto.randomUUID(),
    rows: [],
    visual: [],
    sourceFrames: initial.sourceFrames,
    frames: initial.frames,
    music: 'unchecked',
    keepFrames: 0,
    expires: Date.now() + 900000,
    plan: semanticPlan(app, initial),
    semanticProposals: initial.cuts,
    semanticCuts: initial.cuts,
    semanticWords: initial.words,
    semanticCaptions: captions,
    semanticBlocked: blocked,
  };
}

export function replanSemantic(app: EditorController, report: WholeResult, selected: number[]) {
  if (!app.timeline || !report.semanticProposals || !report.semanticWords || !report.semanticCaptions)
    throw Error('语义剪辑候选已失效。');
  const requests: SemanticCutRequest[] = report.semanticProposals
    .filter((cut) => selected.includes(cut.index))
    .map((cut) => ({ index: cut.index, reason: cut.reason, wordIds: cut.wordIds }));
  if (report.localCleanup && !requests.length)
    return { plan: undefined, cuts: [], frames: report.sourceFrames };
  const result = planSemanticEdits(
    app.timeline,
    { ...app.editing, captions: report.semanticCaptions },
    report.semanticWords,
    requests,
    report.semanticBlocked ?? [],
    report.localCleanup?.ranges
  );
  return { plan: semanticPlan(app, result), cuts: result.cuts, frames: result.frames };
}

function semanticProposal(
  app: EditorController,
  shared: SharedClip[],
  actions: unknown[],
  speech: TimelineSpeech | undefined,
  captions: Caption[] | undefined,
  transcriptId: string | undefined
): ProposalResult {
  if (!Array.isArray(actions) || !actions.length || actions.length > 20) return { code: 'invalid_input' };
  if (!app.timeline?.clips.length || app.captionProblem || !speech || !captions?.length)
    return { code: 'not_ready' };
  if (!selectedClips(app.timeline, shared)) return { code: 'snapshot_stale' };
  if (!transcriptId) return { code: 'not_ready' };
  const requests: SemanticCutRequest[] = [];
  let totalWords = 0;
  for (const [index, action] of actions.entries()) {
    if (!action || typeof action !== 'object' || Array.isArray(action)) return { code: 'invalid_input' };
    const entry = action as Record<string, unknown>;
    const ids = semanticWordsList(entry.wordIds);
    if (
      Object.keys(entry).length !== 4 ||
      entry.type !== 'cut_words' ||
      typeof entry.transcriptId !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(entry.transcriptId) ||
      !semanticReason(entry.reason) ||
      !ids
    )
      return { code: 'invalid_input' };
    if (entry.transcriptId.toLowerCase() !== transcriptId.toLowerCase()) return { code: 'snapshot_stale' };
    totalWords += ids.length;
    if (totalWords > 200) return { code: 'invalid_input' };
    requests.push({ index, reason: entry.reason, wordIds: ids });
  }
  const editing = { ...app.editing, captions };
  try {
    if (wholeSource(app.timeline, editing, app.assets).music.length) return { code: 'not_ready' };
  } catch {
    return { code: 'not_ready' };
  }
  const words = semanticWords(speech, captions);
  const blocked = (speech.unverified ?? []).map((span) => ({ start: span.start, end: span.end }));
  try {
    const initial = planSemanticEdits(app.timeline, editing, words, requests, blocked);
    return semanticReport(app, initial, captions, blocked);
  } catch (reason) {
    if (reason instanceof SemanticEditError) return { code: reason.code };
    return { code: 'not_ready' };
  }
}

export function scriptProposal(
  app: EditorController,
  snapshotId: string,
  shared: SharedClip[],
  actions: unknown[],
  speech?: TimelineSpeech,
  captions?: Caption[],
  transcriptId?: string
): ProposalResult {
  if (actions.length < 1 || actions.length > 20) return { code: 'invalid_input' };
  const usesWords = actions.some(
    (action) => action && typeof action === 'object' && 'type' in action && action.type === 'cut_words'
  );
  if (usesWords) {
    if (
      !actions.every(
        (action) => action && typeof action === 'object' && 'type' in action && action.type === 'cut_words'
      )
    )
      return { code: 'invalid_input' };
    return semanticProposal(app, shared, actions, speech, captions, transcriptId);
  }
  if (!app.timeline?.clips.length || app.captionProblem) return { code: 'not_ready' };
  if (!selectedClips(app.timeline, shared)) return { code: 'snapshot_stale' };
  const selected = Object.fromEntries(app.timeline.clips.map((clip) => [clip.asset, app.assets[clip.asset]]));
  let snapshot;
  try {
    snapshot = captureTimeline({ ...app, assets: selected }, snapshotId, 0, { kind: 'all' }, 2000);
  } catch {
    return { code: 'not_ready' };
  }
  const { context } = snapshot;
  const overlayRanges = new Map<string, { start: number; duration: number }>();
  const changes: unknown[] = [];
  for (const action of actions) {
    if (!action || typeof action !== 'object' || !('type' in action)) return { code: 'invalid_input' };
    if (isVisualChange(action)) {
      const index = shared.findIndex((item) => item.clipId === action.clipId);
      const clip = context.clips[index];
      if (!clip) return { code: 'snapshot_stale' };
      if (action.type === 'keyframe' && action.frame >= clip.durationFrames) return { code: 'invalid_input' };
      if (action.type === 'title' && /[\u0000-\u001f\u007f-\u009f]/u.test(action.text))
        return { code: 'invalid_input' };
      changes.push({ ...action, clipId: clip.id });
      continue;
    }
    if (action.type === 'caption' || action.type === 'cut') {
      changes.push(action);
      continue;
    }
    if (
      (action.type !== 'volume' && action.type !== 'overlay') ||
      Object.keys(action).length !== 3 ||
      !('clipId' in action) ||
      typeof action.clipId !== 'string'
    )
      return { code: 'invalid_input' };
    const index = shared.findIndex((item) => item.clipId === action.clipId);
    const clip = context.clips[index],
      range = shared[index];
    if (!clip || !range) return { code: 'snapshot_stale' };
    if (action.type === 'volume') {
      changes.push({ ...action, clipId: clip.id });
    } else {
      if (
        !('captionId' in action) ||
        typeof action.captionId !== 'string' ||
        context.assets.find((asset) => asset.id === clip.assetId)?.kind === 'audio'
      )
        return { code: 'invalid_input' };
      overlayRanges.set(action.captionId, {
        start: range.sourceStartFrame,
        duration: range.endFrame - range.startFrame,
      });
      changes.push({ type: 'overlay', captionId: action.captionId, assetId: clip.assetId });
    }
  }
  const proposal = parseTimelineProposal({ kind: 'timeline', contextId: snapshotId, changes });
  if (!proposal) return { code: 'invalid_input' };
  if (proposal.changes.some((item) => 'captionId' in item && !snapshot.captions.has(item.captionId)))
    return { code: 'snapshot_stale' };
  let plan;
  try {
    if (proposal.changes.some((item) => item.type === 'cut')) {
      const { music } = wholeSource(app.timeline, app.editing, app.assets);
      if (music.length) return { code: 'not_ready' };
      for (const change of proposal.changes) {
        if (change.type !== 'cut') continue;
        const row = context.captions.find((caption) => caption.id === change.captionId);
        if (!row) return { code: 'snapshot_stale' };
        if (
          app.editing.captions.some(
            (item) =>
              item.id !== snapshot.captions.get(change.captionId) &&
              item.start * 30 < row.endFrame - 1e-9 &&
              item.end * 30 > row.startFrame + 1e-9
          )
        )
          return { code: 'not_ready' };
      }
    }
    plan = planTimeline(app, snapshot, proposal, overlayRanges);
  } catch {
    return { code: 'not_ready' };
  }
  const details = [];
  for (const change of proposal.changes) {
    if (isVisualChange(change)) {
      const clip = context.clips.find((row) => row.id === change.clipId);
      if (!clip) return { code: 'snapshot_stale' };
      const styles = { dissolve: '叠化', wipe: '擦除', black: '过黑' };
      const looks = { neutral: '原色', cinema: '电影', warm: '暖调', cool: '冷调', mono: '黑白' };
      const channels = { x: '水平位置', y: '垂直位置', scale: '缩放', rotation: '旋转', opacity: '透明度' };
      details.push({
        kind: change.type,
        frame: clip.startFrame + (change.type === 'keyframe' ? change.frame : 0),
        label:
          change.type === 'title'
            ? '添加图文「' + change.text + '」'
            : change.type === 'transition'
              ? styles[change.style] + '转场 · ' + change.frames + ' 帧'
              : change.type === 'grade'
                ? looks[change.look] + '调色 · ' + change.intensity + '%'
                : channels[change.channel] + '关键帧 · ' + change.value,
      });
      continue;
    }
    if (change.type === 'volume') {
      const clip = context.clips.find((item) => item.id === change.clipId);
      if (!clip) return { code: 'snapshot_stale' };
      details.push({
        kind: change.type,
        frame: clip.startFrame,
        label: '第 ' + clip.track + ' 轨音量改为 ' + change.volumeDb + ' dB',
      });
      continue;
    }
    const row = context.captions.find((item) => item.id === change.captionId);
    if (!row) return { code: 'snapshot_stale' };
    details.push({
      kind: change.type,
      frame: row.startFrame,
      label:
        change.type === 'cut'
          ? '删除整句和对应音画「' + row.text + '」'
          : change.type === 'caption'
            ? '字幕「' + row.text + '」改为「' + change.text + '」'
            : '为「' + row.text + '」添加静音空镜',
    });
  }
  return {
    id: crypto.randomUUID(),
    changes: details,
    visual: [],
    rows: [],
    sourceFrames: context.durationFrames,
    frames: Math.round(plan.sourceDuration * 30),
    music: 'unchecked',
    keepFrames: 0,
    expires: Date.now() + 900000,
    plan,
  };
}
