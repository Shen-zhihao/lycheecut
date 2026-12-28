// 在内存工程里验证镜头顺序、取材时码、素材去重和搜索后仍可用的跳转标识。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL(name.slice(2) + (name.endsWith('.ts') ? '' : '/index.ts'), source).href,
    };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');
const { createTimeMap } = await import('@/pages/smartEdit/lib/timelineInteraction/runtime.ts');
const { railItems, filterRailItems } = await import('./lib/railItems/index.ts');

function scene(id, asset, start, changes = {}) {
  return {
    id,
    asset,
    track: 'v1',
    start,
    duration: 60,
    in: 15,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
    ...changes,
  };
}
const movie = { asset_id: 'one', name: '序章.mp4', kind: 'video', duration: 20, path: '/sample' };
const still = {
  asset_id: 'two',
  name: '非常长的静帧名称'.repeat(10) + '.PNG',
  kind: 'image',
  path: '/frame',
};
const sound = { asset_id: 'three', name: '对白.wav', kind: 'audio', duration: 12, path: '/voice' };

test('保留第一个可见视频轨的所有切片，忽略隐藏轨和音轨，按映射后的实际播放时长显示', () => {
  const timeline = emptyTimeline();
  timeline.tracks.unshift({ ...timeline.tracks[1], id: 'hidden', hidden: true });
  timeline.clips = [
    scene('end', 'a', 90, { in: 90, sourceDuration: 120 }),
    scene('start', 'a', 0),
    scene('cover', 'b', 0, { track: 'hidden' }),
    scene('voice', 'c', 0, { track: 'a1' }),
  ];
  const assets = { a: movie, b: still, c: sound, lib_1: { ...movie }, lib_2: { ...still } };
  const original = structuredClone({ timeline, assets });
  const map = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] }, 5);
  const { shots, sources } = railItems(timeline, assets, map);
  assert.deepEqual(
    shots.map((item) => [item.id, item.number, item.start, item.end, item.frames]),
    [
      ['start', '01', 0, 1, 30],
      ['end', '02', 1.5, 2.5, 30],
    ]
  );
  assert.equal(shots[1].offset, 3);
  assert.equal(shots[1].timeMap, map);
  assert.equal(shots[1].clip, timeline.clips[0]);
  assert.deepEqual(
    sources.map((item) => item.name),
    [still.name, sound.name]
  );
  assert.deepEqual({ timeline, assets }, original);
});

test('搜索保留原镜头序号和完整文件名，可按类型、离线状态、序号或不区分大小写的名称过滤', () => {
  const timeline = emptyTimeline();
  timeline.clips = [
    scene('a', 'a', 0),
    scene('b', 'b', 60),
    scene('lost', 'none', 120),
    scene('off', 'off', 180, { disabled: true }),
  ];
  const assets = {
    a: movie,
    b: still,
    off: { ...movie, name: '尾声.mov', asset_id: 'other', missing: true },
  };
  const { shots } = railItems(timeline, assets, createTimeMap(undefined, 8));
  assert.equal(filterRailItems(shots, '  .ｐｎｇ  ')[0].name, still.name);
  assert.equal(filterRailItems(shots, '图片')[0].number, '02');
  assert.equal(filterRailItems(shots, '镜头 04')[0].id, 'off');
  assert.deepEqual(
    filterRailItems(shots, '镜头4').map((item) => item.id),
    ['off']
  );
  assert.deepEqual(
    filterRailItems(shots, '离线').map((item) => item.id),
    ['lost', 'off']
  );
  assert.equal(filterRailItems(shots, '禁用')[0].id, 'off');
  assert.equal(filterRailItems(shots, '不在列表中').length, 0);
  assert.equal(filterRailItems(shots, '   ').length, 4);
});

test('空工程不生成占位镜头，未上轨的图片和音频不套用时间线播放时长', () => {
  const map = createTimeMap(undefined, 0);
  const timeline = emptyTimeline();
  assert.deepEqual(railItems(timeline, {}, map), { shots: [], sources: [] });
  const { shots, sources } = railItems(timeline, { picture: still, audio: sound }, map);
  assert.deepEqual(shots, []);
  assert.deepEqual(
    sources.map((item) => [item.name, item.frames]),
    [
      [still.name, 0],
      [sound.name, 360],
    ]
  );
});
