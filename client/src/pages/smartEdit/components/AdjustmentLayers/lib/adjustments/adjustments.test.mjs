// 以源帧验证调整图层的区间、写入和显示，不读写真实工程。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adjustmentBars,
  adjustmentProblem,
  affectedClips,
  applyAdjustment,
  layerEnabled,
  newAdjustment,
  outputRange,
  setLayerEnabled,
} from './index.ts';

function project() {
  return {
    version: 1,
    fps: 30,
    tracks: [
      { id: 'v1', kind: 'video' },
      { id: 'v2', kind: 'video', locked: true },
      { id: 'a1', kind: 'audio' },
    ],
    clips: [
      { id: 'first', track: 'v1', start: 0, duration: 75, sourceDuration: 150 },
      { id: 'last', track: 'v2', start: 120, duration: 30, sourceDuration: 15 },
      { id: 'audio', track: 'a1', start: 0, duration: 180 },
    ],
    markers: [{ id: 'keep', frame: 15 }],
  };
}

test('完整入出点优先，选段按轨道占时合并，未选择从请求帧开始', () => {
  const timeline = project();
  const range = (selected, frame = 40) => {
    const draft = newAdjustment(timeline, selected, frame);
    return draft && [draft.start, draft.duration];
  };
  assert.deepEqual(range([]), [40, 140]);
  assert.deepEqual(range(['first']), [0, 75]);
  assert.deepEqual(range(['last', 'first']), [0, 150]);
  timeline.inFrame = 37;
  assert.deepEqual(range(['last']), [120, 30]);
  timeline.outFrame = 38;
  assert.deepEqual(range(['first']), [37, 1]);
  assert.equal(timeline.adjustments, undefined);
});

test('新建与修改都校验源帧边界、名称和六项调色参数', () => {
  const timeline = project();
  const draft = newAdjustment(timeline, [], 179);
  const issue = (change) => adjustmentProblem(timeline, { ...draft, ...change });
  assert.equal(draft.duration, 1);
  assert.equal(issue({}), '');
  assert.equal(issue({ name: '🎬'.repeat(80) }), '');
  assert.ok(issue({ name: '🎬'.repeat(81) }));
  for (const invalid of [-1, 0.5, 180, NaN]) assert.ok(issue({ start: invalid }));
  for (const invalid of [-1, 0, 1.5, 2, Infinity]) assert.ok(issue({ duration: invalid }));
  for (const name of ['  ', '两行\n名称', '层'.repeat(81)]) assert.ok(issue({ name }));
  for (const [key, min, max] of [
    ['exposure', -2, 2],
    ['contrast', -100, 100],
    ['saturation', -100, 100],
    ['temperature', -100, 100],
    ['tint', -100, 100],
    ['grain', 0, 100],
  ]) {
    for (const value of [min, max, 0]) assert.equal(issue({ effects: { [key]: value } }), '');
    for (const value of [NaN, -Infinity, min - 0.01, max + 0.01, '0', null])
      assert.ok(issue({ effects: { [key]: value } }), key);
  }
  assert.equal(newAdjustment({ ...timeline, clips: [] }, [], 0), undefined);
  assert.equal(newAdjustment(timeline, [], 180), undefined);
});

test('图层编辑、启停与删除都是单次不可变操作，保留顺序和其他工程内容', () => {
  const timeline = project();
  const draft = newAdjustment(timeline, [], 12);
  draft.effects = { exposure: -1.2, grain: 24 };
  const one = applyAdjustment(timeline, { kind: 'save', draft });
  assert.equal(timeline.adjustments, undefined);
  assert.equal(one.clips, timeline.clips);
  assert.equal(one.tracks, timeline.tracks);
  assert.equal(one.markers, timeline.markers);
  const original = one.adjustments[0];
  assert.equal(applyAdjustment(one, { kind: 'save', original, draft }), one);
  const two = applyAdjustment(one, { kind: 'save', draft: newAdjustment(one, [], 12) });
  const updated = applyAdjustment(two, {
    kind: 'save',
    original,
    draft: { ...original, name: '  室外  ', start: 50, duration: 60, disabled: true },
  });
  assert.deepEqual(updated.adjustments[0], {
    ...original,
    name: '室外',
    start: 50,
    duration: 60,
    disabled: true,
  });
  assert.equal(updated.adjustments[1], two.adjustments[1]);
  assert.equal(original.disabled, undefined);
  assert.equal(original.start, 12);
  assert.throws(() => applyAdjustment(updated, { kind: 'remove', original }), /变化/);
  const remaining = applyAdjustment(updated, { kind: 'remove', original: updated.adjustments[0] });
  assert.deepEqual(remaining.adjustments, [two.adjustments[1]]);
  assert.deepEqual(
    applyAdjustment(remaining, { kind: 'remove', original: remaining.adjustments[0] }),
    timeline
  );
});

test('第八层仍可编辑，第九层和非法草稿都不得写入', () => {
  let timeline = project();
  for (let i = 0; i < 8; i++) {
    const draft = newAdjustment(timeline, [], 0);
    timeline = applyAdjustment(timeline, { kind: 'save', draft });
  }
  assert.equal(new Set(timeline.adjustments.map((layer) => layer.id)).size, 8);
  assert.equal(new Set(timeline.adjustments.map((layer) => layer.name)).size, 8);
  const original = timeline.adjustments[7];
  const draft = { ...original, effects: { tint: 20 } };
  assert.throws(() => applyAdjustment(timeline, { kind: 'save', draft }), /8/);
  assert.throws(
    () =>
      applyAdjustment(timeline, {
        kind: 'save',
        original,
        draft: { ...draft, duration: 181 },
      }),
    /时长/
  );
  const edited = applyAdjustment(timeline, { kind: 'save', original, draft });
  assert.equal(edited.adjustments[7].effects.tint, 20);
  assert.deepEqual(original.effects, {});
});

test('非线性变速按两端独立换算，交叠图层分行，首尾相接复用同一行', () => {
  const timeline = project();
  const make = (id, start, duration) => ({ id, name: id, start, duration, effects: {} });
  timeline.adjustments = [
    make('后段', 90, 60),
    make('前段', 30, 60),
    { ...make('叠加', 60, 60), disabled: true },
    make('结尾', 150, 1),
  ];
  const map = { toOutput: (seconds) => (seconds < 2 ? seconds : 2 + (seconds - 2) / 2) };
  const bars = adjustmentBars(timeline, map, 100);
  assert.deepEqual(
    bars.map(({ layer, left, width, row }) => [layer.id, left, width, row]),
    [
      ['前段', 100, 150, 0],
      ['叠加', 200, 100, 1],
      ['后段', 250, 100, 0],
      ['结尾', 350, 3, 0],
    ]
  );
  assert.equal(timeline.adjustments[0].id, '后段');
});

test('影响提示按轨道占时统计可见画面，排除音轨、隐藏轨、禁用片段及相接边界', () => {
  const timeline = project();
  const count = (start, duration) => affectedClips(timeline, { start, duration });
  assert.equal(count(75, 45), 0);
  assert.equal(count(74, 47), 2);
  timeline.tracks[0].hidden = true;
  assert.equal(count(0, 180), 1);
  timeline.clips[1].disabled = true;
  assert.equal(count(0, 180), 0);
});

test('已停用效果也能重新启用，修改图层不清除原有调色预设', () => {
  const original = {
    id: 'layer',
    name: '已有调色',
    start: 10,
    duration: 2,
    effects: { disabled: true, look: 'warm', intensity: 50, grain: 5 },
  };
  const timeline = { ...project(), adjustments: [original] };
  assert.equal(layerEnabled(original), false);
  const draft = setLayerEnabled(original, true);
  const next = applyAdjustment(timeline, { kind: 'save', original, draft });
  assert.equal(layerEnabled(next.adjustments[0]), true);
  assert.deepEqual(next.adjustments[0].effects, { look: 'warm', intensity: 50, grain: 5 });
  assert.equal(original.effects.disabled, true);
});

test('输出帧按区间两端分别舍入，变速后不足一帧时不虚报影响', () => {
  const map = { toOutput: (seconds) => seconds / 4 };
  assert.deepEqual(outputRange({ start: 0, duration: 1 }, map), { start: 0, end: 0 });
  assert.deepEqual(outputRange({ start: 4, duration: 6 }, map), { start: 1, end: 3 });
});
