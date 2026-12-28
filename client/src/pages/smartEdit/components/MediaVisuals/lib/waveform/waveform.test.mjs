// 用合成峰值与真实时间投影核对波形的局部坐标、静音边界和增益。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const root = import.meta.url.split('/pages/smartEdit/')[0] + '/';
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const suffix = name.endsWith('/runtime') ? '.ts' : '/index.ts';
    return next(new URL(name.slice(2) + suffix, root).href, context);
  },
});
const { waveformPath } = await import('./index.ts');
const { clipTimeProjection } = await import('@/domain/multitrack');
const { projectMediaWindow } = await import('@/pages/smartEdit/lib/timelineRows');
const { createTimeMap } = await import('@/pages/smartEdit/lib/timelineInteraction/runtime');
hooks.deregister();

function plot(peaks, width, changes = {}, automation, originalAudio = false, crop = [0, 1]) {
  const clip = { start: 30, duration: 120, in: 15, volume_db: 0, ...changes };
  const timeMap = createTimeMap(automation, 10);
  const item = {
    clip,
    timeMap,
    originalAudio,
    asset: { kind: 'video', duration: 10 },
    start: timeMap.toOutput(clip.start / 30),
    end: timeMap.toOutput((clip.start + clip.duration) / 30),
  };
  const [start, end] = crop.map((value) => item.start + (item.end - item.start) * value);
  const projection = projectMediaWindow(item, 'audio', start, end, clipTimeProjection(clip));
  return waveformPath(peaks, projection, item, width);
}

// 逐段读取实心轮廓，检查控制点不会制造新的振幅极值。
function contour(path) {
  assert.match(path, /^M.*L.*Z$/);
  assert.doesNotMatch(path, /NaN|Infinity/);
  const lower = [],
    upper = [];
  let points = lower;
  for (const [, command, coordinates] of path.matchAll(/([MCHL])([^MCHLZ]+)/g)) {
    const values = coordinates.split(' ').map(Number);
    if (command === 'L') points = upper;
    if (command === 'H') points.push([values[0], points.at(-1)[1]]);
    else {
      if (command === 'C') {
        assert.equal(values[1], points.at(-1)[1]);
        assert.equal(values[3], values[5]);
        assert.ok(Math.abs((points.at(-1)[0] + values[4]) / 2 - values[0]) < 0.0011);
      }
      points.push(values.slice(-2));
    }
  }
  assert.deepEqual(
    lower,
    upper.reverse().map(([x, y]) => [x, Math.abs(y)])
  );
  return lower;
}

test('静音只留中线，短促峰值和完整静音区间保持在原时码', () => {
  for (const samples of [[], [0], [0, 0, 0], [0, NaN], [1, -1]]) assert.equal(plot(samples, 120), '');
  const peaks = Object.freeze([0, 1, 0, 0, 0.4, 0]);
  assert.deepEqual(contour(plot(peaks, 120)), [
    [0, 0],
    [20, 0],
    [30, 100],
    [40, 0],
    [80, 0],
    [90, 40],
    [100, 0],
    [120, 0],
  ]);
  assert.deepEqual(contour(plot([0.5], 1)), [
    [0, 50],
    [0.5, 50],
    [1, 50],
  ]);
});

test('缩小时对同列取峰，放大后仍在同一素材位置，首尾不内缩', () => {
  const peaks = Array(512).fill(0.02);
  peaks[371] = 0.96;
  for (const width of [3, 47, 1024]) {
    const points = contour(plot(peaks, width));
    assert.equal(points[0][0], 0);
    assert.equal(points.at(-1)[0], width);
    assert.ok(points.length <= Math.min(512, width) + 2);
    assert.ok(points.some(([x, y]) => Math.abs(x - (width * 371.5) / 512) < 0.001 && y === 96));
  }
});

test('密集静音中的单个瞬态占据它命中的像素列，不扩散到相邻列', () => {
  const peaks = Array(512).fill(0);
  peaks[175] = 1;
  const points = contour(plot(peaks, 32));
  const transient = points.findIndex(([, height]) => height === 100);
  assert.deepEqual(points[transient - 1], [10, 0]);
  assert.deepEqual(points[transient + 1], [11, 0]);
  assert.ok(Math.abs(points[transient][0] - 175.5 / 16) < 0.001);
});

test('裁剪后的可见窗口保持原边缘，倒放、素材倍率和工程曲线只投影一次', () => {
  const peaks = [0, 1, 0, 0];
  for (const sourceDuration of [60, 240]) {
    for (const reverse of [true, false]) {
      const points = contour(
        plot(peaks, 400, { sourceDuration, effects: { reverse } }, undefined, true, [0.25, 0.75])
      );
      assert.equal(points.find(([, y]) => y === 100)[0], reverse ? 250 : 150);
      assert.equal(points.at(-1)[0], 400);
    }
  }
  const automation = {
    version: 1,
    points: [
      { at: 0, speed: 0.5, gain: 1 },
      { at: 5, speed: 2, gain: 1 },
    ],
  };
  const map = createTimeMap(automation, 10);
  const points = contour(plot(peaks, 500, { effects: { reverse: true, ramp: 'slowMiddle' } }, automation));
  const elapsed = 0.625 - (0.52 * Math.sin(2 * Math.PI * 0.625)) / (2 * Math.PI);
  const expected =
    ((map.toOutput(1 + 4 * elapsed) - map.toOutput(1)) / (map.toOutput(5) - map.toOutput(1))) * 500;
  assert.ok(Math.abs(points.find(([, y]) => y === 100)[0] - expected) < 0.001);
});

test('音量关键帧遵循裁剪偏移、保持和旁路，原声独享全局音量曲线', () => {
  const automation = { version: 1, points: [{ at: 0, speed: 1, gain: 0.5 }] };
  const effects = {
    keyframeOffset: 20,
    keyframes: {
      volume: [
        { frame: 20, value: -20, curve: 'hold' },
        { frame: 80, value: 0 },
      ],
    },
  };
  const peaks = [0.8, 0.8, 0.8, 0.8];
  const heights = (clip, original) =>
    contour(plot(peaks, 400, clip, automation, original))
      .filter(([x]) => x > 0 && x < 400)
      .map(([, y]) => y);
  assert.deepEqual(heights({ effects, volume_db: -40 }, true), [4, 4, 40, 40]);
  assert.deepEqual(heights({ effects, volume_db: -40 }, false), [8, 8, 80, 80]);
  assert.deepEqual(heights({ effects: { ...effects, disabled: true }, volume_db: -20 }, false), [8, 8, 8, 8]);
  assert.equal(plot(peaks, 100, {}, { version: 1, points: [{ at: 0, speed: 1, gain: 0 }] }, true), '');
});
