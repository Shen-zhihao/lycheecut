// 只为候选补齐本机实录，按原选区、时间线修订和任务类型验证建议。
import { speechWindow, subtitleReview, transcriptSource } from '@/domain/multitrack';
import type {
  TimelineSkillId,
  TimelineSkillProposal,
  TimelineChange,
  TimelineSkillRequest,
} from '@/domain/timelineEditing';
import { protectedText, resolveOmissions } from '@/domain/speechSelection';
import { wholeSource } from '../../../../../../packages/renderer/runtime/wholeEdit.js';
import { createTimeMap } from '../../../../../../packages/renderer/runtime/automation.js';
import type { TimelineSpeech } from '@/domain/timelineSpeech';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  captureTimeline,
  planTimeline,
  type EditScope,
  type EditSnapshot,
} from '@/pages/smartEdit/lib/editProposal';

export type SkillSnapshot = EditSnapshot & {
  temporary?: TimelineSpeech['captions'];
  speech?: TimelineSpeech;
};
type Source = Pick<EditorController, 'editing' | 'timeline' | 'assets' | 'subtitles' | 'editorRevision'>;

export function withTemporaryCaptions(app: Source, temporary?: TimelineSpeech['captions']) {
  if (!temporary || !app.timeline) return app;
  return {
    ...app,
    timeline: app.editing.captions.length
      ? app.timeline
      : { ...app.timeline, transcriptSource: transcriptSource(app.timeline, app.assets) },
    editing: { ...app.editing, captions: temporary },
  };
}

function skillOptions(skill: TimelineSkillId, removeFillers: boolean): TimelineSkillRequest {
  if (skill === 'drama-trailer-montage') return { id: skill, version: 1, options: {} };
  if (skill === 'broll') return { id: 'broll', version: 1, options: { maxCount: 3 } };
  if (skill === 'cleanup' || skill === 'polish')
    return { id: skill, version: 1, options: { removeFillers } };
  return { id: 'proofread', version: 1, options: {} };
}

function clipWindow(app: Source, scope: EditScope) {
  if (!app.timeline || scope.kind !== 'clip') return;
  const track = app.timeline.tracks.find((track) => track.kind === 'video');
  const clips = app.timeline.clips
    .filter((item) => item.track === track?.id)
    .sort((left, right) => left.start - right.start);
  const index = clips.findIndex((clip) => clip.id === scope.id);
  if (index < 0 || app.assets[clips[index].asset]?.kind !== 'video')
    throw Error('请选择主轨中的有声视频片段。');
  return speechWindow(clips[index], index, clips);
}

function containsCaption(window: ReturnType<typeof clipWindow>, caption: TimelineSpeech['captions'][number]) {
  return !window || (caption.start * 30 >= window.start - 1e-7 && caption.end * 30 <= window.end + 1e-7);
}

export function needsSkillSpeech(app: Source, scope: EditScope) {
  if (scope.kind === 'captions') return false;
  const window = clipWindow(app, scope);
  return !app.editing.captions.some((item) => containsCaption(window, item));
}

export function checkCleanupSource(app: Source) {
  if (!app.timeline?.clips.length) throw Error('请先添加有声主视频。');
  if (subtitleReview(app.timeline, app.assets, app.editing.captions))
    throw Error('删重复会剪掉对应音画，请先核对字幕时间。');
  if (wholeSource(app.timeline, app.editing, app.assets).music.length)
    throw Error('删重复暂不支持独立配乐，请保留原工程并在纯主轨副本中试剪。');
}

export function checkPolishSource(app: Source) {
  if (!app.timeline?.clips.length) throw Error('请先添加有声主视频。');
  if (subtitleReview(app.timeline, app.assets, app.editing.captions))
    throw Error('一键口播精剪会剪掉对应音画，请先核对字幕时间。');
  if (wholeSource(app.timeline, app.editing, app.assets).music.length)
    throw Error('一键口播精剪暂不支持独立配乐，请使用压缩停顿或保留纯主轨版本。');
}

export function captureSkillInput(
  app: Source,
  id: string,
  frame: number,
  scope: EditScope,
  skill: TimelineSkillId,
  speech?: TimelineSpeech,
  removeFillers = true
): SkillSnapshot {
  const window = clipWindow(app, scope);
  const original = app.editing.captions;
  if (skill === 'drama-trailer-montage') {
    if (scope.kind !== 'all') throw Error('短剧混剪需要选择整条时间线，请保留当前选区或切换到整片。');
    if (!app.timeline || wholeSource(app.timeline, app.editing, app.assets).music.length)
      throw Error('请使用只含连续原声视频的工程副本。');
  }
  if (skill === 'cleanup') {
    checkCleanupSource(app);
    if (!speech?.words.length) throw Error('请先在审片中识别原声，获取词级时码。');
  }
  if (skill === 'polish') {
    checkPolishSource(app);
    if (!speech?.words.length) throw Error('请先在本机识别原声，获取词级时码。');
  }
  const additions =
    (skill === 'cleanup' || skill === 'polish') &&
    (scope.kind === 'captions' || !needsSkillSpeech(app, scope))
      ? undefined
      : speech?.captions.filter(
          (item) =>
            containsCaption(window, item) &&
            !original.some((row) => row.start < item.end && item.start < row.end)
        );
  const temporary = additions?.length
    ? [...original, ...additions.map((item) => ({ ...item, id: 'skill_' + crypto.randomUUID() }))].sort(
        (left, right) => left.start - right.start
      )
    : undefined;
  if (temporary && temporary.length > 2000) throw Error('新增后超过工程字幕上限，请缩小范围。');
  const source = withTemporaryCaptions(app, temporary);
  const snapshot = captureTimeline(source, id, frame, scope, 100, window, skillOptions(skill, removeFillers));
  if (skill === 'drama-trailer-montage' && speech?.unverified.length) {
    snapshot.context.captions = snapshot.context.captions.filter(row =>
      !speech.unverified.some(span => span.start < row.endFrame && span.end > row.startFrame));
  }
  if (!snapshot.context.captions.length) throw Error('当前选区没有可分析的完整台词，请检查文稿。');
  if (skill !== 'broll')
    snapshot.context.assets = snapshot.context.assets.map((asset) => ({
      ...asset,
      name: '素材 ' + asset.id,
    }));
  return {
    ...snapshot,
    temporary,
    speech: skill === 'cleanup' || skill === 'polish' || skill === 'drama-trailer-montage' ? speech : undefined,
  };
}

// 比对符号、单位及否定所处的位置。大幅改写和正文消失仅提示，不能直接应用。
function substantialRewrite(before: string, after: string, reason: 'typo' | 'punctuation') {
  const original = Array.from(before.normalize('NFKC').replace(/[\p{P}\s]/gu, ''));
  const corrected = Array.from(after.normalize('NFKC').replace(/[\p{P}\s]/gu, ''));
  if (!corrected.length || protectedText(before) !== protectedText(after)) return true;
  const limit = reason === 'punctuation' ? 0 : Math.min(3, Math.max(1, Math.floor(original.length / 5)));
  if (Math.abs(original.length - corrected.length) > limit) return true;
  let first = 0;
  while (first < original.length && original[first] === corrected[first]) first++;
  let tail = 0;
  while (
    tail < Math.min(original.length, corrected.length) - first &&
    original[original.length - 1 - tail] === corrected[corrected.length - 1 - tail]
  )
    tail++;
  return Math.max(original.length, corrected.length) - first - tail > limit;
}

export function planSkillProposal(
  app: Source,
  snapshot: SkillSnapshot,
  proposal: TimelineSkillProposal,
  excluded: number[]
) {
  const { context } = snapshot;
  if (
    snapshot.revision !== app.editorRevision ||
    context.id !== proposal.contextId ||
    context.skill?.id !== proposal.skillId ||
    context.skill.version !== proposal.version
  ) {
    throw Error('工程或选区已变化，请重新分析。');
  }
  const warnings: number[] = [];
  if (proposal.skillId === 'drama-trailer-montage') {
    const source = withTemporaryCaptions(app, snapshot.temporary);
    if (!source.timeline || snapshot.scope.kind !== 'all') throw Error('请重新选择整条时间线。');
    const { music } = wholeSource(source.timeline, source.editing, app.assets);
    const voice = [...source.timeline.clips].sort((left, right) => left.start - right.start);
    if (music.length) throw Error('请在纯主轨工程副本上试剪。');
    const clips: typeof source.timeline.clips = [];
    const captions: typeof source.editing.captions = [];
    let frames = 0;
    let planned = 0;
    for (const [index, item] of proposal.decisions.entries()) {
      if (item.type === 'no_change') continue;
      if (item.type !== 'select') throw Error('选段建议类型无效。');
      const row = context.captions.find(entry => entry.id === item.captionId);
      const caption = source.editing.captions.find(entry => entry.id === snapshot.captions.get(item.captionId));
      if (!row || !caption || caption.text !== row.text || row.endFrame <= row.startFrame) throw Error('台词范围已变化。');
      if (snapshot.speech?.unverified.some(span => span.start < row.endFrame && span.end > row.startFrame))
        throw Error('入选台词的原声时间待核对，请先核对或移除此选段。');
      const duration = row.endFrame - row.startFrame;
      planned += duration;
      if (planned > 5400) throw Error('预告片建议超过三分钟，请重新选段。');
      if (excluded.includes(index)) continue;
      let covered = 0;
      for (const clip of voice) {
        const start = Math.max(clip.start, row.startFrame);
        const end = Math.min(clip.start + clip.duration, row.endFrame);
        if (end <= start) continue;
        clips.push({ ...clip, id: crypto.randomUUID(), in: clip.in + start - clip.start,
          start: frames + covered, duration: end - start });
        covered += end - start;
      }
      if (covered !== duration || clips.length > 100) throw Error('片段范围无法完整映射，请重新分析。');
      captions.push({ ...caption, start: frames / 30, end: (frames + duration) / 30 });
      frames += duration;
    }
    if (!frames) return { plan: undefined, count: 0, warnings };
    const timeline = { ...source.timeline, clips, originals: undefined };
    timeline.transcriptSource = transcriptSource(timeline, app.assets);
    const editing = { ...source.editing, captions };
    return { plan: { timeline, editing, subtitles: app.subtitles, sourceDuration: frames / 30,
      timeMap: createTimeMap(editing.automation, frames / 30) }, count: captions.length, warnings };
  }
  const changes: TimelineChange[] = [];
  if (proposal.skillId === 'cleanup') {
    const { speech } = snapshot;
    const source = withTemporaryCaptions(app, snapshot.temporary);
    if (!source.timeline || !speech || context.skill.id !== 'cleanup')
      throw Error('请先核对时间线和本机实录。');
    checkCleanupSource(source);
    const { timeline, editing } = source;
    const resolved = resolveOmissions({
      timeline,
      editing,
      speech,
      contextCaptions: context.captions,
      captionIds: snapshot.captions,
      decisions: proposal.decisions,
      excluded,
      removeFillers: context.skill.options.removeFillers,
      scopeAll: snapshot.scope.kind === 'all',
      expectedDurationFrames: context.durationFrames,
    });
    if (!resolved) return { plan: undefined, count: 0, warnings };
    const plan = {
      timeline: {
        ...resolved.timeline,
        transcriptSource: transcriptSource(resolved.timeline, app.assets),
      },
      editing: resolved.editing,
      subtitles: app.subtitles,
      sourceDuration: resolved.frames / 30,
      timeMap: createTimeMap(resolved.editing.automation, resolved.frames / 30),
    };
    return {
      plan,
      count: resolved.cuts.length,
      warnings,
      cuts: resolved.cuts.map((cut) => ({ ...cut, frames: resolved.frames })),
    };
  }
  if (proposal.skillId === 'broll') {
    const maxCount = context.skill?.id === 'broll' ? context.skill.options.maxCount : 0;
    const usedSlots = new Set(app.timeline?.clips.map((clip) => clip.asset));
    for (const [index, item] of proposal.decisions.entries()) {
      if (item.type === 'no_change') continue;
      const original = context.captions.find((row) => row.id === item.captionId);
      if (item.type !== 'overlay') throw Error('空镜建议类型无效。');
      const slot = snapshot.slots.get(item.assetId);
      const asset = slot ? app.assets[slot] : undefined;
      if (!original || (snapshot.scope.kind !== 'all' && !original.selected))
        throw Error('空镜建议超出本轮选区。');
      if (
        !slot ||
        !asset ||
        asset.missing ||
        (asset.kind !== 'image' && asset.kind !== 'video') ||
        usedSlots.has(slot)
      ) {
        throw Error('空镜只能引用本工程未上轨的图片或视频素材。');
      }
      if (index >= maxCount) throw Error('空镜候选数量超出本轮上限。');
      usedSlots.add(slot);
      if (!excluded.includes(index))
        changes.push({ type: 'overlay', captionId: item.captionId, assetId: item.assetId });
    }
    const plan = changes.length
      ? planTimeline(withTemporaryCaptions(app, snapshot.temporary), snapshot, {
          kind: 'timeline',
          contextId: context.id,
          changes,
        })
      : undefined;
    return { plan, count: changes.length, warnings };
  }
  for (const [index, item] of proposal.decisions.entries()) {
    if (item.type === 'no_change') continue;
    const original = context.captions.find((row) => row.id === item.captionId);
    if (!original || (snapshot.scope.kind !== 'all' && !original.selected))
      throw Error('校对建议超出本轮选区。');
    if (item.type !== 'caption') throw Error('校对建议类型无效。');
    if (original.text === item.text) throw Error('未收到有效的校对修改。');
    if (substantialRewrite(original.text, item.text, item.reason)) {
      warnings.push(index);
      continue;
    }
    if (!excluded.includes(index))
      changes.push({ type: 'caption', captionId: item.captionId, text: item.text });
  }
  const plan = changes.length
    ? planTimeline(withTemporaryCaptions(app, snapshot.temporary), snapshot, {
        kind: 'timeline',
        contextId: context.id,
        changes,
      })
    : undefined;
  if (plan && app.timeline && subtitleReview(app.timeline, app.assets, app.editing.captions))
    plan.subtitles = app.subtitles;
  return { plan, count: changes.length, warnings };
}
