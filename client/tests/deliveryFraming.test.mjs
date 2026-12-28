// 用内存时间线核对取景几何、变速区间和渲染器实际接收的导出参数。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const path = name.startsWith('@/packages/') ? '../../' + name.slice(2) : '../src/' + name.slice(2);
    return next(
      new URL(/\.(ts|cjs|js)$/.test(name) ? path : path + '/index.ts', import.meta.url).href,
      context
    );
  },
});
after(() => hooks.deregister());

const { dragOffset, originalDelivery, planDelivery } = await import('@/domain/delivery');
const { emptyTimeline } = await import('@/domain/timeline');
const { loopFrames, setRangePoint } = await import('@/pages/smartEdit/lib/timelineInteraction');
const { deliverySizes, loudnessTargets } = await import(
  '@/pages/smartEdit/components/DeliveryControls/data/deliveryPresets.ts'
);
const { deliveryFilters } = await import('@/packages/renderer/delivery.cjs');
const { timelineProjection } = await import('@/packages/renderer/timeline.cjs');

const wide = { width: 1920, height: 1080 };
const tall = { width: 1080, height: 1920 };
const timeline = {
  ...emptyTimeline(),
  ...wide,
  clips: [
    {
      id: 'shot',
      asset: 'main',
      track: 'v1',
      start: 0,
      in: 0,
      duration: 180,
      volume_db: 0,
      fade_in: 0,
      fade_out: 0,
    },
  ],
};
const assets = { main: { kind: 'video', duration: 6 } };
const fast = { automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } };

test('原样导出和覆盖全片的 I/O 不附加参数，选区、原画幅和工程内容保持不变', () => {
  const marked = setRangePoint(setRangePoint(timeline, 'in', 0), 'out', 179);
  const before = structuredClone(marked);
  const { map, total } = timelineProjection(marked, assets, fast);
  const range = loopFrames(marked, map);
  for (const options of [originalDelivery, { ...originalDelivery, rangeOnly: true, size: wide }]) {
    const result = planDelivery(marked, map.duration, range, options);
    assert.equal(result.value, undefined);
    assert.equal(result.problem, '');
    assert.deepEqual(result.frames, { start: 0, end: total });
  }
  planDelivery(marked, map.duration, range, { size: tall, offset: 0.8, rangeOnly: true, loudness: -23 });
  assert.deepEqual(marked, before);
});

test('横转竖居中，拖动按可移动宽度计算，两端与渲染器的 0 和 1 对齐', () => {
  const portrait = (offset) =>
    planDelivery(timeline, 6, undefined, { ...originalDelivery, size: tall, offset });
  const center = portrait(0.5);
  const width = 81 / 256;
  assert.deepEqual(center.crop, { width, height: 1, left: (1 - width) / 2, top: 0 });
  assert.deepEqual(center.value, { ...tall, x: 0.5, y: 0.5, start: 0, end: 180 });
  const travel = (1 - width) * 512;
  assert.equal(dragOffset(0.5, travel / 4, travel), 0.75);
  assert.equal(dragOffset(0.5, 1, 0), 0.5);
  const left = portrait(dragOffset(0.5, -1000, travel));
  const right = portrait(dragOffset(0.5, 1000, travel));
  assert.equal(left.crop.left, 0);
  assert.equal(left.value.x, 0);
  assert.equal(right.crop.left + right.crop.width, 1);
  assert.equal(right.value.x, 1);
  assert.equal(right.value.y, 0.5);
});

test('竖转横只允许上下取景，同宽高比变更分辨率无需裁切', () => {
  const source = { ...timeline, ...tall };
  const result = planDelivery(source, 6, undefined, { size: wide, offset: 1, rangeOnly: false });
  assert.deepEqual(result.crop, { width: 1, height: 81 / 256, left: 0, top: 1 - 81 / 256 });
  assert.deepEqual(result.value, { ...wide, x: 0.5, y: 1, start: 0, end: 180 });
  const upscaled = planDelivery(timeline, 6, undefined, {
    ...originalDelivery,
    size: { width: 3840, height: 2160 },
  });
  assert.deepEqual(upscaled.crop, { width: 1, height: 1, top: 0, left: 0 });
  assert.equal(upscaled.value.width, 3840);
});

test('双倍速度下源帧 30 到 119 映成输出 [15, 60)，音频右端也不重复一帧', () => {
  const marked = setRangePoint(setRangePoint(timeline, 'in', 30), 'out', 119);
  const { map, total } = timelineProjection(marked, assets, fast);
  const { value } = planDelivery(marked, map.duration, loopFrames(marked, map), {
    rangeOnly: true,
    size: tall,
    offset: 0.25,
    loudness: -16,
  });
  assert.deepEqual(value, { ...tall, x: 0.25, y: 0.5, start: 15, end: 60, loudness: -16 });
  const filters = deliveryFilters(value, total);
  assert.ok(filters.video.includes('crop=1080:1920:(iw-ow)*0.25:(ih-oh)*0.5:exact=1'));
  assert.equal(filters.audio[0], 'atrim=start_sample=24000:end_sample=96000');
  assert.equal(filters.audio.at(-1), 'atrim=end_sample=72000');
  assert.ok(filters.audio.some((filter) => filter.startsWith('loudnorm=I=-16:')));
});

test('变速后只标最后一帧也能导出，清除选区或空工程不能静默导出全片', () => {
  const marked = setRangePoint(setRangePoint(timeline, 'in', 179), 'out', 179);
  const { map, total } = timelineProjection(marked, assets, fast);
  const options = { ...originalDelivery, rangeOnly: true };
  const single = planDelivery(marked, map.duration, loopFrames(marked, map), options);
  assert.deepEqual(single.frames, { start: total - 1, end: total });
  deliveryFilters(single.value, total);
  for (const range of [
    undefined,
    { start: 5, end: 5 },
    { start: 1.5, end: 9 },
    { start: 0, end: total + 1 },
  ]) {
    const invalid = planDelivery(marked, map.duration, range, options);
    assert.equal(invalid.value, undefined);
    assert.match(invalid.problem, /入点/);
  }
  assert.match(planDelivery(timeline, 0, undefined, originalDelivery).problem, /片段/);
});

test('无效画幅和越界取景不能生成渲染请求', () => {
  for (const changes of [
    { size: { width: 1079, height: 1920 } },
    { size: { width: 4200, height: 1080 } },
    { offset: NaN },
    { offset: -0.1 },
    { offset: 1.1 },
  ]) {
    const result = planDelivery(timeline, 6, undefined, { ...originalDelivery, size: tall, ...changes });
    assert.equal(result.value, undefined);
    assert.match(result.problem, /画幅/);
  }
});

test('全部画幅和响度预设符合渲染契约，单设响度也触发交付处理', () => {
  assert.deepEqual(
    loudnessTargets.map((item) => item.value),
    [-14, -16, -23]
  );
  for (const size of [undefined, ...deliverySizes]) {
    for (const loudness of [undefined, ...loudnessTargets.map((item) => item.value)]) {
      const { value, problem } = planDelivery(timeline, 6, undefined, {
        ...originalDelivery,
        size,
        loudness,
      });
      assert.equal(problem, '');
      if ((!size || (size.width === wide.width && size.height === wide.height)) && loudness === undefined) {
        assert.equal(value, undefined);
        continue;
      }
      const { audio } = deliveryFilters(value, 180);
      assert.equal(
        audio.some((filter) => filter.startsWith('loudnorm=')),
        loudness !== undefined
      );
      assert.equal(value.loudness, loudness);
    }
  }
});
