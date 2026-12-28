// 验证语义精剪本机媒体核验任务的帧数和切口约束。
import assert from "node:assert/strict";
import test from "node:test";
import { emptyTimeline } from "../src/domain/timeline/index.ts";

const { validateSemanticReviewJob } =
  await import("../../packages/renderer/semanticReview.cjs");

function jobWith(candidateDuration = 174, cuts = [{ start: 3, end: 9 }]) {
  const assets = {
    main: { kind: "video", duration: 6, has_audio: true, path: "main.mp4" },
  };
  const sourceTimeline = {
    ...emptyTimeline(),
    clips: [
      {
        id: "main",
        asset: "main",
        track: "v1",
        start: 0,
        in: 0,
        duration: 180,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      },
    ],
  };
  const candidateTimeline = {
    ...sourceTimeline,
    clips: [{ ...sourceTimeline.clips[0], duration: candidateDuration }],
  };
  return {
    schema_version: 1,
    kind: "semantic-review",
    reviewed: true,
    sourceFrames: 180,
    cuts,
    assets,
    source: { timeline: sourceTimeline, editing: { captions: [] } },
    candidate: { timeline: candidateTimeline, editing: { captions: [] } },
  };
}

test("语义媒体核验接受与切口净删减一致的原片和候选", () => {
  const result = validateSemanticReviewJob(jobWith());
  assert.deepEqual(result, {
    sourceFrames: 180,
    candidateFrames: 174,
    cuts: [{ start: 3, end: 9 }],
  });
});

test("语义媒体核验拒绝帧数或切口不一致的候选", () => {
  assert.throws(() => validateSemanticReviewJob(jobWith(175)), /时长不匹配/);
  assert.throws(
    () => validateSemanticReviewJob(jobWith(174, [{ start: 9, end: 3 }])),
    /切口无效/,
  );
  assert.throws(
    () => validateSemanticReviewJob(jobWith(174, [{ start: 3, end: 10 }])),
    /时长不匹配/,
  );
});
