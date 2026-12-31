// 只接受本次整片授权中的临时编号，检索仅返回原片时码与标签。任何写入仍需走既有候选流程。
import { timelineFrames, type Timeline, type SubjectMask } from '@/domain/timeline';
import {
  planStory,
  readStoryOptions,
  manualFraming,
  repairSubject,
  applyFraming,
  editablePicture,
  framingRatios,
  subjectEdit,
  type FramingRatio,
  type IndexedScene,
  type SceneHit,
  type SceneRange,
  type StoryAnalysis,
} from '@/domain/visualIntelligence';
import { visualAnalysis, type VisualSource } from '@/pages/smartEdit/lib/visualAnalysis';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { createTimeMap } from '../../../../../../packages/renderer/runtime/automation.js';
import type { SharedClip } from './script';
import type { WholeResult } from './index';

export const visualTasks = [
  'analyze_scenes',
  'search_assets',
  'preview_subject',
  'preview_reframe',
  'preview_story_edit',
];
export type VisualState = {
  index?: { jobId: string; rows: IndexedScene[] };
  matches?: { jobId: string; rows: SceneHit[] };
};
export type VisualTask = (
  signal: AbortSignal
) => Promise<{ index: IndexedScene[] } | { matches: SceneHit[] } | { candidate: WholeResult }>;
const invalid = { code: 'invalid_input' };
const stale = { code: 'snapshot_stale' };
const unavailable = { code: 'not_ready' };
function selection(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 4 ||
    !('x' in value && 'y' in value && 'width' in value && 'height' in value)
  )
    return;
  const { x, y, width, height } = value;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    ![x, y, width, height].every(Number.isFinite) ||
    width < 1 ||
    height < 1 ||
    x < width / 2 ||
    x > 100 - width / 2 ||
    y < height / 2 ||
    y > 100 - height / 2
  )
    return;
  return { x, y, width, height };
}
function text(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' && !!value.trim() && [...value].length <= max && !/[\p{Cc}\p{Cs}]/u.test(value)
  );
}
export function prepareVisualTask(
  name: string,
  args: Record<string, unknown>,
  app: EditorController,
  shared: SharedClip[],
  script: boolean,
  state: VisualState,
  measure: StoryAnalysis['measure'],
  speech: EditorController['speech']
): VisualTask | { code: string } {
  const timeline = app.timeline;
  if (!timeline || timeline.fps !== 30 || timeline.nested?.length) return unavailable;
  const allowed = (...keys: string[]) =>
    Object.keys(args).every((key) => ['operationId', 'snapshotId', ...keys].includes(key));
  const work = (signal: AbortSignal) => ({ allowDownload: false, progress: () => {}, signal });
  if (name === 'search_assets') {
    const { query, indexJobId } = args;
    if (!allowed('query', 'indexJobId') || !text(query, 120) || typeof indexJobId !== 'string')
      return invalid;
    const indexed = state.index;
    if (!indexed || indexed.jobId !== indexJobId) return stale;
    return async (signal) => ({
      matches: await visualAnalysis(app, work(signal), (analysis) =>
        analysis.search(indexed.rows, query.trim())
      ),
    });
  }
  const visible = timeline.clips
    .filter((clip) => !clip.disabled && !timeline.tracks.find((track) => track.id === clip.track)?.hidden)
    .sort((a, b) => a.start - b.start);
  if (
    !shared.length ||
    visible.length !== shared.length ||
    shared.some(
      (entry, i) =>
        entry.startFrame !== visible[i].start ||
        entry.endFrame !== visible[i].start + visible[i].duration ||
        entry.sourceStartFrame !== visible[i].in
    )
  )
    return stale;
  if (name === 'preview_story_edit') {
    if (!script) return { code: 'permission_denied' };
    const { operationId: _operation, snapshotId: _snapshot, indexJobId, ...params } = args;
    let options;
    try {
      options = readStoryOptions(params);
    } catch {
      return invalid;
    }
    if (options.mode === 'finish' ? Object.hasOwn(args, 'indexJobId') : typeof indexJobId !== 'string')
      return invalid;
    const indexed = state.index;
    if (options.mode !== 'finish' && (!indexed || indexed.jobId !== indexJobId)) return stale;
    // 整片授权也不包含隐藏、禁用的引用。会调整全局或挪动时钟的任务只接受完整可见的时间线。
    if (visible.length !== timeline.clips.length) return unavailable;
    const slots = new Map<string, string>();
    for (const [i, entry] of shared.entries()) {
      const clip = visible[i];
      if (timeline.tracks.some((track) => track.kind === 'video' && track.id === clip.track))
        slots.set(entry.assetId, clip.asset);
    }
    const refs = new Map<string, string>();
    const rows: IndexedScene[] = [];
    if (options.mode !== 'finish' && indexed) {
      for (const row of indexed.rows) {
        const slot = slots.get(row.assetId);
        if (!slot) return stale;
        refs.set(slot, row.assetId);
        rows.push({ ...row, assetId: slot });
      }
    }
    return async (signal) => {
      const plan = await visualAnalysis(app, work(signal), (analysis) =>
        planStory(
          { timeline, editing: app.editing, assets: app.assets, subtitles: app.subtitles, speech },
          options,
          rows,
          { ...analysis, measure },
          signal
        )
      );
      const sourceDuration = timelineFrames(plan.timeline) / 30;
      const timeMap = createTimeMap(plan.editing.automation, sourceDuration);
      const shots = plan.shots.map((shot) => {
        const assetId = refs.get(shot.assetId);
        if (!assetId) throw Error('选镜素材已变化。');
        return {
          ...shot,
          assetId,
          timelineFrame: Math.min(
            Math.max(0, Math.round(timeMap.duration * 30) - 1),
            Math.round(timeMap.toOutput(shot.timelineFrame / 30) * 30)
          ),
        };
      });
      const prepared = {
        timeline: plan.timeline,
        editing: plan.editing,
        subtitles: plan.subtitles,
        timeMap,
        sourceDuration,
      };
      app.compose('', prepared);
      return {
        candidate: {
          ...candidate(plan.timeline, plan.changes),
          shots,
          frames: Math.round(timeMap.duration * 30),
          plan: prepared,
        },
      };
    };
  }
  if (name === 'analyze_scenes') {
    if (!allowed('assetIds')) return invalid;
    const sources = new Map<string, VisualSource & { ranges: SceneRange[] }>();
    for (const [index, item] of shared.entries()) {
      const clip = visible[index];
      if (
        !timeline.tracks.some((track) => track.kind === 'video' && track.id === clip.track && !track.hidden)
      )
        continue;
      const asset = app.assets[clip.asset];
      if (!asset || asset.missing || asset.kind === 'audio') continue;
      const entry = sources.get(item.assetId) ?? { assetId: item.assetId, asset, ranges: [] };
      const start = item.sourceStartFrame;
      const end = start + item.endFrame - item.startFrame;
      entry.ranges.push(asset.kind === 'image' ? { start: 0, end: 150 } : { start, end });
      sources.set(item.assetId, entry);
    }
    for (const entry of sources.values()) {
      const combined: SceneRange[] = [];
      for (const row of entry.ranges.sort((a, b) => a.start - b.start)) {
        const last = combined.at(-1);
        if (last && row.start <= last.end) last.end = Math.max(last.end, row.end);
        else combined.push(row);
      }
      entry.ranges = combined;
    }
    const ids = args.assetIds ?? [...sources.keys()];
    if (!Array.isArray(ids) || !ids.length || ids.length > 20 || new Set(ids).size !== ids.length)
      return invalid;
    const selected: VisualSource[] = [];
    for (const id of ids) {
      const row = sources.get(id);
      if (!row) return stale;
      selected.push(row);
    }
    return async (signal) => ({
      index: await visualAnalysis(app, work(signal), (analysis) => analysis.index(selected)),
    });
  }
  if (
    name === 'preview_subject'
      ? !allowed('clipId', 'anchor', 'effect', 'feather', 'detector', 'region', 'text', 'strokes')
      : !allowed('clipId', 'ratio', 'pace', 'detector', 'focusPoints')
  )
    return invalid;
  const { clipId, detector = 'portrait' } = args;
  if (detector !== 'portrait' && detector !== 'object' && detector !== 'saved') return invalid;
  const target = visible[shared.findIndex((item) => item.clipId === clipId)];
  if (clipId !== undefined && !target) return stale;
  function candidate(result: Timeline, changes: NonNullable<WholeResult['changes']>): WholeResult {
    const sourceFrames = timelineFrames(result);
    const sourceDuration = sourceFrames / 30;
    const timeMap = createTimeMap(app.editing.automation, sourceDuration);
    return {
      id: crypto.randomUUID(),
      changes,
      visual: [],
      rows: [],
      sourceFrames,
      frames: Math.round(timeMap.duration * 30),
      music: 'unchecked',
      keepFrames: 0,
      expires: Date.now() + 900000,
      plan: { timeline: result, editing: app.editing, subtitles: app.subtitles, sourceDuration, timeMap },
    };
  }
  if (name === 'preview_subject') {
    const { anchor = 0, effect, feather, region, text: label } = args;
    if (
      !target ||
      !args.detector ||
      typeof anchor !== 'number' ||
      !Number.isSafeInteger(anchor) ||
      anchor < 0 ||
      anchor >= target.duration ||
      anchor >= 360 ||
      !(
        effect === 'cutout' ||
        effect === 'blur' ||
        effect === 'blur_background' ||
        effect === 'track_blur' ||
        effect === 'track_label'
      )
    )
      return invalid;
    const box = selection(region);
    if ((region !== undefined || detector === 'object') && !box) return invalid;
    if (
      feather !== undefined &&
      (typeof feather !== 'number' ||
        !Number.isFinite(feather) ||
        feather < 0 ||
        feather > 100 ||
        effect.startsWith('track_'))
    )
      return invalid;
    if (effect === 'track_label' ? !text(label, 32) : label !== undefined) return invalid;
    if (effect === 'track_label' && !script) return { code: 'permission_denied' };
    if (
      !editablePicture(timeline, target) ||
      target.duration < 2 ||
      target.duration > 360 ||
      app.assets[target.asset]?.kind !== 'video'
    )
      return unavailable;
    if (detector === 'saved' && (args.anchor !== undefined || args.region !== undefined)) return invalid;
    if (args.strokes !== undefined && (detector !== 'saved' || effect.startsWith('track_'))) return invalid;
    let saved: SubjectMask | undefined;
    if (detector === 'saved') {
      if (!target.effects?.subjectMask) return unavailable;
      try {
        saved = repairSubject(target, timeline.fps, args.strokes);
      } catch {
        return invalid;
      }
    }
    const names = {
      cutout: '主体抠图',
      blur: '模糊主体',
      blur_background: '模糊背景',
      track_label: '跟踪标签',
      track_blur: '动态模糊框',
    };
    return async (signal) => {
      const output = saved
        ? {
            mask: saved,
            uncertainFrames: [],
            ...(effect.startsWith('track_')
              ? await visualAnalysis(app, work(signal), (analysis) => analysis.dimensions(target))
              : { width: saved.width, height: saved.height }),
          }
        : await visualAnalysis(app, work(signal), (analysis) =>
            analysis.subject(target, detector === 'object' ? 'object' : 'portrait', anchor, box)
          );
      const next = subjectEdit(timeline, target, output, {
        effect,
        feather,
        text: typeof label === 'string' ? label : undefined,
      });
      const hint = output.uncertainFrames.length
        ? ' · 请复核 ' + output.uncertainFrames.length + ' 帧轮廓变化'
        : '';
      return {
        candidate: candidate(next, [
          {
            kind: 'subject',
            frame: target.start + (output.uncertainFrames[0] ?? anchor),
            label: names[effect] + hint,
          },
        ]),
      };
    };
  }
  const { ratio, pace = 'normal' } = args;
  if (
    name !== 'preview_reframe' ||
    detector === 'saved' ||
    typeof ratio !== 'string' ||
    !Object.hasOwn(framingRatios, ratio) ||
    !(pace === 'steady' || pace === 'normal' || pace === 'fast')
  )
    return invalid;
  if (args.focusPoints !== undefined) {
    if (!target || args.detector !== undefined || args.pace !== undefined) return invalid;
    let track;
    try {
      track = manualFraming(target, timeline.fps, args.focusPoints);
    } catch {
      return invalid;
    }
    return async () => ({
      candidate: candidate(applyFraming(timeline, ratio as FramingRatio, [{ clipId: target.id, track }]), [
        { kind: 'reframe', frame: target.start, label: '手动取景 · ' + ratio },
      ]),
    });
  }
  const clips = (target ? [target] : visible).filter((clip) => editablePicture(timeline, clip));
  if (!clips.length || clips.length > 100) return unavailable;
  return async (signal) => {
    const tracks = await visualAnalysis(app, work(signal), (analysis) =>
      analysis.reframe(clips, detector, pace)
    );
    const next = applyFraming(timeline, ratio as FramingRatio, tracks);
    return {
      candidate: candidate(
        next,
        tracks.map((result, index) => ({
          kind: 'reframe',
          frame: clips[index].start,
          label:
            '重构为 ' +
            ratio +
            ' · ' +
            result.track.points.length +
            ' 个取景点' +
            (result.uncertain ? ' · 部分画面需复查' : ''),
        }))
      ),
    };
  };
}
