// 验证嵌套引用的可用范围、源帧拖动和越界修剪，不读写工程。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const root = import.meta.url.split('/pages/smartEdit/')[0];
    const suffix = name.endsWith('/runtime') ? '.ts' : '/index.ts';
    return { shortCircuit: true, url: root + name.slice(1) + suffix };
  },
});
const { createTimeMap } = await import('@/pages/smartEdit/lib/timelineInteraction/runtime');
const { sequenceProblem, dragSequence } = await import('./index.ts');
hooks.deregister();

const source = Object.freeze({ id: 'scene_1', name: '第一幕', frames: 120 });
const clip = Object.freeze({
  id: 'one',
  sourceId: source.id,
  start: 30,
  in: 12,
  duration: 60,
  volumeDb: -2.5,
  muted: true,
  disabled: true,
});
const fast = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] }, 3, 30);

test('拒绝缺失、不可用、非法标识和空白子序列，禁用引用也参与校验', () => {
  assert.ok(sequenceProblem(clip, undefined, 30));
  assert.equal(sequenceProblem(clip, { ...source, problem: '循环引用' }, 30), '循环引用');
  for (const frames of [0, -1, NaN, 10.5]) assert.ok(sequenceProblem(clip, { ...source, frames }, 30));
  for (const id of ['', 'a'.repeat(65), 'a.b']) {
    assert.ok(sequenceProblem({ ...clip, sourceId: id }, { ...source, id }, 30));
  }
  assert.ok(sequenceProblem(clip, { ...source, id: 'another' }, 30));
});

test('区间按整帧校验，子序列和父工程末帧可用，音量可用小数', () => {
  const issue = (patch) => sequenceProblem({ ...clip, ...patch }, source, 30);
  assert.equal(issue({ start: 215999, in: 119, duration: 1, volumeDb: -60 }), '');
  assert.equal(issue({ in: 60, volumeDb: 12 }), '');
  for (const field of ['start', 'in', 'duration']) {
    for (const value of [-1, 0.1, NaN, Infinity]) assert.ok(issue({ [field]: value }));
  }
  for (const volumeDb of [NaN, -60.1, 12.01, Infinity]) assert.ok(issue({ volumeDb }));
  for (const patch of [{ start: 215941 }, { in: 61 }, { duration: 0 }]) assert.ok(issue(patch));
});

test('子序列减速后比工程上限更长时，源区间和父区间分别受限', () => {
  const long = { ...source, frames: 300000 };
  const last = { ...clip, in: 215990, duration: 8 };
  assert.ok(sequenceProblem({ ...last, duration: 11 }, long, 30));
  assert.equal(dragSequence(last, long, 'right', 100, fast, 30, 120).duration, 10);
  const tail = { ...clip, start: 215995, duration: 2 };
  assert.equal(dragSequence(tail, source, 'right', 1000, fast, 30, 120).duration, 5);
});

test('父级两倍速移动和越过尾端的修剪均写源帧，保持音量、开关和原实例不变', () => {
  const drag = (edge, delta) => dragSequence(clip, source, edge, delta, fast, 30, 120);
  assert.deepEqual(drag('move', 120), { ...clip, start: 90 });
  assert.deepEqual(drag('move', -80), { ...clip, start: 0 });
  assert.deepEqual(drag('move', 999999), { ...clip, start: 215940 });
  assert.deepEqual(drag('right', 30), { ...clip, duration: 75 });
  assert.deepEqual(drag('right', 500), { ...clip, duration: 108 });
  assert.deepEqual(drag('right', -500), { ...clip, duration: 1 });
  assert.equal(drag('move', 0), clip);
});

test('左修剪固定父级结束帧和子序列出点，向左最多露出已有源帧', () => {
  const trim = (delta) => dragSequence(clip, source, 'left', delta, fast, 30, 120);
  assert.deepEqual(trim(36), { ...clip, start: 48, in: 30, duration: 42 });
  assert.deepEqual(trim(-100), { ...clip, start: 18, in: 0, duration: 72 });
  assert.deepEqual(trim(150), { ...clip, start: 89, in: 71, duration: 1 });
});

test('子序列缩短后能向内修尾，禁止平移、外拖和写入空区间', () => {
  const short = { ...source, frames: 56 };
  assert.ok(sequenceProblem(clip, short, 30));
  assert.equal(sequenceProblem({ ...clip, duration: 44 }, short, 30), '');
  const trim = (edge, delta) => dragSequence(clip, short, edge, delta, fast, 30, 120);
  assert.deepEqual(trim('right', -12), { ...clip, duration: 44 });
  assert.equal(trim('right', 12), clip);
  assert.equal(trim('move', 40), clip);
  assert.equal(dragSequence(clip, undefined, 'right', -5, fast, 30, 120), clip);
  assert.equal(dragSequence(clip, { ...source, frames: 12 }, 'right', -120, fast, 30, 120), clip);
});
