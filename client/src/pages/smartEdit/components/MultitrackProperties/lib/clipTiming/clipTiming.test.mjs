// 合成时间线验证旧时码、半秒叠化和两种安全恢复路径。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { clipTiming, transitionPatch, transitionRange } from './index.ts';

const { fixedFade, planTransitions, readFavorites, transitionJunctions, updateFavorite } =
  await presetLibrary();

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
test('拒绝非数字、过长淡变、越过片尾的定格、超出素材与两小时边界的时码', () => {
  const timing = clipTiming({ ...clip, fade_out: 5 }, clock(), asset);
  for (const [key, value] of [
    ['start', NaN],
    ['start', -1],
    ['start', 7200],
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
  const tail = { ...clip, start: 215910, fade_in: 10 };
  assert.equal(range(tail, 'move', [{ ...previous, start: 215860 }, tail]).minimum, 10);
});

test('单帧不能发起转场，两段转场首尾相接时不能恢复到同一起始帧', () => {
  assert.match(range({ ...clip, duration: 1 }).problem, /过短/);
  const current = { ...clip, start: 59, fade_in: 1, duration: 2 };
  const adjacent = range(current, 'extend', [previous, current, { ...next, start: 60, fade_in: 1 }]);
  assert.equal(adjacent.minimum, 1);
  assert.throws(() => transitionPatch(adjacent, 0), /余量/);
});

test('预设按整条轨道的物理顺序取接点，跨轨多选不跳过未选段，连续延伸一次完成', () => {
  const project = transitionProject();
  const { timeline } = project;
  const snapshot = structuredClone(timeline);
  assert.deepEqual(transitionJunctions(project, { selectedIds: ['previous', 'next', 'other'] }), []);
  const points = transitionJunctions(project, { selectedIds: timeline.clips.map((item) => item.id) });
  assert.deepEqual(
    points.map(({ left, right }) => [left.id, right.id]),
    [
      ['previous', 'selected'],
      ['selected', 'next'],
      ['other', 'last'],
    ]
  );
  const plan = planTransitions(project, points, 'smoothDissolve', 12);
  assert.equal(plan.changed, 3);
  assert.deepEqual(timeline, snapshot);
  assert.deepEqual(
    plan.timeline.clips.map((item) => item.id),
    timeline.clips.map((item) => item.id)
  );
  for (const [index, before] of timeline.clips.entries()) {
    const after = plan.timeline.clips[index];
    if (['other', 'previous'].includes(before.id)) assert.equal(after, before);
    else {
      assert.deepEqual(
        [after.start, after.in, after.duration, after.fade_in],
        [before.start - 12, 8, before.duration + 12, 12]
      );
      assert.deepEqual(after.effects, { transition: 'dissolve', curve: 'smooth' });
    }
  }
  const applied = { ...project, timeline: plan.timeline };
  const lane = transitionJunctions(applied, { trackId: 'v1' });
  assert.equal(planTransitions(applied, lane, 'smoothDissolve', 12).timeline, plan.timeline);
  assert.throws(() => planTransitions(applied, points, 'wipe', 10), /变化|重新/);
});

test('不可用接点说明原因，整批拒绝非法帧、局部余量不足及过期或重复目标，原时间线不变', () => {
  for (const [change, problem] of [
    [(project) => (project.timeline.tracks[0].locked = true), /锁/],
    [(project) => (project.timeline.tracks[0].hidden = true), /隐藏/],
    [(project) => (project.timeline.clips[3].disabled = true), /启用/],
    [(project) => (project.timeline.clips[2].effects = { disabled: true }), /启用/],
    [(project) => (project.assets.a.missing = true), /素材/],
    [(project) => (project.timeline.clips[2].start += 2), /相隔/],
    [(project) => (project.timeline.clips[2].fade_in = 5), /独立淡入/],
    [(project) => (project.timeline.clips[2].sourceDuration = 60), /原速|变速/],
    [(project) => (project.timeline.clips[2].in = 0), /余量/],
    [(project) => (project.timeline.clips[2].groupId = 'group'), /编组/],
    [(project) => (project.timeline.clips[2].compoundId = 'compound'), /复合/],
    [(project) => (project.timeline.clips[2].effects = { ramp: 'slowMiddle' }), /变速/],
    [
      (project) => Object.assign(project.timeline.clips[1], { splitLinked: true, detachedFrom: 'selected' }),
      /联动/,
    ],
  ]) {
    const project = transitionProject();
    change(project);
    const points = transitionJunctions(project, { trackId: 'v1' });
    assert.match(points[0].problem, problem);
    assert.throws(() => planTransitions(project, points, 'wipe', 2), problem);
  }
  const project = transitionProject();
  project.timeline.clips[0].in = 5;
  const snapshot = structuredClone(project.timeline);
  const points = transitionJunctions(project, { trackId: 'v1' });
  for (const duration of [NaN, 1.5, 0, -1, 6, 21, Infinity]) {
    assert.throws(() => planTransitions(project, points, 'black', duration), /帧|余量|恢复/);
  }
  assert.throws(() => planTransitions(project, [points[0], points[0]], 'wipe', 2), /重复/);
  assert.throws(() => planTransitions(project, [], 'wipe', 2), /选择/);
  assert.throws(() => planTransitions(project, points, 'unknown', 2), /样式|预设/);
  assert.deepEqual(project.timeline, snapshot);
});

test('只改右段并对齐原关键帧与定格，平移、换样式及恢复不吞无关参数', () => {
  const project = transitionProject();
  const right = project.timeline.clips[2];
  right.effects = {
    keyframes: { x: [{ frame: 17, value: 30 }] },
    keyframeOffset: 4,
    freeze: 23,
    look: 'cool',
    audioIn: 4,
  };
  for (const mode of ['extend', 'move']) {
    const scope = { clipId: right.id, mode };
    const points = transitionJunctions(project, scope);
    const { timeline } = planTransitions(project, points, 'wipe', 9);
    const edited = timeline.clips[2];
    assert.deepEqual(edited.effects, {
      ...right.effects,
      transition: 'wipe',
      freeze: mode === 'extend' ? 32 : 23,
      keyframeOffset: mode === 'extend' ? -5 : 4,
    });
    assert.deepEqual([edited.start, edited.fade_in], [51, 9]);
    assert.equal(edited.duration, mode === 'extend' ? right.duration + 9 : right.duration);
    const applied = { ...project, timeline };
    const joints = transitionJunctions(applied, scope);
    assert.equal(planTransitions(applied, joints, 'black', 9).timeline.clips[2].effects.transition, 'black');
    assert.deepEqual(planTransitions(applied, joints, 'restore', 0).timeline, project.timeline);
  }
});

function transitionProject() {
  const track = { id: 'v1', kind: 'video', name: '主画面', locked: false, hidden: false, muted: false };
  return {
    timeline: {
      version: 1,
      fps: 30,
      width: 96,
      height: 64,
      tracks: [track, { ...track, id: 'v2', name: '副画面' }],
      clips: [
        { ...next, in: 20 },
        { ...other },
        { ...clip },
        { ...previous },
        { ...other, id: 'last', start: 119, in: 20 },
      ],
    },
    timeMap: clock(),
    assets: { a: { ...asset, asset_id: 'a', name: '合成镜头', path: '/synthetic' } },
  };
}

async function presetLibrary() {
  const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
  const hooks = registerHooks({
    resolve(name, context, resolve) {
      if (!name.startsWith('@/')) return resolve(name, context);
      return {
        shortCircuit: true,
        url: new URL(name.slice(2) + (name.endsWith('.ts') ? '' : '/index.ts'), source).href,
      };
    },
  });
  try {
    return await import('@/pages/smartEdit/lib/transitionPresets');
  } finally {
    hooks.deregister();
  }
}

test('定长首尾淡变以实际输出时间换算两端，不覆盖转场或已设的独立声音淡变', () => {
  const project = transitionProject();
  project.timeline.fps = 24;
  project.timeMap = clock(2);
  const right = project.timeline.clips[2];
  right.effects = { audioIn: 4, look: 'warm' };
  assert.deepEqual(fixedFade(project, right, 0.5), { fade_in: 24, fade_out: 24 });
  assert.deepEqual(right.effects, { audioIn: 4, look: 'warm' });
  assert.throws(() => fixedFade(project, right, 1), /时长|帧/);
  assert.throws(() => fixedFade(project, right, NaN), /时长/);
  project.timeline.clips[0].start -= 4;
  project.timeline.clips[0].fade_in = 4;
  assert.throws(() => fixedFade(project, right, 0.5), /转场/);
  assert.throws(() => fixedFade(project, project.timeline.clips[0], 0.5), /转场/);
});

test('收藏兼容菜单帧数，柔和叠化独立保存，损坏值不参与应用', () => {
  const records = new Map([['lycheecut.transition-preset.v1.wipe', '16']]);
  const storage = {
    getItem: (key) => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: (key) => records.delete(key),
  };
  updateFavorite(storage, 'smoothDissolve', 15);
  updateFavorite(storage, 'dissolve', 11);
  assert.deepEqual(readFavorites(storage), { wipe: 16, smoothDissolve: 15, dissolve: 11 });
  updateFavorite(storage, 'wipe', undefined);
  assert.deepEqual(readFavorites(storage), { smoothDissolve: 15, dissolve: 11 });
  for (const value of ['-1', '0', '3.5', '1e4', '108001', 'true']) {
    assert.deepEqual(readFavorites({ getItem: () => value }), {});
  }
  for (const frames of [-1, 0, NaN, 3.5, 108001])
    assert.throws(() => updateFavorite(storage, 'wipe', frames), /帧/);
  assert.throws(
    () =>
      updateFavorite(
        {
          ...storage,
          setItem: () => {
            throw Error('quota');
          },
        },
        'black',
        10
      ),
    /quota/
  );
});

test('声音只允许合法交叉淡变，独立音量包络或顶满的前段不得被隐式覆盖', () => {
  const project = transitionProject();
  project.timeline.tracks[0].kind = 'audio';
  project.assets.a.kind = 'audio';
  const scope = { clipId: 'selected', mode: 'extend' };
  const points = transitionJunctions(project, scope);
  assert.equal(planTransitions(project, points, 'dissolve', 10).timeline.clips[2].fade_in, 10);
  assert.throws(() => planTransitions(project, points, 'wipe', 10), /音轨/);
  project.timeline.clips[3].effects = { audioOut: 3 };
  assert.throws(() => planTransitions(project, points, 'dissolve', 10), /声音/);
  project.timeline.clips[3].effects = { audioIn: 55 };
  assert.throws(() => planTransitions(project, points, 'dissolve', 10), /声音/);
  assert.deepEqual(transitionJunctions(project, { selectedIds: ['previous', 'selected'] }), []);
});

test('过黑会涂满合成画布，上层单独应用须保护下层，同步过黑和其余样式仍可使用', () => {
  const project = transitionProject();
  project.timeline.clips[1].start = 0;
  project.timeline.clips[4].start = 60;
  const points = transitionJunctions(project, { selectedIds: ['previous', 'selected', 'other', 'last'] });
  assert.equal(planTransitions(project, points, 'black', 8).changed, 2);
  assert.throws(() => planTransitions(project, [points[1]], 'black', 8), /下层/);
  assert.equal(planTransitions(project, [points[1]], 'wipe', 8).changed, 1);
  project.timeline.tracks[0].hidden = true;
  assert.equal(planTransitions(project, [points[1]], 'black', 8).changed, 1);
});

test('恒速时首尾半帧统一舍入，变速时输出不足一帧的伪转场禁止写入', () => {
  const project = transitionProject();
  assert.deepEqual(fixedFade(project, project.timeline.clips[2], 0.25), { fade_in: 8, fade_out: 8 });
  project.timeMap = clock(4);
  const points = transitionJunctions(project, { clipId: 'selected', mode: 'extend' });
  assert.throws(() => planTransitions(project, points, 'wipe', 1), /输出/);
  assert.equal(planTransitions(project, points, 'wipe', 12).changed, 1);
});

test('单个接点借片头时，关键帧与运镜沿用素材位置，关闭倒放效果的片段按正放借帧', () => {
  const current = {
    ...clip,
    effects: { keyframes: { x: [{ frame: 8, value: 50 }] }, motion: 'in', motionOffset: 8, scale: 150 },
  };
  const patch = transitionPatch(range(current), 5, 'wipe');
  assert.deepEqual(
    [patch.effects.keyframeOffset, patch.effects.motionOffset, patch.effects.motionLength],
    [-5, 3, 90]
  );
  const bypassed = { ...clip, effects: { disabled: true, reverse: true } };
  assert.equal(transitionPatch(range(bypassed), 5, 'black').timing.in, 15);
  assert.ok(range(current).maximum <= 8);
});

test('在片段属性里改时长不会把推拉进度重新拉伸到新片尾', () => {
  const moving = { ...clip, effects: { motion: 'in', scale: 130, motionOffset: 12 } };
  const patch = clipTiming(moving, clock(), asset, 30).change('duration', 2);
  assert.equal(patch.duration, 60);
  assert.deepEqual(patch.effects, { motion: 'in', scale: 130, motionOffset: 12, motionLength: 90 });
});
