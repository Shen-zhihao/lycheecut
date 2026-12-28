// 时间线右键位置、选区和分割边界回归测试。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyTimeline, splitProblem, splitClip } from '../../packages/editor-core/src/timeline.ts';
import { createTimeMap, extendedSource } from '../../packages/renderer/runtime/automation.js';
import {
  contextPosition,
  selectionFor,
  adjacentGap,
  hitPart,
} from '../src/pages/smartEdit/lib/contextTarget/index.ts';
const clip = {
  id: 'one',
  start: 0,
  in: 0,
  duration: 90,
  track: 'v1',
  asset: 'asset_1',
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const second = { ...clip, id: 'two', start: 120 };
const t = { ...emptyTimeline(), clips: [clip, second] };
test('右击滚动与缩放后的显示位置按变速映射回源帧，互不依赖播放头', () => {
  const map = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] }, 10);
  assert.deepEqual(
    contextPosition(650, 0, 100, (time) => extendedSource(map, time)),
    { frame: 390, outputFrame: 195 }
  );
  assert.deepEqual(
    contextPosition(200, -150, 100, (time) => extendedSource(map, time)),
    { frame: 210, outputFrame: 105 }
  );
  assert.deepEqual(
    contextPosition(80, 120, 100, (time) => extendedSource(map, time)),
    { frame: 0, outputFrame: 0 }
  );
  assert.deepEqual(
    contextPosition(650, -50, 200, (time) => extendedSource(map, time)),
    { frame: 210, outputFrame: 105 }
  );
});
test('边缘、淡变、增益与真实转场的命中优先于片段', () => {
  assert.equal(hitPart('fadeIn', 1, 90, 0), 'fadeIn');
  assert.equal(hitPart('gain', 70, 100, 0), 'gain');
  assert.equal(hitPart(undefined, 1, 100, 20), 'in');
  assert.equal(hitPart(undefined, 14, 100, 20), 'transition');
  assert.equal(hitPart(undefined, 99, 100, 0), 'out');
  assert.equal(hitPart(undefined, 50, 100, 0), undefined);
});
test('间隙限真实段间或片头，不误把尾部和重叠内容当作可闭合空隙', () => {
  assert.deepEqual(adjacentGap(t.clips, 'v1', 98), { nextId: 'two', start: 90, end: 120 });
  assert.equal(adjacentGap(t.clips, 'v1', 210), undefined);
  assert.equal(adjacentGap(t.clips, 'v1', 120), undefined);
  assert.equal(adjacentGap(t.clips, 'a1', 84), undefined);
  assert.equal(adjacentGap([second, clip], 'v1', 89), undefined);
});
test('右键组内保持多选，组外换选；Shift 连选同轨，Cmd/Ctrl 切换', () => {
  const clips = [...t.clips, { ...second, id: 'three', start: 220 }, { ...clip, id: 'music', track: 'a1' }];
  const ids = ['one', 'two'];
  assert.deepEqual(selectionFor(clips, ids, 'two', 'context'), ids);
  assert.deepEqual(selectionFor(clips, ids, 'music', 'context'), ['music']);
  assert.deepEqual(selectionFor(clips, ids, 'one', 'toggle'), ['two']);
  assert.deepEqual(selectionFor(clips, ['one'], 'three', 'range'), ['one', 'two', 'three']);
  assert.deepEqual(selectionFor(clips, ['missing'], 'one', 'context'), ['one']);
});
test('点击位置和播放头分别校验，锁定、首尾、叠化区均不可下刀', () => {
  assert.ok(splitProblem(t, 'one', 0));
  assert.ok(splitProblem(t, 'one', 90));
  assert.equal(splitProblem(t, 'one', 33), '');
  assert.equal(splitClip(t, 'one', 33).clips[0].duration, 33);
  const cross = { ...t, clips: [clip, { ...second, start: 80, fade_in: 10 }] };
  assert.ok(splitProblem(cross, 'one', 82));
  assert.throws(() => splitClip(cross, 'one', 82));
  assert.ok(splitProblem({ ...t, tracks: t.tracks.map((r) => ({ ...r, locked: true })) }, 'one', 45));
});
test('独立声音淡变不能被分割截短，刚好落在淡变边界允许分割', () => {
  const timeline = { ...t, clips: [{ ...clip, effects: { audioIn: 40, audioOut: 33 } }] };
  for (const frame of [15, 39, 58, 82]) {
    assert.match(splitProblem(timeline, 'one', frame), /淡变/);
    assert.throws(() => splitClip(timeline, 'one', frame), /淡变/);
  }
  for (const frame of [40, 57]) {
    const result = splitClip(timeline, 'one', frame);
    assert.deepEqual(
      result.clips.map((item) => [item.effects.audioIn, item.effects.audioOut]),
      [
        [40, 0],
        [0, 33],
      ]
    );
  }
});
