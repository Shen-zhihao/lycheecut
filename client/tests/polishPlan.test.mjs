// 验证一键口播精剪的语义选择、原片到语义版再到停顿版的映射与字幕时码保护。
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { emptyTimeline } from "../src/domain/timeline/index.ts";

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith("@/")) return next(name, context);
    const base = fileURLToPath(
      new URL("../src/" + name.slice(2), import.meta.url),
    );
    return {
      shortCircuit: true,
      url: pathToFileURL(
        existsSync(base + ".ts") ? base + ".ts" : base + "/index.ts",
      ).href,
    };
  },
});
after(() => hooks.deregister());

const { normalizeEditing } =
  await import("../../packages/renderer/runtime/editing.js");
const { transcriptSource, subtitleReview } =
  await import("../src/domain/multitrack/index.ts");
const { mapFrameAcrossRanges, mapFrameBackAcrossRanges } =
  await import("../src/domain/speechSelection/index.ts");
const { captureSkillInput } =
  await import("@/pages/smartEdit/lib/skillProposal");
const { planPolishSemantics, projectPolishFrame } =
  await import("@/pages/smartEdit/lib/polishPlan");

function existingFixture() {
  const clip = {
    id: "main",
    track: "v1",
    asset: "main",
    start: 0,
    in: 0,
    duration: 180,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
  };
  const captions = [
    { id: "line1", start: 0.1, end: 1.1, text: "嗯我想说" },
    { id: "line2", start: 1.8, end: 2.8, text: "保留内容" },
    { id: "line3", start: 3.6, end: 4.8, text: "结束语" },
  ];
  const assets = {
    main: {
      asset_id: "main.mp4",
      kind: "video",
      name: "主讲.mp4",
      path: "main.mp4",
      duration: 6,
      has_audio: true,
    },
  };
  const timeline = { ...emptyTimeline(), clips: [clip] };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const words = [
    { start: 0.1, end: 0.3, text: "嗯", level: "token" },
    { start: 0.4, end: 0.6, text: "我", level: "token" },
    { start: 0.6, end: 0.8, text: "想", level: "token" },
    { start: 0.8, end: 1, text: "说", level: "token" },
    { start: 1.8, end: 2.2, text: "保留", level: "token" },
    { start: 2.2, end: 2.6, text: "内容", level: "token" },
    { start: 3.6, end: 4.4, text: "结束语", level: "token" },
  ];
  const speech = {
    captions,
    words,
    silence: [{ start: 1.2, end: 1.7 }],
    unverified: [],
    skipped: 0,
  };
  const app = {
    timeline,
    assets,
    editing: normalizeEditing({ captions }),
    editorRevision: "polish-v1",
    editorProject: { workspaceId: "test-workspace" },
    subtitles: false,
    speech,
  };
  return { app, clip, captions, assets, timeline, speech, words };
}

function polishProposal(snapshot, decisions) {
  return {
    kind: "timeline-skill",
    contextId: snapshot.context.id,
    skillId: "polish",
    version: 1,
    decisions,
  };
}

test("原片 A→语义版 B→停顿版 C 的时间映射可回到原帧", () => {
  const semanticCut = [{ start: 30, end: 60 }];
  assert.equal(mapFrameAcrossRanges(90, semanticCut), 60);
  assert.equal(mapFrameBackAcrossRanges(90, semanticCut), 120);
  assert.equal(mapFrameBackAcrossRanges(102, semanticCut), 132);
  const pauseCut = [{ start: 90, end: 102 }];
  assert.equal(mapFrameAcrossRanges(132, pauseCut), 120);
  // A 的 132 帧先因 [30,60) 变成 B 的 102 帧，再因 B 的 [90,102) 变成 C 的 90 帧。
  assert.equal(projectPolishFrame(132, semanticCut, pauseCut), 90);
  assert.equal(projectPolishFrame(90, semanticCut, pauseCut), 60);
});

test("一键口播精剪提交选中句子、保留原文并在语义版上重新生成字幕时码", async () => {
  const { app } = existingFixture();
  const snapshot = captureSkillInput(
    app,
    crypto.randomUUID(),
    0,
    { kind: "all" },
    "polish",
    app.speech,
    true,
  );
  assert.deepEqual(snapshot.context.skill, {
    id: "polish",
    version: 1,
    options: { removeFillers: true },
  });
  assert.equal(snapshot.context.skill.options.removeFillers, true);
  assert.equal(JSON.stringify(snapshot.context).includes("主讲.mp4"), false);
  const proposal = polishProposal(snapshot, [
    {
      type: "omit",
      captionId: "s1",
      quote: "嗯",
      occurrence: 1,
      reason: "filler",
    },
  ]);
  const base = planPolishSemantics(app, snapshot, proposal, []);
  assert.equal(base.sourceFrames, 180);
  assert.equal(base.frames, 174);
  assert.deepEqual(
    base.cuts.map((cut) => [cut.start, cut.end]),
    [[3, 9]],
  );
  assert.equal(base.editing.captions[0].text, "我想说");
  assert.equal(
    base.timeline.transcriptSource,
    transcriptSource(base.timeline, app.assets),
  );
  assert.equal(
    subtitleReview(base.timeline, app.assets, base.editing.captions),
    "",
  );
  assert.equal(base.speech.words[0].text, "我");
  assert.equal(base.speech.words[0].start, 0.2);
  assert.equal(app.editing.captions[0].text, "嗯我想说");
  assert.equal(app.timeline.clips[0].duration, 180);
});

test("只有语义删减时也必须构建本机媒体核验任务并拒绝未核验候选", async () => {
  const { app } = existingFixture();
  const snapshot = captureSkillInput(
    app,
    crypto.randomUUID(),
    0,
    { kind: "all" },
    "polish",
    app.speech,
    true,
  );
  const proposal = polishProposal(snapshot, [
    {
      type: "omit",
      captionId: "s1",
      quote: "嗯",
      occurrence: 1,
      reason: "filler",
    },
  ]);
  const { planPolishSemantics, buildSemanticReviewJob, reviewPolish } =
    await import("@/pages/smartEdit/lib/polishPlan");
  const base = planPolishSemantics(app, snapshot, proposal, []);
  const job = buildSemanticReviewJob(app, base);
  assert.equal(job.kind, "semantic-review");
  assert.equal(job.sourceFrames, 180);
  assert.equal(job.cuts.length, 1);
  assert.equal(
    Math.max(
      ...job.candidate.timeline.clips.map((clip) => clip.start + clip.duration),
    ),
    174,
  );
  let called = false;
  const reviewed = await reviewPolish(
    app,
    base,
    [],
    12,
    new AbortController().signal,
    () => {},
    0,
    async (candidate) => {
      called = candidate.kind === "semantic-review";
      return {
        reviewed: true,
        sourceFrames: 180,
        frames: 174,
        visual: [],
        visualTruncated: false,
      };
    },
  );
  assert.equal(called, true);
  assert.equal(reviewed.plan, base.plan);
  await assert.rejects(
    reviewPolish(
      app,
      base,
      [],
      12,
      new AbortController().signal,
      () => {},
      0,
      async () => ({
        reviewed: false,
        sourceFrames: 180,
        frames: 174,
        visual: [],
        visualTruncated: false,
      }),
    ),
    /本机媒体核验未完成/,
  );
});

test("精剪沿用数字否定和整句时码保护，并限制 20 刀、每刀 100 词和合计 200 词", async () => {
  const { app: timingApp } = existingFixture();
  timingApp.timeline.clips[0].duration = 150;
  assert.throws(
    () =>
      captureSkillInput(
        timingApp,
        crypto.randomUUID(),
        0,
        { kind: "all" },
        "polish",
        timingApp.speech,
        true,
      ),
    /核对/,
  );

  const clip = {
    id: "main",
    track: "v1",
    asset: "main",
    start: 0,
    in: 0,
    duration: 1200,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
  };
  const text = "嗯".repeat(210) + "保留";
  const speech = {
    captions: [{ id: "cap", start: 0, end: 36, text }],
    words: Array.from(text, (item, index) => ({
      text: item,
      start: (index * 5) / 30,
      end: (index * 5 + 3) / 30,
      level: "token",
    })),
    unverified: [],
  };
  const assets = {
    main: {
      asset_id: "main.mp4",
      kind: "video",
      name: "主片",
      path: "main.mp4",
      duration: 40,
      has_audio: true,
    },
  };
  const timeline = { ...emptyTimeline(), clips: [clip] };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const app = {
    timeline,
    assets,
    editing: normalizeEditing(),
    editorRevision: "polish-limits",
    subtitles: false,
  };
  const snapshot = captureSkillInput(
    app,
    crypto.randomUUID(),
    0,
    { kind: "all" },
    "polish",
    speech,
    true,
  );
  const omit = (count, occurrence) => ({
    type: "omit",
    captionId: "s1",
    quote: "嗯".repeat(count),
    occurrence,
    reason: "filler",
  });
  const plan = (decisions) =>
    planPolishSemantics(app, snapshot, polishProposal(snapshot, decisions), []);
  const batch = [omit(100, 1), omit(100, 2)];
  assert.equal(plan(batch).editing.captions[0].text, "嗯".repeat(10) + "保留");
  assert.throws(() => plan([omit(101, 1)]), /100 词/);
  assert.throws(() => plan([...batch, omit(1, 201)]), /200 词/);
  const many = Array.from({ length: 21 }, (_, index) => omit(1, index + 1));
  assert.equal(plan(many.slice(0, 20)).cuts.length, 20);
  assert.throws(() => plan(many), /20 处/);

  const protectedApp = existingFixture().app;
  protectedApp.editing.captions[0].text = "不是 13%";
  const protectedSnapshot = captureSkillInput(
    protectedApp,
    crypto.randomUUID(),
    0,
    { kind: "all" },
    "polish",
    {
      ...protectedApp.speech,
      captions: [{ ...protectedApp.speech.captions[0], text: "不是 13%" }],
      words: [
        { start: 0.1, end: 0.3, text: "不是", level: "token" },
        { start: 0.4, end: 0.8, text: "13%", level: "token" },
      ],
    },
    true,
  );
  for (const quote of ["不是", "13%"]) {
    assert.throws(
      () =>
        planPolishSemantics(
          protectedApp,
          protectedSnapshot,
          polishProposal(protectedSnapshot, [
            {
              type: "omit",
              captionId: "s1",
              quote,
              occurrence: 1,
              reason: "filler",
            },
          ]),
          [],
        ),
      /数字|否定|保护|无法/,
    );
  }
});
