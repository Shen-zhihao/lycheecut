// 编辑器和 MCP 在同一快照上准备整片候选，结果仅含帧区间与复核结论。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { transcriptSource } from '@/domain/multitrack';
import { runScopedMedia } from '@/lib/scopedMedia';
import type { TimelineSpeech } from '@/domain/timelineSpeech';
import type { SemanticCut, SemanticWord } from '@/domain/semanticEdit';
import type { FrameRange } from '@/domain/multitrack';
import {
  chooseGaps,
  wholeSource,
  mergeCuts,
  reviewedCuts,
  type ReviewRow,
} from '../../../../../../packages/renderer/runtime/wholeEdit.js';
import { createTimeMap } from '../../../../../../packages/renderer/runtime/automation.js';
import type { Caption } from '../../../../../../packages/renderer/runtime/editing';
export type { ReviewRow };
export { wholeSource };

type PictureIssue = {
  kind: 'scene_change' | 'black_frames' | 'static_picture' | 'cut_jump' | 'short_frame';
  startFrame: number;
  endFrame: number;
};
export type WholeResult = {
  omitted?: ReturnType<typeof chooseGaps>['omitted'];
  skipped?: number;
  aligned?: boolean;
  visualTruncated?: boolean;
  changes?: { kind: string; frame: number; label: string; originalFrame?: number }[];
  shots?: import('@/domain/visualIntelligence').StoryShot[];
  visual: PictureIssue[];
  id: string;
  rows: ReviewRow[];
  plan?: TimelinePlan;
  frames: number;
  sourceFrames: number;
  music: 'absent' | 'continuous' | 'unchecked' | 'gaps';
  keepFrames: number;
  expires: number;
  semanticProposals?: SemanticCut[];
  semanticCuts?: SemanticCut[];
  semanticWords?: SemanticWord[];
  semanticCaptions?: Caption[];
  semanticBlocked?: FrameRange[];
  localCleanup?: {
    speech: TimelineSpeech;
    ranges: ReadonlyMap<number, FrameRange>;
    preserved: (FrameRange & { text: string; reason: 'boundary' | 'adjacent' })[];
    protectedCount: number;
    tangentCount: number;
  };
  mode?: 'caption_style' | 'transcript' | 'quality';
};
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function wholeJob(
  app: EditorController,
  captions: Caption[],
  keepFrames: number,
  indices?: number[],
  speech?: TimelineSpeech
) {
  const source = app.compose();
  if (!('kind' in source) || !app.timeline) throw Error('请先打开多轨工程。');
  if (source.timeline.nested?.length) throw Error('请进入子序列后压缩停顿。');
  if (app.captionProblem && captions === app.editing.captions) throw Error('请先核对字幕与主轨时间。');
  const { timeline } = source;
  keepFrames = Math.max(1, Math.round((keepFrames * timeline.fps) / 30));
  const editing = { ...source.editing, captions };
  const { frames, music } = wholeSource(timeline, editing, app.assets);
  const {
    chosen: list,
    skipped,
    omitted,
  } = chooseGaps(
    captions,
    keepFrames,
    speech,
    Math.min(100, 1000 - timeline.clips.length),
    indices,
    timeline.fps
  );
  if (!list.length && skipped) throw Error('停顿含有识别台词或已达片段上限，请在文稿中核对。');
  if (!list.length) throw Error('没有可压缩的句间停顿，原片已保留。');
  const assets = Object.fromEntries(
    Object.entries(source.assets).map(([slot, file]) => [
      slot,
      {
        ...file,
        duration: app.assets[slot].duration,
        has_audio: app.assets[slot].has_audio,
      },
    ])
  );
  const scope = { mode: 'whole', keepFrames, indices: list.map((item) => item.index) };
  const job = {
    schema_version: 1,
    kind: 'pause-trial' as const,
    trialKey: crypto.randomUUID(),
    workspaceId: app.editorProject.workspaceId,
    timeline,
    assets,
    editing,
    scope,
  };
  return {
    job,
    list,
    frames,
    skipped,
    omitted,
    aligned: captions !== app.editing.captions,
    hasMusic: music.length > 0,
  };
}

export function readWholeResult(
  app: EditorController,
  request: ReturnType<typeof wholeJob>,
  value: unknown
): WholeResult {
  const invalid = Error('整片复核结果不完整，已保留原工程。');
  const { job, list, frames: sourceFrames, hasMusic } = request;
  const { keepFrames } = job.scope;
  if (!app.timeline || !record(value) || value.trialKey !== job.trialKey) throw invalid;
  const { cuts, removed, rows } = reviewedCuts(list, keepFrames, sourceFrames, value);
  const music = hasMusic
    ? cuts.length
      ? value.music === 'gaps'
        ? 'gaps'
        : 'continuous'
      : 'unchecked'
    : 'absent';
  if (value.music !== music) throw invalid;
  if (
    !Array.isArray(value.visual) ||
    value.visual.length > 200 ||
    typeof value.visualTruncated !== 'boolean' ||
    (value.visualTruncated && value.visual.length !== 200)
  )
    throw invalid;
  const visual = value.visual.map((item: unknown): PictureIssue => {
    if (
      !record(item) ||
      (item.kind !== 'scene_change' &&
        item.kind !== 'black_frames' &&
        item.kind !== 'static_picture' &&
        item.kind !== 'cut_jump' &&
        item.kind !== 'short_frame') ||
      typeof item.startFrame !== 'number' ||
      typeof item.endFrame !== 'number' ||
      !Number.isInteger(item.startFrame) ||
      !Number.isInteger(item.endFrame) ||
      item.startFrame < 0 ||
      item.startFrame >= item.endFrame ||
      item.endFrame > sourceFrames - removed
    )
      throw invalid;
    return { kind: item.kind, startFrame: item.startFrame, endFrame: item.endFrame };
  });
  const result: WholeResult = {
    omitted: request.omitted,
    skipped: request.skipped,
    aligned: request.aligned,
    visualTruncated: value.visualTruncated,
    visual,
    id: crypto.randomUUID(),
    rows,
    sourceFrames,
    frames: sourceFrames - removed,
    music,
    keepFrames,
    expires: Date.now() + 900000,
  };
  if (cuts.length) {
    const merged = mergeCuts(app.timeline, job.editing, cuts);
    if (merged.frames !== result.frames) throw invalid;
    const timeline = { ...merged.timeline, transcriptSource: transcriptSource(merged.timeline, app.assets) };
    const sourceDuration = merged.frames / timeline.fps;
    result.plan = {
      timeline,
      editing: merged.editing,
      subtitles: app.subtitles,
      sourceDuration,
      timeMap: createTimeMap(merged.editing.automation, sourceDuration),
    };
  }
  return result;
}

export async function reviewWhole(
  app: EditorController,
  request: ReturnType<typeof wholeJob>,
  signal: AbortSignal,
  progress: (message: string) => void
) {
  return app.withLocalFiles(async () => {
    await app.closePreview(true);
    signal.throwIfAborted();
    const value = await runScopedMedia(request.job, signal, ({ stage, percent }) => {
      const step =
        stage === 'whole-source'
          ? '分析整片原声'
          : stage === 'whole-review-0'
            ? '初剪与审片'
            : stage === 'whole-music'
              ? '检查独立配乐'
              : stage === 'whole-mix'
                ? '核对混音与片尾'
                : '修正切点并复核';
      progress(step + (percent === undefined ? '' : ' · ' + Math.floor(percent) + '%'));
    });
    signal.throwIfAborted();
    return readWholeResult(app, request, value);
  });
}
