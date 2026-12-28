// 使用内存工程检查两端切点、联动原声、素材余量和实际写入范围。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return { shortCircuit: true, url: new URL(name.slice(2) + '/index.ts', source).href };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');
const { editPoint } = await import('@/pages/smartEdit/components/EditPointMenu/lib/editPoint');

function project(part = 'in', row = 'video') {
  const audio = row !== 'video';
  const linked = row === 'linked';
  const track = row === 'audio' ? 'a1' : 'v1';
  const timeline = emptyTimeline();
  const left = {
    id: 'left',
    asset: 'a',
    track,
    start: 0,
    duration: 60,
    in: 0,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
  };
  const right = { ...left, id: 'right', asset: 'b', start: 60, in: 20, duration: 90 };
  const other = { ...left, id: 'other', track: track === 'v1' ? 'a1' : 'v1', start: 58 };
  timeline.clips = [right, other, left];
  const asset = { kind: row === 'audio' ? 'audio' : 'video', duration: 10, has_audio: true };
  const app = {
    timeline,
    timelineActive: true,
    assets: { a: { ...asset, path: '/a', asset_id: 'a' }, b: { ...asset, path: '/b', asset_id: 'b' } },
    timeMap: { toSource: (seconds) => seconds, toOutput: (seconds) => seconds },
  };
  const writes = [];
  const editing = {
    t: timeline,
    patch(id, changes) {
      writes.push({ id, changes });
      timeline.clips = timeline.clips.map((item) => (item.id === id ? { ...item, ...changes } : item));
    },
  };
  const target = { app, editing, part, clip: part === 'out' ? left : right, audio, linked, locked: false };
  return { target, left, right, writes, timeline };
}

test('左右切点按轨道和时间定位到相同的右段，切换样式与撤回均保留定格画面和其他效果', () => {
  for (const side of ['in', 'out']) {
    const { target, right, writes, timeline } = project(side);
    right.effects = { freeze: 5, voice: true };
    const cut = editPoint(target);
    assert.deepEqual(cut.join, ['left', 'right']);
    assert.equal(cut.range.initial, 15);
    assert.equal(writes.length, 0);
    assert.equal(cut.apply(12, 'black'), '');
    assert.deepEqual(writes, [
      {
        id: 'right',
        changes: {
          start: 48,
          duration: 102,
          in: 8,
          fade_in: 12,
          effects: { freeze: 17, voice: true, transition: 'black' },
        },
      },
    ]);
    const transition = () => editPoint({ ...target, clip: timeline.clips[0], part: 'transition' });
    assert.equal(transition().apply(17, 'wipe'), '');
    assert.equal(timeline.clips[0].effects.transition, 'wipe');
    assert.equal(timeline.clips[0].start, 43);
    assert.equal(transition().apply(0), '');
    assert.equal(writes.length, 3);
    assert.deepEqual(timeline.clips[0], right);
  }
});

test('余量不足不自动平移，明确选择移动后段才可前移，保护恢复位置和相邻转场', () => {
  const { target, right, writes, timeline } = project();
  right.in = 0;
  const cut = editPoint(target);
  assert.equal(cut.range.maximum, 0);
  assert.ok(cut.apply(6, 'wipe'));
  assert.equal(writes.length, 0);
  assert.equal(editPoint(target, 'move').apply(6, 'dissolve'), '');
  assert.deepEqual(writes[0].changes, { start: 54, fade_in: 6, effects: { transition: 'dissolve' } });
  timeline.clips.push({ ...right, id: 'tail', start: 145 });
  const moved = editPoint({ ...target, clip: timeline.clips[0] }, 'move');
  assert.equal(moved.range.minimum, 5);
  assert.ok(moved.apply(0));
  assert.equal(writes.length, 1);
});

test('拒绝越界、非整帧及不匹配的移除，保护定格和独立声音淡变', () => {
  const { target, right, writes } = project('transition');
  Object.assign(right, { start: 50, fade_in: 10, effects: { freeze: 2, audioIn: 75, audioOut: 9 } });
  const cut = editPoint(target);
  assert.equal(cut.range.minimum, 8);
  for (const frames of [0, 7, 12.25, 31, NaN, Infinity]) assert.ok(cut.apply(frames, 'black'));
  assert.ok(cut.apply(0));
  assert.ok(cut.apply(8));
  assert.equal(writes.length, 0);
});

test('切点不跨轨或空隙，过期的转场和旧片段不能误写新工程', () => {
  const { target, right, timeline } = project();
  assert.equal(editPoint({ ...target, part: 'transition' }).kind, 'unavailable');
  right.start++;
  assert.equal(editPoint(target).join, undefined);
  assert.notEqual(editPoint(target).kind, 'transition');
  right.start--;
  timeline.clips = timeline.clips.filter((item) => item.id !== 'left');
  assert.equal(editPoint(target).join, undefined);
  assert.notEqual(editPoint(target).kind, 'transition');
  assert.equal(editPoint({ ...target, clip: { ...right } }).kind, 'unavailable');
});

test('操作前重查轨道锁、候选、时间线及两侧素材状态', () => {
  for (const change of [
    (target) => {
      target.locked = true;
    },
    (target) => {
      target.editing.t.tracks[1].locked = true;
    },
    (target) => {
      target.editing.draft = { clip: target.clip };
    },
    (target) => {
      target.app.timelineActive = false;
    },
    (target) => {
      target.app.timeline = emptyTimeline();
    },
    (target) => {
      target.app.assets.a.missing = true;
    },
    (target) => {
      target.app.assets.b.path = '';
    },
    (target) => {
      delete target.app.assets.a.asset_id;
    },
    (target) => {
      target.app.assets.a.duration = 1;
    },
    (target) => {
      target.app.assets.b.duration = NaN;
    },
    (target) => {
      target.clip.effects = { disabled: true };
    },
  ]) {
    const { target, writes } = project();
    const cut = editPoint(target);
    change(target);
    assert.ok(cut.apply(8, 'black'));
    assert.equal(writes.length, 0);
    assert.equal(editPoint(target).kind, 'unavailable');
  }
});

test('独立音频交叉淡化按重叠区生效，原声分离后仍使用视频素材余量', () => {
  const { target, right, writes } = project('out', 'audio');
  right.detachedFrom = 'video-source';
  target.app.assets.b.kind = 'video';
  const cut = editPoint(target);
  assert.equal(cut.apply(9, 'dissolve'), '');
  assert.deepEqual(writes, [
    {
      id: 'right',
      changes: { start: 51, in: 11, duration: 99, fade_in: 9, effects: { transition: 'dissolve' } },
    },
  ]);
});

test('前段独立淡出或后段独立淡入不能被静默覆盖成重叠', () => {
  const { target, left, right, writes } = project('in', 'audio');
  left.effects = { audioOut: 0 };
  assert.ok(editPoint(target).apply(10, 'dissolve'));
  delete left.effects;
  right.effects = { audioIn: 4 };
  assert.ok(editPoint(target).apply(10, 'dissolve'));
  assert.equal(writes.length, 0);
});

test('联动原声入出点与转场只改变所点一端的独立声音淡变，没有合并入口', () => {
  for (const part of ['in', 'out', 'transition', 'fadeIn', 'fadeOut']) {
    const { target, right, writes } = project(part, 'linked');
    Object.assign(right, { start: 50, fade_in: 10, effects: { transition: 'wipe', curve: 'smooth' } });
    const point = editPoint(target);
    assert.equal(point.kind, 'fade');
    assert.equal(point.join, undefined);
    const key = part === 'out' || part === 'fadeOut' ? 'audioOut' : 'audioIn';
    assert.equal(point.apply(8), '');
    assert.deepEqual(writes, [
      {
        id: target.clip.id,
        changes: { effects: { ...target.clip.effects, [key]: 8 } },
      },
    ]);
  }
});

test('音量保留小数、静音与原声时码，拒绝非法值，分离后的联动行失效', () => {
  for (const value of [-60, -3.75, 0, 12]) {
    const { target, right, writes } = project('gain', 'linked');
    right.audioMuted = true;
    right.volume_db = 1;
    const point = editPoint(target);
    assert.equal(point.kind, 'gain');
    for (const invalid of [Infinity, NaN, -61, 12.001]) assert.ok(point.apply(invalid));
    assert.equal(point.apply(value), '');
    assert.deepEqual(writes, [{ id: 'right', changes: { volume_db: value } }]);
    target.clip = { ...right, audioDetached: true };
    target.editing.t.clips[0] = target.clip;
    assert.equal(editPoint(target).kind, 'unavailable');
  }
});

test('画面和声音曲线独立，重置仅影响目标曲线，淡变不能越过另一端或转场', () => {
  for (const row of ['video', 'audio', 'linked']) {
    const { target, right, writes, timeline } = project('fadeIn', row);
    right.effects = { curve: 'in', audioCurve: 'out', audioOut: 70 };
    const point = editPoint(target);
    assert.ok(point.apply(21));
    assert.ok(point.apply(-1));
    assert.ok(point.apply(1.5));
    assert.equal(point.changeCurve('smooth'), '');
    const key = row === 'video' ? 'curve' : 'audioCurve';
    assert.deepEqual(writes, [{ id: 'right', changes: { effects: { ...right.effects, [key]: 'smooth' } } }]);
    assert.equal(editPoint({ ...target, clip: timeline.clips[0] }).changeCurve('linear'), '');
    assert.equal(timeline.clips[0].effects[key], undefined);
    assert.equal(timeline.clips[0].effects.audioOut, 70);
  }
  const { target, right, writes } = project('fadeIn');
  Object.assign(right, { start: 50, fade_in: 10 });
  assert.ok(editPoint(target).apply(0));
  assert.equal(writes.length, 0);
});

test('本地预设按样式覆盖，不写工程，超出新切点余量时不截短也不平移', async () => {
  const { readPresets, savePreset } = await import(
    '@/pages/smartEdit/components/EditPointMenu/lib/transitionPresets'
  );
  const entries = new Map();
  const storage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  };
  const { target, writes } = project();
  savePreset('black', 9, storage);
  savePreset('black', 24, storage);
  savePreset('wipe', 12, storage);
  const presets = readPresets(storage);
  assert.deepEqual(presets, [
    { transition: 'black', frames: 24 },
    { transition: 'wipe', frames: 12 },
  ]);
  const point = editPoint(target);
  assert.ok(point.apply(presets[0].frames, presets[0].transition));
  assert.equal(writes.length, 0);
  assert.equal(point.apply(presets[1].frames, presets[1].transition), '');
  assert.deepEqual(writes[0].changes.effects, { transition: 'wipe' });
  for (const value of ['', '0', '0.5', 'NaN', 'Infinity', '-1', '108001', '{}', '12frames']) {
    assert.deepEqual(readPresets({ getItem: () => value }), []);
  }
});

test('只重置当前声音手柄，恢复跟随时保留另一端的独立设置与实际出场重叠', () => {
  const { target, right, timeline, writes } = project('fadeOut', 'linked');
  right.effects = { audioIn: 40, voice: true };
  timeline.clips.push({ ...right, id: 'end', start: 140, fade_in: 10 });
  const point = editPoint(target);
  assert.equal(point.value, 10);
  assert.equal(point.apply(0), '');
  assert.deepEqual(writes[0].changes, { effects: { audioIn: 40, audioOut: 0, voice: true } });
  assert.equal(editPoint({ ...target, clip: timeline.clips[0] }).follow(), '');
  assert.deepEqual(timeline.clips[0], right);
});

test('独立音频重置普通淡入后可直接加交叉淡化，不留下音频覆盖值', () => {
  const { target, right, timeline } = project('fadeIn', 'audio');
  right.fade_in = 8;
  assert.equal(editPoint(target).apply(0), '');
  const cleared = timeline.clips[0];
  assert.equal(cleared.fade_in, 0);
  assert.equal(cleared.effects?.audioIn, undefined);
  assert.equal(editPoint({ ...target, clip: cleared, part: 'in' }).apply(12, 'dissolve'), '');
  assert.equal(timeline.clips[0].fade_in, 12);
});

test('前段淡入限制交叉淡化上限，恢复跟随时也不能让两端的声音淡变相撞', () => {
  const { target, left, writes } = project('out', 'audio');
  left.effects = { audioIn: 55 };
  const cut = editPoint(target);
  assert.ok(cut.apply(6, 'dissolve'));
  assert.equal(writes.length, 0);
  assert.equal(cut.apply(5, 'dissolve'), '');
  left.effects = { audioIn: 56, audioOut: 0 };
  const fade = editPoint({ ...target, part: 'fadeOut' });
  assert.ok(fade.follow());
  assert.equal(writes.length, 1);
});
