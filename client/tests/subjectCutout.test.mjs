// 验证主体透明度的逐帧编解码、片段时间和旧项目边界。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  emptyTimeline,
  encodeSubjectFrame,
  decodeSubjectFrame,
  validateSubjectMask,
  splitClip,
} from '../../packages/editor-core/src/timeline.ts';
import { clipFitsSource } from '../../packages/editor-core/src/multitrack.ts';
import { readTimeline, initialTimelineBook, readTimelineBook } from '../src/domain/timelineBook/index.ts';

function layer(frames, start = 12) {
  return {
    version: 1,
    width: 16,
    height: 16,
    start,
    frames: frames.map((value) => encodeSubjectFrame(new Uint8Array(256).fill(value))),
    feather: 8,
    inverted: false,
    mode: 'cutout',
  };
}
function project(reverse = false) {
  return {
    ...emptyTimeline(),
    clips: [
      {
        id: 's',
        track: 'v1',
        asset: 'lib_clip',
        start: 7,
        in: 12,
        duration: 4,
        volume_db: 0,
        fade_in: 0,
        fade_out: 0,
        effects: { reverse, subjectMask: layer([0, 77, 123, 255]) },
      },
    ],
  };
}
function frameAlphas(clip) {
  return clip.effects.subjectMask.frames.map((frame) => decodeSubjectFrame(frame, 16, 16)[0]);
}

test('不透明、半透明、孔洞和长游程按字节无损往返', () => {
  const alpha = new Uint8Array(512 * 512);
  alpha.fill(255, 68000, 180000);
  for (let i = 0; i < 4096; i++) alpha[i] = i % 256;
  for (let i = 400; i < 900; i += 3) alpha.fill(31, i, i + 3);
  const frame = encodeSubjectFrame(alpha);
  assert.ok(frame.length < 7000);
  assert.deepEqual(decodeSubjectFrame(frame, 512, 512), alpha);
  const mixed = Uint8Array.from({ length: 256 }, (_, i) => (i % 9 === 0 ? 128 : (i % 13) * 19));
  assert.deepEqual(decodeSubjectFrame(encodeSubjectFrame(mixed), 16, 16), mixed);
});
test('拒绝未知字段、超额载荷、截断、溢出和片段范围越界', () => {
  const valid = layer([0, 255]);
  assert.deepEqual(validateSubjectMask(valid, { in: 12, duration: 2 }), valid);
  for (const bad of [
    { version: 2 },
    { start: -1 },
    { width: 0 },
    { width: 513 },
    { height: 15 },
    { frames: [] },
    { frames: ['AAAA'] },
    { frames: ['not a frame'] },
    { frames: ['////AA=='] },
    { frames: ['AA=='] },
    { frames: new Array(721).fill(valid.frames[0]) },
    { frames: ['A'.repeat(8 * 1024 * 1024 + 4)] },
    { feather: 101 },
    { inverted: 0 },
    { mode: 'alpha' },
    { path: 'elsewhere' },
  ])
    assert.throws(() => validateSubjectMask({ ...valid, ...bad }));
  for (const clip of [
    { in: 11, duration: 2 },
    { in: 13, duration: 2 },
    { in: 12, duration: 2, sourceDuration: 3 },
  ])
    assert.throws(() => validateSubjectMask(valid, clip));
});
test('普通和倒放分割仅保留片段两侧源帧，改换素材后不能沿用原透明度', () => {
  for (const reverse of [false, true]) {
    const original = project(reverse);
    const [left, right] = splitClip(original, 's', 8).clips;
    assert.deepEqual(frameAlphas(left), reverse ? [255] : [0]);
    assert.deepEqual(frameAlphas(right), reverse ? [0, 77, 123] : [77, 123, 255]);
    assert.equal(left.effects.subjectMask.start, left.in);
    assert.equal(right.effects.subjectMask.start, right.in);
    assert.deepEqual(frameAlphas(original.clips[0]), [0, 77, 123, 255]);
    const asset = { kind: 'video', duration: 30 };
    assert.equal(clipFitsSource(right, asset), true);
    assert.equal(clipFitsSource({ ...right, duration: 4 }, asset), false);
    assert.equal(clipFitsSource(right, { kind: 'image' }), false);
  }
});
test('旧时间线仍可读取，新工程限制主体蒙版保存范围和精确字段', () => {
  const old = emptyTimeline();
  assert.equal(readTimeline(old).version, 1);
  const next = project();
  assert.deepEqual(readTimeline(next), next);
  const bad = project();
  bad.clips[0].effects.subjectMask.extra = 'path';
  assert.throws(() => readTimeline(bad));
  assert.doesNotThrow(() => readTimelineBook(initialTimelineBook()));
});

test('旧工程不需要构图轨迹，跨时间线读取拒绝伪造坐标和额外字段', () => {
  const original = project();
  const track = {
    points: [
      { frame: 12, x: 0.3, y: 0.7 },
      { frame: 15, x: 0.4, y: 0.6 },
    ],
  };
  original.clips[0].effects.reframe = track;
  assert.deepEqual(readTimeline(original), original);
  for (const extra of [{ x: -1 }, { y: 2 }, { frame: 16 }, { cut: false }, { path: 'hidden' }]) {
    const invalid = structuredClone(original);
    Object.assign(invalid.clips[0].effects.reframe.points[0], extra);
    assert.throws(() => readTimeline(invalid));
  }
});

import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { cutTimelineRanges } from '../../packages/editor-core/src/multitrack.ts';
import { projectPause } from '../../packages/renderer/runtime/pauseCut.js';
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('@/')) {
      const url = new URL('../src/' + name.slice(2), import.meta.url);
      return {
        shortCircuit: true,
        url: existsSync(new URL(url.href + '.ts')) ? url.href + '.ts' : url.href + '/index.ts',
      };
    }
    if (
      name.startsWith('./') &&
      !name.includes('.ts') &&
      existsSync(new URL(name + '.ts', context.parentURL))
    )
      return { shortCircuit: true, url: new URL(name + '.ts', context.parentURL).href };
    return next(name, context);
  },
});
test.after(() => hooks.deregister());
const workspaceId = '290313c7-feba-4e46-a616-1a389c9738fa';
const request = {
  clipId: 'take',
  workspaceId,
  fps: 30,
  anchor: 2,
  duration: 5,
  offset: 14,
  width: 640,
  height: 360,
  mode: 'object',
  region: { x: 34.375, y: 50, width: 31.25, height: 50 },
};
function matte(frame) {
  const bytes = new Uint8Array(32 * 18);
  for (let row = 4; row < 14; row++) bytes.fill(255, row * 32 + 4 + frame, row * 32 + 14 + frame);
  return bytes;
}
async function runTracking({
  options = {},
  mask = matte,
  controller = new AbortController(),
  reads = [],
  progress = [],
  invoke,
  read,
} = {}) {
  globalThis.window = {
    __TAURI__: {
      core: {
        invoke: async (command, args) => {
          assert.equal(command, 'segment_subject');
          const input = args.request;
          assert.equal(input.workspaceId, workspaceId);
          assert.equal(input.width, 32);
          assert.equal(input.height, 18);
          assert.ok(!('path' in input));
          const bytes = Buffer.from(input.rgba, 'base64');
          assert.equal(bytes.length, 32 * 18 * 4);
          const frame = bytes[0];
          if (invoke) return invoke(input, frame);
          return { width: 32, height: 18, alpha: Buffer.from(mask(frame)).toString('base64') };
        },
      },
    },
  };
  const { analyzeSubject } = await import('@/pages/smartEdit/lib/subjectCutout');
  try {
    return await analyzeSubject(
      { ...request, ...options },
      read ??
        (async (frame) => {
          reads.push(frame);
          return { width: 32, height: 18, pixels: new Uint8Array(32 * 18 * 4).fill(frame) };
        }),
      controller.signal,
      (fraction) => progress.push(fraction)
    );
  } finally {
    delete globalThis.window;
  }
}

test('分析从锚点分别向两端跟踪，遮罩按源帧存储，轨迹首尾与锚点可绑定', async () => {
  const reads = [],
    progress = [],
    boxes = [];
  const { motion, mask } = await runTracking({
    reads,
    progress,
    invoke: (input, frame) => {
      boxes.push(input.region);
      return { width: 32, height: 18, alpha: Buffer.from(matte(frame)).toString('base64') };
    },
  });
  assert.deepEqual(reads, [2, 3, 4, 1, 0]);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((v, i) => !i || v > progress[i - 1]));
  assert.equal(mask.start, 14);
  assert.equal(mask.frames.length, 5);
  for (const [frame, text] of mask.frames.entries())
    assert.deepEqual(decodeSubjectFrame(text, 32, 18), matte(frame));
  assert.equal(motion.samples[0].frame, 0);
  assert.equal(motion.samples.at(-1).frame, 4);
  assert.ok(motion.samples.some((s) => s.frame === 2));
  assert.ok(motion.samples[0].x < motion.samples.at(-1).x);
  assert.equal(motion.kind, 'track');
  assert.ok(boxes[2].x > boxes[1].x);
  assert.equal(boxes[1].x, boxes[3].x);
});
test('跳到另一个物体、空帧、越界选框、畸形回包与中途取消均不产生可应用的部分遮罩', async () => {
  await assert.rejects(
    runTracking({ mask: (frame) => (frame === 4 ? matte(18) : matte(frame)) }),
    /主体|跟踪/
  );
  await assert.rejects(runTracking({ mask: () => new Uint8Array(576) }), /主体/);
  await assert.rejects(
    runTracking({ invoke: () => ({ width: 32, height: 18, alpha: 'AA==' }) }),
    /遮罩|主体/
  );
  await assert.rejects(
    runTracking({
      invoke: () => ({
        width: 32,
        height: 18,
        alpha: Buffer.from(matte(0)).toString('base64'),
        path: 'other',
      }),
    }),
    /遮罩|主体/
  );
  for (const options of [
    { region: undefined },
    { anchor: 5 },
    { offset: -1 },
    { duration: 361 },
    { region: { ...request.region, x: 0 } },
  ]) {
    const reads = [];
    await assert.rejects(runTracking({ options, reads }));
    assert.deepEqual(reads, []);
  }
  const controller = new AbortController(),
    reads = [];
  await assert.rejects(
    runTracking({
      controller,
      reads,
      mask: (frame) => {
        controller.abort();
        return matte(frame);
      },
    }),
    { name: 'AbortError' }
  );
  assert.deepEqual(reads, [2]);
});
test('人像模式不要求预选框，连续遮罩保留透明细节，轨迹点受现有上限约束', async () => {
  const { mask, motion } = await runTracking({
    options: { duration: 99, mode: 'person', region: undefined },
    mask: (frame) => {
      const alpha = matte(frame % 2);
      alpha[6 * 32 + 8] = 90;
      return alpha;
    },
  });
  assert.equal(mask.frames.length, 99);
  assert.ok(motion.samples.length <= 32);
  assert.equal(decodeSubjectFrame(mask.frames[29], 32, 18)[6 * 32 + 8], 90);
});
test('语义剪切和停顿试剪不重复保存已删帧，也不改变剩余素材入点', () => {
  const original = project();
  const result = cutTimelineRanges(original, { version: 1, points: [] }, [{ start: 8, end: 10 }]);
  const paused = projectPause(original.clips, [], { start: 8, end: 10 });
  for (const list of [result.clips, paused.clips]) {
    assert.deepEqual(
      list.map((clip) => clip.in),
      [12, 15]
    );
    assert.deepEqual(list.map(frameAlphas), [[0], [255]]);
  }
});

test('主体动态模糊框随远近缩放，兼容旧跟踪器固定框尺寸，越界尺寸拒绝绑定', async () => {
  const { bindMotion } = await import('@/domain/visualIntelligence');
  const raw = project();
  raw.width = 640;
  raw.height = 360;
  const motion = {
    clipId: 's',
    kind: 'track',
    width: 640,
    height: 360,
    box: { width: 10, height: 10 },
    samples: [
      { frame: 0, x: 25, y: 45, confidence: 1, width: 20, height: 30 },
      { frame: 3, x: 60, y: 55, confidence: 0.9, width: 40, height: 50 },
    ],
  };
  const apply = () => bindMotion(raw, motion, { kind: 'blur', strength: 30 }).clips[0].effects.regionMask;
  const { keyframes } = apply();
  assert.deepEqual(keyframes[0].points[0], { x: 15, y: 30 });
  assert.deepEqual(keyframes[1].points[2], { x: 80, y: 80 });
  motion.samples[1].width = 110;
  assert.throws(apply);
  motion.samples = motion.samples.map(({ frame, x, y, confidence }) => ({ frame, x, y, confidence }));
  assert.deepEqual(apply().points[0], { x: 20, y: 40 });
  assert.ok(!raw.clips[0].effects.regionMask);
});
test('更换视频必须先解除旧主体遮罩，按相同内容摘要找回原素材可保留遮罩', async () => {
  const { replaceClip } = await import('@/pages/smartEdit/lib/clipOperations');
  const { relinkLibraryAsset } = await import('@/lib/editorMedia');
  const timeline = project();
  const original = { asset_id: 'first', kind: 'video', duration: 30, name: 'source', path: '/source.mov' };
  const other = { ...original, asset_id: 'another', path: '/replacement.mov' };
  const assets = { lib_clip: original, other };
  assert.throws(() => replaceClip({ timeline, assets }, 's', 'other'), /主体/);
  assert.throws(() => relinkLibraryAsset(assets, 'lib_clip', other, timeline), /主体/);
  const book = {
    activeId: 'main',
    tabs: [
      { id: 'main', name: '主剪辑' },
      { id: 'sub', name: '旧版', draft: { timeline } },
    ],
  };
  assert.throws(() => relinkLibraryAsset(assets, 'lib_clip', other, emptyTimeline(), book), /主体/);
  assert.equal(
    relinkLibraryAsset(assets, 'lib_clip', { ...original, path: '/moved.mov' }, timeline).lib_clip.path,
    '/moved.mov'
  );
});

test('短暂的轮廓变化进入逐帧复核，完全丢失和切镜仍然中止', async () => {
  const { mask, motion, uncertainFrames } = await runTracking({
    options: { mode: 'person', region: undefined },
    mask: (i) => matte(i === 3 ? 8 : 2),
  });
  assert.deepEqual(uncertainFrames, [3, 4]);
  assert.equal(mask.frames.length, 5);
  assert.ok(motion.samples.some((point) => point.confidence < 0.65));
  assert.throws(() =>
    validateSubjectMask({ ...mask, frames: Array(361).fill(mask.frames[0]) }, undefined, 30)
  );
});
test('主体跟踪按完整轨迹合回同源剪点，禁止把不同反选状态的两段静默合并', async () => {
  const { joinClips } = await import('@/pages/smartEdit/lib/clipOperations');
  for (const reverse of [false, true]) {
    const timeline = splitClip(project(reverse), 's', 8);
    const app = {
      timeline,
      assets: { lib_clip: { asset_id: 'clip', kind: 'video', duration: 35, path: '/clip.mov' } },
    };
    const ids = timeline.clips.map((clip) => clip.id);
    assert.deepEqual(frameAlphas(joinClips(app, ids).clips[0]), [0, 77, 123, 255]);
    timeline.clips[1].effects.subjectMask.inverted = true;
    assert.throws(() => joinClips(app, ids));
  }
});

test('重开后从遮罩中直接提取轨迹，修剪后从新素材入点取帧，低置信度不自动绑定', async () => {
  const { motionFromSubject } = await import('@/pages/smartEdit/lib/subjectCutout');
  const { mask } = await runTracking();
  const raw = JSON.parse(JSON.stringify(mask));
  const clip = { ...project().clips[0], in: 15, duration: 3 };
  const track = motionFromSubject(raw, clip, 640, 360);
  assert.equal(track.clipId, 's');
  assert.equal(track.samples.length, 2);
  assert.equal(track.samples[0].x, 31.25);
  assert.equal(track.samples.at(-1).x, 37.5);
  raw.frames[2] = encodeSubjectFrame(matte(7));
  assert.throws(() => motionFromSubject(raw, clip, 640, 360), /跟踪|轨迹/);
});

test('成片改写倒放、平移、裁切、缩放、旋转后，AI 跟踪继承输出时钟与动态尺寸', async () => {
  const { bindMotion } = await import('@/domain/visualIntelligence');
  const timeline = project();
  const analysis = {
    clipId: 's',
    kind: 'track',
    width: 640,
    height: 360,
    box: { width: 14, height: 21 },
    samples: [
      { frame: 0, x: 30, y: 40, confidence: 0.95, width: 12, height: 18 },
      { frame: 3, x: 55, y: 60, confidence: 0.85, width: 26, height: 31 },
    ],
  };
  for (const fx of [
    { reverse: true },
    { scale: 150, x: 20, y: -15, rotation: 12 },
    { fit: 'cover', scale: 120, x: 15, rotation: -7 },
    {
      keyframes: {
        opacity: [
          { frame: 0, value: 40 },
          { frame: 3, value: 100 },
        ],
      },
    },
    { motion: 'in', scale: 160, motionLength: 4 },
  ]) {
    const raw = structuredClone(timeline);
    raw.width = 640;
    raw.height = 360;
    raw.clips[0].effects = fx;
    const next = bindMotion(raw, analysis, { kind: 'blur', strength: 40 });
    const mask = next.clips[0].effects.regionMask;
    assert.ok(mask.keyframes.length >= 2 && mask.keyframes.length <= 4);
    assert.equal(mask.keyframes.at(-1).frame, 3);
    assert.ok(mask.points.every((p) => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100));
    assert.ok(!raw.clips[0].effects.regionMask);
    if (fx.reverse) {
      assert.equal(mask.points[0].x, 42);
      assert.equal(mask.keyframes.at(-1).points[0].x, 24);
    }
    if (fx.motion) {
      assert.equal(mask.points[0].x, 24);
      assert.ok(Math.abs(mask.keyframes.at(-1).points[0].x - 37.2) < 1e-4);
    }
  }
});

test('智能构图的源帧只能沿用同一素材，替换或跨标签重连需先移除旧构图', async () => {
  const { replaceClip } = await import('@/pages/smartEdit/lib/clipOperations');
  const { relinkLibraryAsset } = await import('@/lib/editorMedia');
  const timeline = project();
  timeline.clips[0].effects = { reframe: { points: [{ frame: 12, x: 0.51, y: 0.32 }] } };
  const original = { asset_id: 'first', kind: 'video', duration: 30, name: 'source', path: '/source.mov' };
  const other = { ...original, asset_id: 'another', path: '/replacement.mov' };
  const assets = { lib_clip: original, other };
  assert.throws(() => replaceClip({ timeline, assets }, 's', 'other'), /构图/);
  const book = {
    activeId: 'main',
    tabs: [
      { id: 'main', name: '主时间线' },
      { id: 'alt', name: '竖屏', draft: { timeline } },
    ],
  };
  assert.throws(() => relinkLibraryAsset(assets, 'lib_clip', other, emptyTimeline(), book), /构图/);
  assert.equal(
    relinkLibraryAsset(assets, 'lib_clip', { ...original, path: '/moved.mov' }, timeline).lib_clip.path,
    '/moved.mov'
  );
});
