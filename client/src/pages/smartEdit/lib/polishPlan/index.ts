// 一键口播精剪：先在原片上规划语义删减，再在语义版上复核停顿，最终一次应用。
import type { EditorController } from "@/pages/smartEdit/lib/editorController";
import type { TimelinePlan } from "@/pages/smartEdit/lib/editProposal";
import type { SkillSnapshot } from "@/pages/smartEdit/lib/skillProposal";
import {
  checkPolishSource,
  withTemporaryCaptions,
} from "@/pages/smartEdit/lib/skillProposal";
import type { TimelineSkillProposal } from "@/domain/timelineEditing";
import type { TimelineSpeech } from "@/domain/timelineSpeech";
import type { MultitrackTimeline } from "@/domain/multitrack";
import {
  mapFrameAcrossRanges,
  mapFrameBackAcrossRanges,
  resolveOmissions,
  subtractFrameRanges,
} from "@/domain/speechSelection";
import { subtitleReview, transcriptSource } from "@/domain/multitrack";
import type { Editing } from "../../../../../../packages/renderer/runtime/editing.js";
import { createTimeMap } from "../../../../../../packages/renderer/runtime/automation.js";
import {
  chooseGaps,
  chooseGapsInScope,
  pauseList,
} from "../../../../../../packages/renderer/runtime/wholeEdit.js";
import type { WholeResult, ReviewRow } from "@/pages/smartEdit/lib/wholeEdit";
import type { SemanticReviewJob } from "@/lib/scopedMedia";

export type PolishSemanticCut = {
  index: number;
  start: number;
  end: number;
  outputFrame: number;
};

export type PolishSemantic = {
  sourceTimeline: MultitrackTimeline;
  sourceEditing: Editing;
  plan: TimelinePlan;
  timeline: MultitrackTimeline;
  editing: Editing;
  speech: TimelineSpeech;
  cuts: PolishSemanticCut[];
  warnings: number[];
  sourceFrames: number;
  frames: number;
  temporary: boolean;
};

export type PolishPauseRow = ReviewRow & {
  sourceStart: number;
  sourceEnd: number;
  sourceFrames: number;
  frames: number;
};

export type PolishOutcome = {
  plan?: TimelinePlan;
  base: PolishSemantic;
  semanticCuts: PolishSemanticCut[];
  pauseRows: PolishPauseRow[];
  pauseCuts: PolishSemanticCut[];
  semanticCount: number;
  pauseCount: number;
  count: number;
  warnings: number[];
  skippedPauses: number;
  sourceFrames: number;
  frames: number;
  semanticVisual: { kind: string; startFrame: number; endFrame: number }[];
  semanticVisualTruncated: boolean;
};

type SemanticReviewResult = {
  reviewed: boolean;
  sourceFrames: number;
  frames: number;
  visual: { kind: string; startFrame: number; endFrame: number }[];
  visualTruncated: boolean;
};
type SemanticReviewRunner = (
  job: SemanticReviewJob,
  signal: AbortSignal,
  progress: (message: string) => void,
) => Promise<SemanticReviewResult>;

function mapSpeechThroughCuts(
  speech: TimelineSpeech,
  cuts: readonly { start: number; end: number }[],
): TimelineSpeech {
  const ranges = cuts.map((cut) => ({ start: cut.start, end: cut.end }));
  const words: TimelineSpeech["words"] = [];
  for (const word of speech.words) {
    const pieces = subtractFrameRanges(word.start * 30, word.end * 30, ranges);
    if (!pieces.length) continue;
    if (pieces.length > 1)
      throw Error("删减切口与实录词边界不一致，请核对时间。");
    const [start, end] = pieces[0];
    const nextStart = mapFrameAcrossRanges(start, ranges) / 30;
    const nextEnd = mapFrameAcrossRanges(end, ranges) / 30;
    if (nextEnd <= nextStart) continue;
    words.push({ ...word, start: nextStart, end: nextEnd });
  }
  const captions: TimelineSpeech["captions"] = [];
  for (const caption of speech.captions) {
    const pieces = subtractFrameRanges(
      caption.start * 30,
      caption.end * 30,
      ranges,
    );
    if (!pieces.length) continue;
    const start = mapFrameAcrossRanges(pieces[0][0], ranges) / 30;
    const end = mapFrameAcrossRanges(pieces.at(-1)![1], ranges) / 30;
    if (end > start) captions.push({ ...caption, start, end });
  }
  const silence = (speech.silence ?? []).flatMap((span) =>
    subtractFrameRanges(span.start * 30, span.end * 30, ranges)
      .map(([start, end]) => ({
        start: mapFrameAcrossRanges(start, ranges) / 30,
        end: mapFrameAcrossRanges(end, ranges) / 30,
      }))
      .filter((span) => span.end > span.start),
  );
  const unverified = (speech.unverified ?? []).flatMap((span) =>
    subtractFrameRanges(span.start, span.end, ranges)
      .map(([start, end]) => ({
        ...span,
        start: mapFrameAcrossRanges(start, ranges),
        end: mapFrameAcrossRanges(end, ranges),
      }))
      .filter((span) => span.end > span.start),
  );
  return { ...speech, words, captions, silence, unverified };
}

export function planPolishSemantics(
  app: Pick<
    EditorController,
    "assets" | "subtitles" | "timeline" | "editing" | "editorRevision"
  >,
  snapshot: SkillSnapshot,
  proposal: TimelineSkillProposal,
  excluded: number[],
): PolishSemantic {
  const { context } = snapshot;
  const skill = context.skill;
  if (
    snapshot.revision !== app.editorRevision ||
    context.id !== proposal.contextId ||
    !skill ||
    (skill.id !== "cleanup" && skill.id !== "polish") ||
    skill.id !== proposal.skillId ||
    skill.version !== proposal.version ||
    proposal.skillId !== "polish"
  )
    throw Error("工程或选区已变化，请重新分析。");
  const { speech } = snapshot;
  if (!speech) throw Error("请先核对时间线和本机实录。");
  const source = withTemporaryCaptions(app, snapshot.temporary);
  if (!source.timeline) throw Error("请先添加到时间线。");
  checkPolishSource(source);
  const resolved = resolveOmissions({
    timeline: source.timeline,
    editing: source.editing,
    speech,
    contextCaptions: context.captions,
    captionIds: snapshot.captions,
    decisions: proposal.decisions,
    excluded,
    removeFillers: skill.options.removeFillers,
    scopeAll: snapshot.scope.kind === "all",
    expectedDurationFrames: context.durationFrames,
  });
  const rawTimeline = resolved?.timeline ?? source.timeline;
  const editing = resolved?.editing ?? source.editing;
  const timeline: MultitrackTimeline = {
    ...rawTimeline,
    transcriptSource: transcriptSource(rawTimeline, app.assets),
  };
  const frames =
    resolved?.frames ??
    Math.max(0, ...timeline.clips.map((clip) => clip.start + clip.duration));
  const cuts = (resolved?.cuts ?? []) as PolishSemanticCut[];
  const sourceDuration = frames / 30;
  const plan: TimelinePlan = {
    timeline,
    editing,
    subtitles: app.subtitles,
    sourceDuration,
    timeMap: createTimeMap(editing.automation, sourceDuration),
  };
  return {
    sourceTimeline: source.timeline,
    sourceEditing: source.editing,
    plan,
    timeline,
    editing,
    speech: mapSpeechThroughCuts(speech, cuts),
    cuts,
    warnings: resolved?.warnings ?? [],
    sourceFrames: context.durationFrames,
    frames,
    temporary: Boolean(snapshot.temporary),
  };
}

export function buildSemanticReviewJob(
  app: Pick<
    EditorController,
    "assets" | "timeline" | "editing" | "editorProject"
  >,
  base: PolishSemantic,
): SemanticReviewJob {
  if (!app.timeline) throw Error("请先打开剪辑工程。");
  return {
    kind: "semantic-review",
    reviewKey: crypto.randomUUID(),
    workspaceId: app.editorProject.workspaceId,
    sourceFrames: base.sourceFrames,
    cuts: base.cuts.map(({ start, end }) => ({ start, end })),
    source: { timeline: base.sourceTimeline, editing: base.sourceEditing },
    candidate: { timeline: base.timeline, editing: base.editing },
    assets: app.assets,
  };
}

async function reviewSemanticCuts(
  job: SemanticReviewJob,
  base: PolishSemantic,
  signal: AbortSignal,
  progress: (message: string) => void,
): Promise<SemanticReviewResult> {
  const { runScopedMedia } = await import("@/lib/scopedMedia");
  const value = await runScopedMedia(job, signal, ({ stage, percent }) =>
    progress(
      stage + (percent === undefined ? "" : " · " + Math.floor(percent) + "%"),
    ),
  );
  if (!value || typeof value !== "object")
    throw Error("本机媒体核验未完成，请保留原工程并重试。");
  const result = value as Partial<SemanticReviewResult>;
  if (
    result.reviewed !== true ||
    result.sourceFrames !== base.sourceFrames ||
    result.frames !== base.frames ||
    !Array.isArray(result.visual) ||
    typeof result.visualTruncated !== "boolean"
  )
    throw Error("本机媒体核验未完成，请保留原工程并重试。");
  return result as SemanticReviewResult;
}

export function polishPauseSelection(
  app: Pick<EditorController, "timeline">,
  snapshot: SkillSnapshot,
  base: PolishSemantic,
  keepFrames: number,
) {
  const captions = base.editing.captions;
  const capacity = 100 - base.timeline.clips.length;
  if (capacity <= 0) return { indices: [], skipped: 0 };
  if (snapshot.scope.kind === "all") {
    const gaps = chooseGaps(captions, keepFrames, base.speech, capacity);
    return {
      indices: gaps.chosen.map((row) => row.index),
      skipped: gaps.skipped,
    };
  }
  let allowed: number[] = [];
  if (snapshot.scope.kind === "clip") {
    const clipId = snapshot.scope.id;
    const clip = app.timeline?.clips.find((item) => item.id === clipId);
    if (!clip) throw Error("所选片段已变化，请重新选择。");
    const start = mapFrameAcrossRanges(clip.start, base.cuts);
    const end = mapFrameAcrossRanges(clip.start + clip.duration, base.cuts);
    allowed = pauseList(captions, keepFrames)
      .filter((row) => row.leftEnd >= start && row.rightStart <= end)
      .map((row) => row.index);
  } else {
    const selected = new Set(snapshot.scope.ids);
    allowed = pauseList(captions, keepFrames)
      .filter(
        (row) =>
          selected.has(captions[row.index]?.id) &&
          selected.has(captions[row.index + 1]?.id),
      )
      .map((row) => row.index);
  }
  const gaps = chooseGapsInScope(
    captions,
    keepFrames,
    base.speech,
    capacity,
    allowed,
  );
  return {
    indices: gaps.chosen.map((row) => row.index),
    skipped: gaps.skipped,
  };
}

export function projectPolishFrame(
  sourceFrame: number,
  semanticCuts: readonly { start: number; end: number }[],
  pauseCuts: readonly { start: number; end: number }[],
) {
  const inSemantic = mapFrameAcrossRanges(sourceFrame, semanticCuts);
  return mapFrameAcrossRanges(inSemantic, pauseCuts);
}

function withBaseApp(
  app: EditorController,
  base: PolishSemantic,
): EditorController {
  const captionProblem = subtitleReview(
    base.timeline,
    app.assets,
    base.editing.captions,
  );
  return {
    ...app,
    timeline: base.timeline,
    editing: base.editing,
    captionProblem,
    compose: (path = "", preview) =>
      app.compose(
        path,
        preview ?? {
          timeline: base.timeline,
          editing: base.editing,
          subtitles: app.subtitles,
        },
      ),
  };
}

export async function reviewPolish(
  app: EditorController,
  base: PolishSemantic,
  selectedPauseIndices: number[],
  keepFrames: number,
  signal: AbortSignal,
  progress: (message: string) => void,
  skippedPauses = 0,
  semanticReview: SemanticReviewRunner = (job, signal, report) =>
    reviewSemanticCuts(job, base, signal, report),
): Promise<PolishOutcome> {
  if (!selectedPauseIndices.length) {
    const count = base.cuts.length;
    const media = count
      ? await semanticReview(
          buildSemanticReviewJob(app, base),
          signal,
          progress,
        )
      : {
          reviewed: true,
          sourceFrames: base.sourceFrames,
          frames: base.frames,
          visual: [],
          visualTruncated: false,
        };
    if (
      !media.reviewed ||
      media.sourceFrames !== base.sourceFrames ||
      media.frames !== base.frames
    )
      throw Error("本机媒体核验未完成，请保留原工程并重试。");
    return {
      plan: count ? base.plan : undefined,
      base,
      semanticCuts: base.cuts,
      pauseRows: [],
      pauseCuts: [],
      semanticCount: count,
      pauseCount: 0,
      count,
      warnings: base.warnings,
      skippedPauses,
      sourceFrames: base.sourceFrames,
      frames: base.frames,
      semanticVisual: media.visual,
      semanticVisualTruncated: media.visualTruncated,
    };
  }
  const baseApp = withBaseApp(app, base);
  if (baseApp.captionProblem) throw Error(baseApp.captionProblem);
  const { reviewWhole, wholeJob } =
    await import("@/pages/smartEdit/lib/wholeEdit");
  const request = wholeJob(
    baseApp,
    base.editing.captions,
    keepFrames,
    selectedPauseIndices,
    base.speech,
  );
  const report: WholeResult = await reviewWhole(
    baseApp,
    request,
    signal,
    progress,
  );
  const pauseCuts: PolishSemanticCut[] = report.rows
    .filter((row) => row.status !== "preserved")
    .map((row) => {
      const attempt = row.attempts.at(-1)!;
      return {
        index: row.index,
        start: attempt.start,
        end: attempt.end,
        outputFrame: row.outputFrame,
      };
    });
  const pauseRows: PolishPauseRow[] = report.rows.map((row) => {
    const attempt = row.attempts.at(-1)!;
    const start = row.status === "preserved" ? row.start : attempt.start;
    const end = row.status === "preserved" ? row.end : attempt.end;
    return {
      ...row,
      sourceStart: mapFrameBackAcrossRanges(start, base.cuts),
      sourceEnd: mapFrameBackAcrossRanges(end, base.cuts),
      sourceFrames: base.sourceFrames,
      frames: report.frames,
    };
  });
  const pauseCount = pauseCuts.length;
  const count = base.cuts.length + pauseCount;
  const plan = pauseCount
    ? report.plan
    : base.cuts.length
      ? base.plan
      : undefined;
  if (pauseCount && !plan) throw Error("停顿复核结果不完整，请重新复核。");
  return {
    plan,
    base,
    semanticCuts: base.cuts,
    pauseRows,
    pauseCuts,
    semanticCount: base.cuts.length,
    pauseCount,
    count,
    warnings: base.warnings,
    skippedPauses,
    sourceFrames: base.sourceFrames,
    frames: plan ? Math.round(plan.sourceDuration * 30) : base.frames,
    semanticVisual: [],
    semanticVisualTruncated: false,
  };
}
