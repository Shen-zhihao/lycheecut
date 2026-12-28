// 复合片段只折叠显示，编辑原子提交，原素材和内部轨道彼此独立。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return { shortCircuit: true, url: new URL(name.slice(2) + '/index.ts', source).href };
  },
});
after(() => hooks.deregister());
const { emptyTimeline, splitClip, splitProblem } = await import('@/domain/timeline');
const { collectionIds, changeCollection, moveSelection, compounds, chooseMembers } =
  await import('./index.ts');
const { duplicateClips, removeClips, copyClips, pasteClips, joinClips, copyAttributes, pasteAttributes } =
  await import('@/pages/smartEdit/lib/clipOperations');
const make = (id, track, start) => ({
  id,
  track,
  asset: track === 'a1' ? 'voice' : 'shot',
  in: 10,
  start,
  duration: 30,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
});
function project() {
  const timeline = emptyTimeline();
  timeline.tracks.push({ ...timeline.tracks[1], id: 'v2' });
  timeline.clips = [make('a', 'v1', 0), make('b', 'a1', 13), make('c', 'v1', 80)];
  return {
    timeline,
    assets: {
      shot: { path: 'A', asset_id: 'A', duration: 10, kind: 'video', has_audio: true },
      voice: { path: 'B', asset_id: 'B', duration: 10, kind: 'audio', has_audio: true },
    },
    editing: { captions: [] },
  };
}
test('组合和复合片段可逐层打开处理，跨轨切换选择、取消选择与拆分都保留真实成员', () => {
  const { timeline } = project();
  const group = changeCollection(timeline, ['a', 'b'], 'group');
  assert.deepEqual(chooseMembers(group.clips, [], 'b', 'single').sort(), ['a', 'b']);
  assert.deepEqual(chooseMembers(group.clips, ['a', 'b', 'c'], 'a', 'toggle'), ['c']);
  const compound = changeCollection(group, ['a', 'b', 'c'], 'compound', '产品开场');
  const [entry] = compounds(compound);
  assert.deepEqual([entry.name, entry.start, entry.end, entry.ids.length], ['产品开场', 0, 110, 3]);
  assert.equal(collectionIds(compound.clips, ['b']).length, 3);
  assert.deepEqual(collectionIds(compound.clips, ['c'], entry.id), ['c']);
  assert.equal(collectionIds(compound.clips, ['a'], entry.id).length, 2);
  const released = changeCollection(compound, entry.ids, 'unpack');
  assert.equal(released.clips[0].groupId, group.clips[0].groupId);
  assert.equal(released.clips[0].compoundId, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(changeCollection(released, ['b'], 'ungroup'))), timeline);
});
test('多选以相同帧差平移，碰撞或锁定时不产生半次修改', () => {
  const app = project();
  const before = structuredClone(app.timeline);
  const next = moveSelection(app, ['a', 'b'], 'a', 17, 'v2');
  assert.deepEqual(
    next.clips.map((c) => [c.start, c.track]),
    [
      [17, 'v2'],
      [30, 'a1'],
      [80, 'v1'],
    ]
  );
  assert.throws(() => moveSelection(app, ['a', 'b'], 'a', 51), /重叠|占用/);
  assert.throws(() => moveSelection(app, ['a', 'b'], 'a', -1), /起点|范围/);
  assert.deepEqual(app.timeline, before);
  app.timeline.tracks[0].locked = true;
  assert.throws(() => moveSelection(app, ['a', 'b'], 'a', 2), /锁/);
  assert.throws(() => changeCollection(app.timeline, ['a', 'b'], 'group'), /锁/);
});
test('复制复合片段保留跨轨偏移且不与原件共用编号，展开内删除后收起孤立成员', () => {
  const app = project();
  app.timeline = changeCollection(app.timeline, ['a', 'b'], 'compound', '开头');
  const copy = copyClips(app, ['a', 'b']);
  const pasted = pasteClips(app, copy, 'v1', 130);
  const added = pasted.timeline.clips.slice(3);
  assert.deepEqual(
    added.map((c) => c.start),
    [130, 143]
  );
  assert.notEqual(added[0].compoundId, app.timeline.clips[0].compoundId);
  assert.equal(added[0].compoundId, added[1].compoundId);
  const duplicate = duplicateClips(app, ['a', 'b']);
  assert.equal(duplicate.timeline.clips[4].start - duplicate.timeline.clips[3].start, 13);
  assert.equal(removeClips(app, ['b']).clips[0].compoundId, undefined);
});
test('展开原声的独立边缘不妨碍整体平移，独立删除不会让声音继续跟随不存在的画面', () => {
  const app = project();
  const [v, a] = app.timeline.clips;
  v.audioDetached = true;
  Object.assign(a, { splitLinked: true, detachedFrom: v.id, asset: v.asset });
  assert.deepEqual(
    moveSelection(app, ['b'], 'b', 3).clips.map((c) => c.start),
    [3, 16, 80]
  );
  assert.equal(removeClips(app, ['a']).clips[0].splitLinked, undefined);
});
test('变速分割在素材时间上不重不漏，保留关键帧曲线观察位置，倒放从尾取样', () => {
  const { timeline } = project();
  const clip = timeline.clips[0];
  clip.sourceDuration = 60;
  clip.effects = {
    keyframes: {
      x: [
        { frame: 0, value: 4 },
        { frame: 28, value: 50 },
      ],
    },
  };
  const split = splitClip(timeline, 'a', 11);
  assert.deepEqual(
    split.clips.slice(0, 2).map((c) => [c.in, c.duration, c.sourceDuration]),
    [
      [10, 11, 22],
      [32, 19, 38],
    ]
  );
  assert.equal(split.clips[1].effects.keyframeOffset, 11);
  clip.effects.reverse = true;
  assert.deepEqual(
    splitClip(timeline, 'a', 11)
      .clips.slice(0, 2)
      .map((c) => c.in),
    [48, 10]
  );
  clip.sourceDuration = 3;
  assert.match(splitProblem(timeline, 'a', 1), /素材/);
});

test('重开后以任意顺序选择能恢复同源变速剪点，关键帧相位不连续时中止合并', () => {
  const app = project();
  const [first] = app.timeline.clips;
  first.sourceDuration = 60;
  first.effects = {
    keyframes: {
      scale: [
        { frame: 0, value: 100 },
        { frame: 26, value: 200 },
      ],
    },
  };
  const parts = splitClip(app.timeline, 'a', 12);
  const ids = parts.clips.slice(0, 2).map((c) => c.id);
  app.timeline = JSON.parse(JSON.stringify(parts));
  const joined = joinClips(app, ids.reverse()).clips[0];
  assert.equal(joined.duration, 30);
  assert.equal(joined.sourceDuration, 60);
  assert.deepEqual(joined.effects.keyframes, first.effects.keyframes);
  app.timeline.clips[1].effects.keyframeOffset = 13;
  assert.throws(() => joinClips(app, ids), /效果/);
});
test('复制单独的画面关键帧会保留目标音量曲线，目标帧数不够则拒绝整批粘贴', () => {
  const app = project();
  const [a, , c] = app.timeline.clips;
  a.effects = {
    keyframes: {
      x: [
        { frame: 4, value: 13 },
        { frame: 27, value: 0 },
      ],
      volume: [{ frame: 4, value: -5 }],
    },
  };
  c.effects = { keyframeOffset: 20, keyframes: { volume: [{ frame: 25, value: 3 }] } };
  const copy = copyAttributes(app, 'a', 'picture');
  const next = pasteAttributes(app, ['c'], copy);
  assert.deepEqual(next.clips[2].effects.keyframes, {
    x: [
      { frame: 24, value: 13 },
      { frame: 47, value: 0 },
    ],
    volume: [{ frame: 25, value: 3 }],
  });
  const short = {
    ...app,
    timeline: { ...app.timeline, clips: [a, app.timeline.clips[1], { ...c, duration: 17 }] },
  };
  assert.throws(() => pasteAttributes(short, ['a', 'c'], copy), /关键帧/);
});
