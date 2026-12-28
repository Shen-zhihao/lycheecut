// 合成时间线验证旧时码、半秒叠化和两种安全恢复路径。
import assert from 'node:assert/strict';
import test from 'node:test';
import { clipTiming, transitionPatch, transitionRange } from './index.ts';

function clock(speed = 1, sourceDuration = 100) {
  return {
    sourceDuration,
    duration: sourceDuration / speed,
    toSource: (seconds) => Math.min(sourceDuration, Math.max(0, seconds * speed)),
    toOutput: (seconds) => Math.min(sourceDuration, Math.max(0, seconds)) / speed,
    at: () => ({ speed }),
  };
}
const asset = { kind: 'video', duration: 15 };
const previous = {
  id: 'previous',
  track: 'v1',
  asset: 'a',
  start: 0,
  in: 0,
  duration: 60,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const clip = { ...previous, id: 'selected', start: 60, in: 20, duration: 90 };
const next = { ...previous, id: 'next', start: 150 };
const other = { ...previous, id: 'other', track: 'v2', start: 59 };
function range(
  current = clip,
  mode = 'extend',
  clips = [next, current, other, previous],
  media = asset,
  map = clock()
) {
  return transitionRange({ clips, fps: 30 }, current, map, media, mode);
}

test('时码依据全局变速换算，素材起点不变，拖长片尾按最后速度外推', () => {
  const timing = clipTiming({ ...clip, fade_in: 12, fade_out: 24 }, clock(2, 5), asset);
  assert.equal(timing.values.start, 1);
  assert.equal(timing.values.duration, 1.5);
  assert.equal(timing.values.in, 20 / 30);
  assert.ok(Math.abs(timing.values.fade_in - 0.2) < 1e-9);
  assert.ok(Math.abs(timing.values.fade_out - 0.4) < 1e-9);
  assert.deepEqual(timing.change('start', 3), { start: 180 });
  assert.deepEqual(timing.change('in', 1), { in: 30 });
  assert.deepEqual(timing.change('duration', 2), { duration: 120 });
  assert.deepEqual(timing.change('fade_out', 0.5), { fade_out: 30 });
  assert.deepEqual(timing.change('fade_in', 0.5), { fade_in: 30 });
});
test('拒绝非数字、过长淡变、越过片尾的定格、超出素材与一小时边界的时码', () => {
  const timing = clipTiming({ ...clip, fade_out: 5 }, clock(), asset);
  for (const [key, value] of [
    ['start', NaN],
    ['start', -1],
    ['start', 3600],
    ['duration', 0],
    ['in', 16],
    ['fade_in', 3],
    ['fade_out', 10],
  ]) {
    assert.throws(() => timing.change(key, value), /时间范围/);
  }
  assert.throws(
    () => clipTiming({ ...clip, effects: { freeze: 30 } }, clock(), asset).change('duration', 1),
    /定格/
  );
  assert.throws(
    () =>
      clipTiming({ ...clip, effects: { audioIn: 25, audioOut: 10 } }, clock(), asset).change('duration', 1),
    /声音/
  );
  assert.deepEqual(clipTiming(clip, clock(), { kind: 'image' }).change('duration', 10), { duration: 300 });
});

test('原有平移模式按输出半秒和两段各半取小值，显式更新或恢复只写入当前段', () => {
  const source = { ...clip, in: 0 };
  const clips = [next, source, other, previous];
  const before = structuredClone(clips);
  const plan = range(source, 'move', clips);
  assert.equal(plan.initial, 15);
  assert.equal(range(source, 'move', clips, asset, clock(2)).initial, 30);
  assert.equal(range({ ...source, duration: 8 }, 'move').initial, 4);
  const patch = transitionPatch(plan, plan.initial, 'dissolve');
  assert.deepEqual(patch, { timing: { start: 45, fade_in: 15 }, effects: { transition: 'dissolve' } });
  const applied = { ...source, ...patch.timing };
  const edit = range(applied, 'move');
  assert.deepEqual(transitionPatch(edit, 20, 'wipe').timing, { start: 40, fade_in: 20 });
  assert.deepEqual(transitionPatch(edit, 0).timing, { start: 60, fade_in: 0 });
  assert.deepEqual(clips, before);
});
test('默认延伸模式与拖拽一致，保留素材末帧、时间线片尾和定格画面', () => {
  const current = { ...clip, effects: { freeze: 0 } };
  const plan = range(current);
  assert.equal(plan.maximum, 20);
  const patch = transitionPatch(plan, 20, 'black');
  assert.deepEqual(patch.timing, { start: 40, in: 0, duration: 110, fade_in: 20 });
  assert.deepEqual(patch.effects, { transition: 'black', freeze: 20 });
  const applied = { ...current, ...patch.timing, effects: patch.effects };
  const updated = range(applied);
  assert.deepEqual(transitionPatch(updated, 10, 'wipe').timing, {
    start: 50,
    in: 10,
    duration: 100,
    fade_in: 10,
  });
  const restore = transitionPatch(updated, 0);
  assert.deepEqual(restore.timing, { start: 60, in: 20, duration: 90, fade_in: 0 });
  assert.deepEqual(restore.effects, { transition: undefined, freeze: 0 });
  assert.throws(() => transitionPatch(plan, 21, 'wipe'), /余量/);
  assert.throws(() => transitionPatch(plan, 0), /余量/);
  assert.equal(range({ ...clip, in: 0 }).maximum, 0);
});
test('图片不耗费前帧，倒放取素材尾部余量', () => {
  const still = { ...clip, in: 0 };
  const photo = range(still, 'extend', [previous, still], { kind: 'image' });
  assert.equal(photo.maximum, 59);
  assert.deepEqual(transitionPatch(photo, 18, 'wipe').timing, { start: 42, fade_in: 18, duration: 108 });
  const reverse = { ...clip, in: 25, effects: { reverse: true } };
  const backwards = range(reverse, 'extend', [previous, reverse], { kind: 'video', duration: 4 });
  assert.equal(backwards.maximum, 5);
  assert.deepEqual(transitionPatch(backwards, 5, 'wipe').timing, { start: 55, fade_in: 5, duration: 95 });
});
test('不跨过空隙或其他轨道，不把独立淡入误认为真实转场', () => {
  assert.match(range(clip, 'move', [other, clip]).problem, /同轨/);
  assert.match(range({ ...clip, start: 63 }, 'move').problem, /相隔 3 帧/);
  assert.match(range({ ...clip, fade_in: 5 }).problem, /独立淡入/);
  assert.match(range({ ...clip, start: 58, fade_in: 3 }).problem, /不一致/);
});
test('前方叠化、画面和声音淡出都会限制平移量，拒绝越界帧及错误恢复', () => {
  const earlier = { ...previous, id: 'first', duration: 54 };
  const middle = { ...previous, start: 50, duration: 10, fade_in: 4 };
  const plan = range(clip, 'move', [clip, earlier, middle]);
  assert.equal(plan.maximum, 6);
  assert.equal(range({ ...clip, fade_out: 88 }, 'move').maximum, 2);
  assert.equal(range({ ...clip, effects: { audioOut: 87 } }, 'move').maximum, 3);
  for (const frames of [-1, 0, 7, 1.5, Infinity, NaN])
    assert.throws(() => transitionPatch(plan, frames, 'black'));
  assert.throws(() => transitionPatch(plan, 4), /样式/);
});
test('恢复不挤占后段，尾部已有转场时仅允许换样式或保持片尾的调整', () => {
  const current = { ...clip, start: 50, fade_in: 10 };
  const crowded = range(current, 'move', [previous, current, { ...next, start: 144 }]);
  assert.equal(crowded.minimum, 6);
  assert.throws(() => transitionPatch(crowded, 0), /余量/);
  assert.throws(() => transitionPatch(crowded, 5, 'wipe'), /余量/);
  const clips = [previous, current, { ...next, start: 134, fade_in: 6 }];
  const fixed = range(current, 'move', clips);
  assert.deepEqual([fixed.minimum, fixed.maximum], [10, 10]);
  assert.deepEqual(transitionPatch(fixed, 10, 'wipe').timing, { start: 50, fade_in: 10 });
  assert.throws(() => transitionPatch(fixed, 11, 'dissolve'));
  assert.deepEqual(transitionPatch(range(current, 'extend', clips), 0).timing, {
    start: 60,
    in: 30,
    duration: 80,
    fade_in: 0,
  });
});
test('收回片头时保护独立声音淡变、定格帧和时间线上限', () => {
  const current = { ...clip, start: 50, fade_in: 10, effects: { freeze: 2, audioIn: 80, audioOut: 6 } };
  assert.equal(range(current).minimum, 8);
  assert.throws(() => transitionPatch(range(current), 0), /余量/);
  const tail = { ...clip, start: 107910, fade_in: 10 };
  assert.equal(range(tail, 'move', [{ ...previous, start: 107860 }, tail]).minimum, 10);
});

test('单帧不能发起转场，两段转场首尾相接时不能恢复到同一起始帧', () => {
  assert.match(range({ ...clip, duration: 1 }).problem, /过短/);
  const current = { ...clip, start: 59, fade_in: 1, duration: 2 };
  const adjacent = range(current, 'extend', [previous, current, { ...next, start: 60, fade_in: 1 }]);
  assert.equal(adjacent.minimum, 1);
  assert.throws(() => transitionPatch(adjacent, 0), /余量/);
});
