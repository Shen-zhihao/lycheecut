// 单处停顿只能在已校对的字幕间试剪，保留原片和工程时码。
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';

const load = () => import('../../packages/renderer/pauseEdit.cjs');
const scope = { start: 30, end: 66, fps: 30, keepFrames: 12 };
const cut = { start: 36, end: 60, sourceFrames: 96, music: false };
const clip = {
  id: 'one',
  track: 'v1',
  asset: 'main',
  start: 0,
  in: 15,
  duration: 96,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
function source() {
  return {
    timeline: { ...emptyTimeline(), clips: [{ ...clip }] },
    assets: { main: { kind: 'video', duration: 4, has_audio: true, path: 'local.mp4' } },
    editing: normalizeEditing({
      captions: [
        { start: 0, end: 1, text: '第一句' },
        { start: 2.2, end: 3.2, text: '第二句' },
      ],
    }),
    alignmentConfirmed: true,
    protectedRanges: [],
  };
}

test('副本剪掉 24 帧，后句与源入点一起换算，不暴露路径和字幕', async () => {
  const { inspectPause, preparePauseTrial } = await load();
  const input = source(),
    before = structuredClone(input);
  assert.deepEqual(inspectPause(input, scope), {
    leftEnd: 30,
    rightStart: 66,
    aligned: true,
    sourceFrames: 96,
    music: false,
    protectedRanges: [],
  });
  const trial = preparePauseTrial(input, scope, cut);
  assert.deepEqual(
    trial.timeline.clips.map((c) => [c.start, c.in, c.duration]),
    [
      [0, 15, 36],
      [36, 75, 36],
    ]
  );
  assert.deepEqual(
    trial.editing.captions.map((c) => [c.start, c.end]),
    [
      [0, 1],
      [1.4, 2.4],
    ]
  );
  assert.deepEqual(input, before);
});

test('跨两段试剪按各自源时间取帧，保留素材和选片次序', async () => {
  const { preparePauseTrial } = await load();
  const input = source();
  input.assets.second = { ...input.assets.main, path: 'second.mp4' };
  input.timeline.clips = [
    { ...clip, duration: 48 },
    { ...clip, id: randomUUID(), asset: 'second', start: 48, in: 3, duration: 48 },
  ];
  const trial = preparePauseTrial(input, scope, cut);
  assert.deepEqual(
    trial.timeline.clips.map((c) => [c.asset, c.start, c.in, c.duration]),
    [
      ['main', 0, 15, 36],
      ['second', 36, 15, 36],
    ]
  );
});

test('未核对字幕、静音、叠化、配乐、保护区间或越界命令均不得试剪', async () => {
  const { preparePauseTrial } = await load();
  for (const mutate of [
    (s) => (s.alignmentConfirmed = false),
    (s) => (s.timeline.tracks.find((track) => track.kind === 'video').muted = true),
    (s) => (s.timeline.clips[0].fade_in = 4),
    (s) => s.protectedRanges.push({ start: 58, end: 61 }),
    (s) => (s.assets.main.has_audio = false),
    (s) => s.timeline.clips.push({ ...clip, id: 'bgm', asset: 'bgm', track: 'a1' }),
    (s) => (s.editing.captions[0].end = 1.5),
  ]) {
    const input = source();
    mutate(input);
    assert.throws(() => preparePauseTrial(input, scope, cut));
  }
  for (const change of [
    { sourceFrames: 99 },
    { start: 29 },
    { end: 67 },
    { start: 30, end: 66 },
    { end: 41.5 },
    { music: true },
  ]) {
    assert.throws(() => preparePauseTrial(source(), scope, { ...cut, ...change }));
  }
});

test('后续字幕仅平移删减时长，不再逐句吸附到整帧', async () => {
  const { preparePauseTrial } = await load();
  const input = source();
  input.editing.captions[1].end = 2.601;
  input.editing.captions.push({ id: 'third', start: 2.605, end: 2.611, text: '短句' });
  const trial = preparePauseTrial(input, scope, cut);
  const third = trial.editing.captions[2];
  assert.ok(Math.abs(third.start - 1.805) < 1e-9);
  assert.ok(Math.abs(third.end - 1.811) < 1e-9);
});

test('试剪应为独立副本，不能沿用原工程的文稿绑定', async () => {
  const { preparePauseTrial } = await load();
  const input = source();
  input.timeline.transcriptSource = 'previous-source';
  const { timeline } = preparePauseTrial(input, scope, cut);
  assert.equal(timeline.transcriptSource, undefined);
  assert.equal(input.timeline.transcriptSource, 'previous-source');
});

test('未检查的字幕不能靠取整绕过保护，混音和变速缺少证据时保留原片', async () => {
  const { preparePauseTrial } = await load();
  const input = source();
  input.editing.captions[0].end = 1.01;
  assert.throws(() => preparePauseTrial(input, scope, { ...cut, start: 30, end: 54 }));
  const fast = source();
  fast.editing.automation.points = [{ at: 0, speed: 2, gain: 1 }];
  assert.throws(() => preparePauseTrial(fast, scope, cut));
  const silent = source();
  silent.assets.main.has_audio = false;
  assert.throws(() => preparePauseTrial(silent, scope, cut));
});

test('字幕边界向停顿内部收拢，保留一帧也不能误切左右半帧', async () => {
  const { inspectPause, preparePauseTrial } = await load();
  const input = source();
  input.editing.captions[0].end = 1.01;
  input.editing.captions[1].start = 2.19;
  const narrow = { ...scope, keepFrames: 1 };
  const inspection = inspectPause(input, narrow);
  assert.equal(inspection.leftEnd, 31);
  assert.equal(inspection.rightStart, 65);
  assert.doesNotThrow(() => preparePauseTrial(input, narrow, { ...cut, start: 31, end: 64 }));
  assert.throws(() => preparePauseTrial(input, narrow, { ...cut, start: 30, end: 64 }));
  assert.throws(() => inspectPause(input, { ...scope, start: 0 }));
  assert.throws(() => inspectPause(input, { ...scope, end: 96 }));
  assert.throws(() => inspectPause(input, { ...scope, keepFrames: 34 }));
});

test('浮点换算不把整帧误算成半帧，实际跨界仍保守收窄', async () => {
  const { inspectPause } = await load();
  const input = source();
  input.editing.captions[0].end = 31 / 30;
  input.editing.captions[1].start = 62 / 30 - Number.EPSILON * 2;
  const checked = inspectPause(input, { ...scope, start: 31, end: 62 });
  assert.equal(checked.leftEnd, 31);
  assert.equal(checked.rightStart, 62);
});

test('中止的试剪不得读取素材或启动媒体进程', async () => {
  const { renderPauseTrial } = await load();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(renderPauseTrial(source(), scope, cut, { workDir: '', signal: controller.signal }), {
    name: 'AbortError',
  });
});

test('语义删词后再压缩停顿，手校逐词时码随整句一起移动且原文不变', async () => {
  const { preparePauseTrial } = await load();
  const input = source();
  const line = input.editing.captions[1];
  line.word_timing = {
    start: line.start,
    end: line.end,
    words: [
      { level: 'token', start: 2.2, end: 2.6, text: '第二' },
      { level: 'token', start: 2.7, end: 3.2, text: '句' },
    ],
  };
  const before = structuredClone(input);
  const trial = preparePauseTrial(input, scope, cut);
  assert.deepEqual(input, before);
  const shifted = normalizeEditing(trial.editing).captions[1];
  assert.equal(shifted.word_timing?.words.length, 2);
  assert.equal(shifted.word_timing.start, shifted.start);
  assert.equal(shifted.word_timing.end, shifted.end);
  for (const [i, word] of shifted.word_timing.words.entries()) {
    const original = line.word_timing.words[i];
    assert.ok(Math.abs((original.start - word.start) * 30 - 24) < 1e-7);
    assert.ok(Math.abs((original.end - word.end) * 30 - 24) < 1e-7);
    assert.equal(word.text, original.text);
  }
});
