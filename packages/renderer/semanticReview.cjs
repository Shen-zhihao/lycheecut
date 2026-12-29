"use strict";

// 语义删减后的本机媒体核验。只返回帧数和画面疑点，不返回素材内容、路径或字幕正文。
const fs = require("node:fs/promises");
const path = require("node:path");
const { runTimeline } = require("./timeline-run.cjs");
const { validateTimeline } = require("./timeline.cjs");
const {
  measureMovie,
  cutEdgeFindings,
  mergeVisual,
} = require("./wholeReview.cjs");

function validateSemanticReviewJob(job) {
  if (
    !job ||
    job.schema_version !== 1 ||
    job.kind !== "semantic-review" ||
    job.reviewed !== true ||
    !job.source ||
    !job.candidate ||
    !job.assets ||
    !Array.isArray(job.cuts) ||
    !job.cuts.length ||
    job.cuts.length > 20 ||
    !Number.isSafeInteger(job.sourceFrames) ||
    job.sourceFrames < 1
  ) {
    throw Error("语义媒体核验任务格式无效。");
  }
  const sourceFrames = validateTimeline(job.source.timeline, job.assets);
  const candidateFrames = validateTimeline(job.candidate.timeline, job.assets);
  if (sourceFrames !== job.sourceFrames)
    throw Error("语义媒体核验原片时长不匹配。");
  let removed = 0;
  let previousEnd = -1;
  const cuts = job.cuts.map((cut) => {
    if (
      !cut ||
      !Number.isSafeInteger(cut.start) ||
      !Number.isSafeInteger(cut.end) ||
      cut.start < 1 ||
      cut.start >= cut.end ||
      cut.end > sourceFrames ||
      cut.start < previousEnd
    ) {
      throw Error("语义媒体核验切口无效。");
    }
    previousEnd = cut.end;
    removed += cut.end - cut.start;
    return { start: cut.start, end: cut.end };
  });
  if (candidateFrames !== sourceFrames - removed)
    throw Error("语义媒体核验候选时长不匹配。");
  return { sourceFrames, candidateFrames, cuts };
}

async function runSemanticReview(job, { signal, emit }) {
  const { sourceFrames, candidateFrames, cuts } =
    validateSemanticReviewJob(job);
  const root = process.env.LIKEAI_WORK_DIR;
  if (!root) throw Error("本机媒体工作目录不可用。");
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, "semantic-review-"));
  try {
    const renderAndMeasure = async (version, name, frames) => {
      signal.throwIfAborted();
      const file = path.join(directory, name + ".mp4");
      await runTimeline(
        {
          timeline: version.timeline,
          assets: job.assets,
          editing: version.editing,
          subtitles: false,
          preferFfmpeg: true,
          output: { path: file },
        },
        {
          preview: false,
          cacheBase: false,
          workDir: path.join(directory, name),
          signal,
          emit: (type, value) => {
            if (type === "progress" && Number.isFinite(value?.percent))
              emit("progress", { stage: name, percent: value.percent });
          },
        },
      );
      const measured = await measureMovie(
        file,
        version.timeline,
        frames,
        signal,
        (value) => emit("progress", value),
      );
      await fs.unlink(file);
      return measured;
    };
    emit("progress", { stage: "semantic-source" });
    const source = await renderAndMeasure(job.source, "source", sourceFrames);
    emit("progress", { stage: "semantic-candidate" });
    const candidate = await renderAndMeasure(
      job.candidate,
      "candidate",
      candidateFrames,
    );
    signal.throwIfAborted();
    const findings = cutEdgeFindings(
      candidate.deltas,
      cuts.map((cut) => ({ cut })),
      candidateFrames,
    );
    const visual = mergeVisual(
      candidate.visual,
      findings,
      candidate.visualTruncated,
    );
    emit("semantic-review", {
      reviewed: true,
      sourceFrames,
      frames: candidateFrames,
      audioSamples: candidate.samples,
      visual: visual.visual,
      visualTruncated: visual.visualTruncated,
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

module.exports = { validateSemanticReviewJob, runSemanticReview };
