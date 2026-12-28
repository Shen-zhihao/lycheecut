// 在本机把选区映射成临时编号，并将本轮建议转换为可试听、可撤销的多轨编辑副本。
import type { TimelineContext, TimelineProposal, TimelineSkillRequest } from '@/domain/timelineEditing';
import type { TimelineClip } from '@/domain/timeline';
import { clipFitsSource, cutSentences, transcriptSource, type MultitrackTimeline } from '@/domain/multitrack';
import { checkOverlayTiming } from './captionTiming.ts';
import { mediaKey } from '@/lib/editorMedia';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { validClipOverlaps } from '../../../../../../packages/renderer/runtime/timelineBounds.js';
import { createTimeMap } from '../../../../../../packages/renderer/runtime/automation.js';

export type EditScope = { kind: 'all' } | { kind: 'clip'; id: string } | { kind: 'captions'; ids: string[] };
type Source = Pick<EditorController, 'timeline' | 'assets' | 'editing' | 'editorRevision' | 'subtitles'>;

// 现有模型只认识轨道起止帧与基础音量，不允许根据这个简化视图重建高级片段。
export function automaticCutProblem(timeline: MultitrackTimeline, clip: TimelineClip) {
  const effects = clip.effects;
  if (
    (clip.sourceDuration ?? clip.duration) !== clip.duration ||
    effects?.reverse ||
    effects?.freeze !== undefined ||
    (effects?.ramp && effects.ramp !== 'normal')
  )
    return '自动剪切无法保留变速、倒放或定格，请先恢复原速。';
  if (Object.values(effects?.keyframes ?? {}).some((channel) => channel?.length))
    return '自动剪切无法保留片段关键帧，请改用手动剪辑。';
  if (
    clip.groupId ||
    clip.compoundId ||
    clip.splitLinked ||
    timeline.clips.some((item) => item.splitLinked && item.detachedFrom === clip.id)
  )
    return '自动剪切会拆开编组、复合片段或联动音画，请先解除关联。';
  return '';
}

function requireSimpleClips(timeline: MultitrackTimeline) {
  for (const clip of timeline.clips) {
    const problem = automaticCutProblem(timeline, clip);
    if (problem) throw Error(problem);
  }
}

export function captureTimeline(
  app: Source,
  id: string,
  frame: number,
  scope: EditScope,
  captionLimit: 100 | 2000 = 100,
  speechRange?: { start: number; end: number },
  skill?: TimelineSkillRequest
) {
  const { timeline, editing, assets } = app;
  if (!timeline?.clips.length) throw Error('请先把素材加入时间线。');
  if (scope.kind !== 'all' && scope.kind !== 'captions' && scope.kind !== 'clip')
    throw Error('选区类型无效，请重新选择。');
  if (skill && skill.id !== 'proofread' && skill.id !== 'broll') {
    requireSimpleClips(timeline);
    if (timeline.adjustments?.length) throw Error('整片自动剪辑无法保留调整层，请改用文稿剪切。');
  }
  const selectedClip =
    scope.kind === 'clip' ? timeline.clips.find((clip) => clip.id === scope.id) : undefined;
  if (scope.kind === 'clip' && !selectedClip) throw Error('所选片段已变化，请重新选择。');
  const primary = timeline.tracks.find((track) => track.kind === 'video')?.id;
  const includeCaptions =
    !selectedClip || (selectedClip.track === primary && assets[selectedClip.asset]?.kind === 'video');
  const currentSource = transcriptSource(timeline, assets);
  const stale = includeCaptions && editing.captions.length > 0 && timeline.transcriptSource !== currentSource;
  if (stale && skill?.id !== 'proofread' && skill?.id !== 'broll') {
    throw Error('时间线已变化。仅修改文字可选择「字幕校对」，其他剪辑请先核对时间。');
  }
  const durationFrames = Math.max(...timeline.clips.map((clip) => clip.start + clip.duration));
  const matches = skill?.id === 'broll' ? checkOverlayTiming(timeline, currentSource) : undefined;
  let skippedCaptions = 0;
  const context: TimelineContext = {
    ...(skill && { skill }),
    kind: 'timeline',
    id,
    fps: 30,
    durationFrames,
    playheadFrame: Math.max(0, Math.min(durationFrames - 1, Math.round(frame))),
    clips: [],
    captions: [],
    assets: [],
  };
  const slots = new Map<string, string>();
  const assetIds = new Map<string, string>();
  for (const [slot, asset] of Object.entries(assets)) {
    if (!asset.path || asset.missing || assetIds.has(mediaKey(asset))) continue;
    const length = asset.kind === 'image' ? durationFrames : Math.floor((asset.duration ?? 0) * 30 + 0.01);
    if (length < 1 || !Number.isFinite(length)) continue;
    const assetId = `a${context.assets.length + 1}`;
    const filename = asset.name
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, '')
      .trim();
    const name =
      filename && !/^(data|blob):|:\/\//i.test(asset.name) && !/^\.{1,2}$/.test(filename)
        ? Array.from(filename).slice(0, 80).join('').trim()
        : `素材 ${assetId}`;
    context.assets.push({ id: assetId, name, durationFrames: length, kind: asset.kind });
    slots.set(assetId, slot);
    assetIds.set(mediaKey(asset), assetId);
  }
  if (context.assets.length > 100 || timeline.clips.length > 100 || durationFrames > 108000)
    throw Error('当前工程超出 AI 剪辑范围，请先精简素材或片段。');
  const clips = new Map<string, string>();
  const ordered = [...timeline.clips].sort((a, b) => a.start - b.start);
  for (const [index, clip] of ordered.entries()) {
    const source = assets[clip.asset];
    const assetId = source && assetIds.get(mediaKey(source));
    if (!assetId || source.missing) throw Error('时间线存在未关联素材，请先重新关联。');
    if (!clipFitsSource(clip, source)) throw Error('片段入点或使用范围超出素材时长，请先核对。');
    const clipId = `c${index + 1}`;
    context.clips.push({
      id: clipId,
      assetId,
      track: timeline.tracks.findIndex((track) => track.id === clip.track) + 1,
      startFrame: clip.start,
      durationFrames: clip.duration,
      volumeDb: Math.round(clip.volume_db),
      selected: clip.id === selectedClip?.id,
    });
    clips.set(clipId, clip.id);
  }
  const captions = new Map<string, string>();
  for (const [index, caption] of editing.captions.entries()) {
    if (!includeCaptions) break;
    const startFrame = Math.round(caption.start * 30);
    const endFrame = Math.round(caption.end * 30);
    if (scope.kind === 'captions' && !scope.ids.includes(caption.id)) continue;
    if (
      speechRange &&
      (caption.start * 30 < speechRange.start - 1e-7 || caption.end * 30 > speechRange.end + 1e-7)
    )
      continue;
    if (
      selectedClip &&
      (caption.start * 30 < selectedClip.start - 1e-7 ||
        caption.end * 30 > selectedClip.start + selectedClip.duration + 1e-7)
    )
      continue;
    const outside =
      !Number.isFinite(startFrame) ||
      !Number.isFinite(endFrame) ||
      caption.start < 0 ||
      caption.end > durationFrames / timeline.fps + 0.000001 ||
      startFrame >= endFrame;
    if (matches && (outside || !matches(startFrame, endFrame))) {
      skippedCaptions++;
      continue;
    }
    if (outside) {
      throw Error(`第 ${index + 1} 句字幕时间超出可用范围，请先核对时间。`);
    }
    if (Array.from(caption.text).length > 500)
      throw Error(`第 ${index + 1} 句的时间或字数不符合要求，请先校正。`);
    const captionId = `s${index + 1}`;
    context.captions.push({
      id: captionId,
      startFrame,
      endFrame,
      text: caption.text,
      selected: scope.kind !== 'all',
    });
    captions.set(captionId, caption.id);
  }
  if (skippedCaptions && !captions.size)
    throw Error('所选台词的画面已变化或时间越界，请先核对时间再加空镜。');
  if (
    scope.kind === 'captions' &&
    (!captions.size ||
      captions.size + skippedCaptions !== scope.ids.length ||
      new Set(scope.ids).size !== scope.ids.length)
  )
    throw Error('选中的台词已变化，请重新选择。');
  if (captions.size > captionLimit) throw Error('一次最多处理 100 句，请在文稿中勾选部分台词。');
  return { context, revision: app.editorRevision, slots, clips, captions, scope, skippedCaptions };
}

export type EditSnapshot = ReturnType<typeof captureTimeline> & { isolatedClip?: true };

// 只允许替换完整落在源帧选区内的字幕，禁止四舍五入后把跨界字幕当成段内字幕。
export function partitionClipCaptions(
  captions: Source['editing']['captions'],
  range: { start: number; end: number }
) {
  const within: Source['editing']['captions'] = [];
  const outside: Source['editing']['captions'] = [];
  for (const caption of captions) {
    const startFrame = caption.start * 30;
    const endFrame = caption.end * 30;
    if (endFrame <= range.start + 1e-7 || startFrame >= range.end - 1e-7) outside.push(caption);
    else if (startFrame >= range.start - 1e-7 && endFrame <= range.end + 1e-7) within.push(caption);
    else return '有字幕跨过选段边界，请先校正时码。';
  }
  return { within, outside };
}

// 右键只允许在原片段内收拢。原有工程删句仍由 cutSentences 联动全轨。
function cutInClip(timeline: MultitrackTimeline, editing: Source['editing'], clipId: string, cuts: string[]) {
  const clip = timeline.clips.find((item) => item.id === clipId);
  if (!clip) throw Error('所选片段已变化，请重新选择。');
  const problem = automaticCutProblem(timeline, clip);
  if (problem) throw Error(problem);
  if (clip.audioDetached) throw Error('原声已分离，请先重新链接音画再精剪。');
  const end = clip.start + clip.duration;
  if (
    timeline.clips.some(
      (other) =>
        other !== clip &&
        other.track === clip.track &&
        other.start < end &&
        clip.start < other.start + other.duration
    )
  )
    throw Error('选段与相邻画面叠化，请先调整转场再剪掉台词。');
  const partition = partitionClipCaptions(editing.captions, { start: clip.start, end });
  if (typeof partition === 'string') throw Error(partition);
  const part = cutSentences(
    { ...timeline, clips: [clip] },
    { ...editing, captions: partition.within, automation: { version: 1, points: [] } },
    cuts
  );
  const hasOtherClips = timeline.clips.some(
    (other) => other !== clip && other.start + other.duration > clip.start
  );
  if (
    hasOtherClips &&
    timeline.adjustments?.some((layer) => layer.start < end && clip.start < layer.start + layer.duration)
  )
    throw Error('选段剪切会影响其他片段上的调整层，请改用文稿剪切。');
  const clips = timeline.clips.flatMap((item) => (item === clip ? part.timeline.clips : [item]));
  if (clips.length > 100) throw Error('剪辑后会超过 100 个片段，请减少选区。');
  const captions = [...partition.outside, ...part.editing.captions].sort(
    (left, right) => left.start - right.start
  );
  const result = { ...timeline, clips };
  if (!hasOtherClips && part.timeline.adjustments) result.adjustments = part.timeline.adjustments;
  return { timeline: result, editing: { ...editing, captions } };
}

export function planTimeline(
  app: Source,
  snapshot: EditSnapshot,
  proposal: TimelineProposal,
  overlayRanges?: ReadonlyMap<string, { start: number; duration: number }>
) {
  if (
    !app.timeline ||
    snapshot.revision !== app.editorRevision ||
    snapshot.context.id !== proposal.contextId
  ) {
    throw Error('工程或选区已变化，请重新生成方案。');
  }
  const { context, scope } = snapshot;
  if (snapshot.isolatedClip) {
    const clip = scope.kind === 'clip' && app.timeline.clips.find((item) => item.id === scope.id);
    if (!clip || clip.disabled) throw Error('所选片段已变化或已禁用，请重新选择。');
    const track = app.timeline.tracks.find((item) => item.id === clip.track);
    if (!track || track.locked) throw Error('请先解锁所选片段的轨道。');
  }
  // 已放宽时码检查的快照只能规划对应技能的动作。
  if (
    context.skill &&
    proposal.changes.some((change) =>
      context.skill?.id === 'proofread'
        ? change.type !== 'caption'
        : context.skill?.id !== 'broll' || change.type !== 'overlay'
    )
  )
    throw Error('本轮建议包含其他剪辑操作，请重新分析。');
  const cuts: string[] = [];
  const replacements = new Map<string, string>();
  const volumes = new Map<string, number>();
  const overlays = new Map<string, { assetId: string; range?: { start: number; duration: number } }>();
  for (const change of proposal.changes) {
    if (change.type === 'volume') {
      const id = snapshot.clips.get(change.clipId);
      if (!id || (scope.kind !== 'all' && (scope.kind !== 'clip' || scope.id !== id)))
        throw Error('音量调整超出本轮选区。');
      const clip = app.timeline.clips.find((item) => item.id === id);
      if (!clip || clip.disabled) throw Error('所选声音片段已变化，请重新选择。');
      if (clip.audioDetached) throw Error('原声已分离，请选择对应的独立音频片段调整音量。');
      if (!clip.effects?.disabled && clip.effects?.keyframes?.volume?.length)
        throw Error('片段音量由关键帧控制，请先在属性中调整音量关键帧。');
      if (app.timeline.tracks.some((track) => track.id === clip.track && track.locked))
        throw Error('请先解锁要调整音量的轨道。');
      volumes.set(id, change.volumeDb);
    } else {
      const id = snapshot.captions.get(change.captionId);
      if (!id) throw Error('方案引用了选区外的台词。');
      if (change.type === 'cut') cuts.push(id);
      else if (change.type === 'caption') replacements.set(id, change.text);
      else overlays.set(id, { assetId: change.assetId, range: overlayRanges?.get(change.captionId) });
    }
  }
  const timeline: MultitrackTimeline = {
    ...app.timeline,
    clips: app.timeline.clips.map((clip) => ({ ...clip, volume_db: volumes.get(clip.id) ?? clip.volume_db })),
  };
  const editing = {
    ...app.editing,
    captions: app.editing.captions.map((caption) => ({
      ...caption,
      text: replacements.get(caption.id) ?? caption.text,
    })),
  };
  if (cuts.length && !snapshot.isolatedClip) requireSimpleClips(timeline);
  const next = !cuts.length
    ? { timeline, editing }
    : snapshot.isolatedClip && scope.kind === 'clip'
      ? cutInClip(timeline, editing, scope.id, cuts)
      : cutSentences(timeline, editing, cuts);
  if (overlays.size) {
    if (next.timeline.clips.length + overlays.size > 100) throw Error('插入空镜会超出片段上限，请减少勾选。');
    const tracks = [...next.timeline.tracks];
    next.timeline.tracks = tracks;
    const clips = next.timeline.clips;
    for (const caption of next.editing.captions) {
      const overlay = overlays.get(caption.id);
      if (!overlay) continue;
      const { assetId, range } = overlay;
      if (overlayRanges && !range) throw Error('空镜超出本次共享片段。');
      const slot = snapshot.slots.get(assetId);
      const asset = context.assets.find((item) => item.id === assetId);
      if (!slot || !asset || asset.kind === 'audio') throw Error('空镜需要本工程中的图片或视频。');
      if (
        range &&
        (!Number.isSafeInteger(range.start) ||
          !Number.isSafeInteger(range.duration) ||
          range.start < 0 ||
          range.duration < 1 ||
          range.start + range.duration > asset.durationFrames)
      )
        throw Error('空镜超出本次共享的素材范围。');
      // 分离原声和画面可共用素材编号。只有已共享的画面区间能作为空镜来源。
      if (
        range &&
        !context.clips.some((reference) => {
          const track = timeline.tracks[reference.track - 1];
          if (reference.assetId !== assetId || track?.kind !== 'video' || track.hidden) return false;
          const original = timeline.clips.find((item) => item.id === snapshot.clips.get(reference.id));
          return (
            original &&
            !original.disabled &&
            original.in <= range.start &&
            range.start + range.duration <= original.in + (original.sourceDuration ?? original.duration)
          );
        })
      )
        throw Error('空镜需要本次共享范围内的画面片段。');
      const start = Math.round(caption.start * 30);
      const sourceIn = range?.start ?? 0;
      const duration = Math.min(
        Math.round(caption.end * 30) - start,
        asset.durationFrames - sourceIn,
        range?.duration ?? asset.durationFrames
      );
      if (duration < 1) throw Error('空镜时段过短，请核对字幕时间。');
      // 只复用由助手创建、仍为可见静音状态的空镜轨。同名手动轨保留原样。
      let track = tracks.find(
        (item) =>
          !item.locked &&
          item.id.startsWith('overlay_') &&
          item.name === '空镜' &&
          item.kind === 'video' &&
          item.muted &&
          !item.hidden &&
          !clips.some(
            (clip) =>
              clip.track === item.id && clip.start < start + duration && start < clip.start + clip.duration
          )
      );
      if (!track) {
        if (tracks.length >= 8) throw Error('空镜时段没有空闲轨道，请减少勾选或调整时间。');
        track = {
          id: 'overlay_' + crypto.randomUUID(),
          kind: 'video',
          name: '空镜',
          muted: true,
          hidden: false,
        };
        tracks.push(track);
      }
      clips.push({
        id: crypto.randomUUID(),
        track: track.id,
        asset: slot,
        start,
        duration,
        in: sourceIn,
        volume_db: 0,
        fade_in: 0,
        fade_out: 0,
      });
    }
  }
  if (!validClipOverlaps(next.timeline.clips)) throw Error('方案会破坏同轨叠化，请先调整转场。');
  const result = cuts.length
    ? { ...next.timeline, transcriptSource: transcriptSource(next.timeline, app.assets) }
    : next.timeline;
  const sourceDuration = Math.max(...result.clips.map((clip) => clip.start + clip.duration)) / 30;
  const timeMap = createTimeMap(next.editing.automation, sourceDuration);
  return {
    timeline: result,
    editing: next.editing,
    subtitles:
      app.subtitles ||
      (replacements.size > 0 &&
        (!snapshot.isolatedClip || snapshot.captions.size === app.editing.captions.length)),
    sourceDuration,
    timeMap,
  };
}

export type TimelinePlan = ReturnType<typeof planTimeline>;
