// 用合成片段核对关键帧写入、裁剪偏移、可见通道与贝塞尔控制点。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const root = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL(name.slice(2) + (name.endsWith('.ts') ? '' : '/index.ts'), root).href,
    };
  },
});
after(() => hooks.deregister());
const { channelsFor, keyframeTrack, moveHandle, positionTrack } = await import('./index.ts');
const { keyframeBatch } = await import('./batch.ts');
const { curveSamples, graphSamples } = await import('./curveSamples.ts');

function setup(points = []) {
  const clip = {
    id: 'shot',
    start: 120,
    duration: 60,
    sourceDuration: 90,
    in: 350,
    volume_db: -4.5,
    effects: {
      scale: 135,
      keyframeOffset: 15,
      keyframes: { scale: points, volume: [{ frame: 25, value: -6 }] },
    },
  };
  const changes = [];
  const editor = { clip, disabled: false, change: (patch) => changes.push(patch) };
  return { editor, clip, changes };
}

test('声音行只编辑音量，无声画面不提供音量，有声视频开放六个参数', () => {
  assert.deepEqual(channelsFor(true, true), ['volume']);
  assert.deepEqual(channelsFor(true, false), []);
  assert.deepEqual(channelsFor(false, false).sort(), ['opacity', 'rotation', 'scale', 'x', 'y']);
  assert.deepEqual(channelsFor(false, true).sort(), ['opacity', 'rotation', 'scale', 'volume', 'x', 'y']);
});

test('使用片内轨道帧加偏移，变速和素材入点不参与换算，按时间插入且保留其他通道', () => {
  const points = [
    { frame: 0, value: 90 },
    { frame: 45, value: 175 },
    { frame: 92, value: 160 },
  ];
  const { editor, clip, changes } = setup(points);
  const before = structuredClone(clip);
  const track = keyframeTrack(editor, 'scale', 130);
  assert.equal(track.frame, 25);
  assert.equal(track.offset, 15);
  assert.deepEqual(track.visible, [points[1]]);
  assert.equal(track.fallback, 135);
  assert.equal(keyframeTrack(editor, 'volume', 130).fallback, -4.5);
  assert.equal(keyframeTrack(editor, 'opacity', 130).fallback, 100);
  assert.equal(keyframeTrack(editor, 'rotation', 130).fallback, 0);
  track.add(137.25);
  assert.deepEqual(changes, [
    {
      keyframes: {
        scale: [points[0], { frame: 25, value: 137.25 }, points[1], points[2]],
        volume: [{ frame: 25, value: -6 }],
      },
    },
  ]);
  assert.deepEqual(clip, before);
});

test('片头与末帧可添加，片尾后一帧、同帧重复、非整数与超过 32 点均不写入', () => {
  const { editor, changes } = setup([{ frame: 25, value: 50 }]);
  for (const playhead of [119, 130, 180, 122.5]) {
    const track = keyframeTrack(editor, 'scale', playhead);
    assert.ok(track.addReason);
    track.add(110);
  }
  for (const playhead of [120, 179]) keyframeTrack(editor, 'scale', playhead).add(110);
  assert.deepEqual(
    changes.map(({ keyframes }) => keyframes.scale.map(({ frame }) => frame)),
    [
      [15, 25],
      [25, 74],
    ]
  );
  const full = setup(Array.from({ length: 32 }, (_, frame) => ({ frame, value: 10 })));
  const track = keyframeTrack(full.editor, 'scale', 178);
  assert.match(track.addReason, /32/);
  track.add(115);
  assert.deepEqual(full.changes, []);
});

test('向前延长片段可在负偏移区间打点和移动，界面时间仍从 0 起算', () => {
  const { editor, clip, changes } = setup([{ frame: 0, value: 50 }]);
  clip.effects.keyframeOffset = -10;
  const track = keyframeTrack(editor, 'scale', clip.start);
  assert.equal(track.add(90), true);
  assert.equal(changes[0].keyframes.scale[0].frame, -10);
  assert.equal(track.move(9), true);
  assert.equal(changes[1].keyframes.scale[0].frame, -1);
});

test('延长片尾后超出存档上限的帧只能取样，不可写入，片段外的点不占用添加按钮', () => {
  const extended = setup([{ frame: 432000, value: 50 }]);
  extended.clip.effects.keyframeOffset = 431990;
  const track = keyframeTrack(extended.editor, 'scale', extended.clip.start + 11, undefined, 60);
  assert.ok(track.inside);
  assert.ok(track.addReason);
  track.add(90);
  track.move(11);
  assert.equal(extended.changes.length, 0);
  assert.equal(
    keyframeTrack(extended.editor, 'scale', extended.clip.start + 9, undefined, 60).add(100),
    true
  );
  const { editor } = setup([{ frame: 0, value: 50 }]);
  assert.equal(keyframeTrack(editor, 'scale', 105).occupied, false);
});

test('在保持段中间加点后，后半段继续保持到下一点', () => {
  const { editor, changes } = setup([
    { frame: 15, value: 50, curve: 'hold' },
    { frame: 33, value: 90 },
  ]);
  keyframeTrack(editor, 'scale', 130).add(50);
  assert.deepEqual(changes[0].keyframes.scale[1], { frame: 25, value: 50, curve: 'hold' });
});

test('各原生帧率均按两小时存档边界限制片头延长后的新增和移动', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const limit = 7200 * fps;
    const { editor, clip, changes } = setup([{ frame: limit - 1, value: 110 }]);
    clip.effects.keyframeOffset = limit - 2;
    const track = keyframeTrack(editor, 'scale', clip.start + 3, undefined, fps);
    assert.equal(track.lastFrame, 2);
    assert.equal(track.add(120), false);
    assert.equal(track.move(3), false);
    assert.equal(track.move(2), true);
    assert.deepEqual(changes, [
      { keyframes: { ...clip.effects.keyframes, scale: [{ frame: limit, value: 110 }] } },
    ]);
  }
});

test('选中点独立于播放头，移动保留该点的出点曲线，禁止重叠、越界及编辑片段外的点', () => {
  const points = [
    { frame: 10, value: 11 },
    { frame: 16, value: 111, curve: 'hold' },
    { frame: 26, value: 126 },
    { frame: 80, value: 180 },
  ];
  const { editor, changes } = setup(points);
  const track = keyframeTrack(editor, 'scale', 121, 26);
  assert.equal(track.active, points[2]);
  assert.equal(track.index, 1);
  assert.equal(keyframeTrack(editor, 'scale', 121, 10).active, points[1]);
  for (const local of [-1, 1, 11, 60, 5.5, NaN]) track.move(local);
  keyframeTrack(editor, 'scale', 121, 16).move(17);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].keyframes.scale, [
    points[0],
    points[2],
    { frame: 32, value: 111, curve: 'hold' },
    points[3],
  ]);
});

test('各通道的数值上下限可写，越界和非有限值不进入工程', () => {
  for (const [channel, min, max] of [
    ['x', -100, 100],
    ['y', -100, 100],
    ['scale', 10, 300],
    ['rotation', -360, 360],
    ['opacity', 0, 100],
    ['volume', -60, 12],
  ]) {
    const { editor, clip, changes } = setup();
    clip.effects.keyframes[channel] = [{ frame: 15, value: 11 }];
    const track = keyframeTrack(editor, channel, 120);
    for (const value of [NaN, Infinity, min - 0.01, max + 0.01, 11, min, max]) track.setValue(value);
    assert.deepEqual(
      changes.map(({ keyframes }) => keyframes[channel][0].value),
      [min, max]
    );
  }
});

test('删除当前点只清空对应参数，最后一个通道清除后交给效果合并逻辑移除空映射', () => {
  const { editor, clip, changes } = setup([{ frame: 16, value: 111 }]);
  keyframeTrack(editor, 'scale', 121).remove();
  assert.deepEqual(changes, [{ keyframes: { volume: [{ frame: 25, value: -6 }] } }]);
  clip.effects.keyframes = changes[0].keyframes;
  keyframeTrack(editor, 'volume', 130).remove();
  assert.deepEqual(changes[1], { keyframes: undefined, keyframeOffset: undefined });
});

test('裁剪后 32 个点都在片段外时只删除明确指定的点，释放名额且不影响其他通道', () => {
  const points = Array.from({ length: 32 }, (_, frame) => ({ frame: frame + 90, value: 120 }));
  const { editor, clip, changes } = setup(points);
  const track = keyframeTrack(editor, 'scale', clip.start);
  assert.equal(track.active, undefined);
  assert.equal(track.remove(), false);
  assert.equal(track.remove(clip.effects.keyframes.volume[0]), false);
  assert.equal(track.remove(points[0]), true);
  assert.deepEqual(changes[0].keyframes.scale, points.slice(1));
  assert.equal(changes[0].keyframes.volume, clip.effects.keyframes.volume);
  clip.effects.keyframes = changes[0].keyframes;
  assert.equal(keyframeTrack(editor, 'scale', clip.start).add(125), true);
  assert.deepEqual(changes[1].keyframes.scale[0], { frame: 15, value: 125 });
});

test('选点只控制到下一点的变化，默认贝塞尔控制点可改，末点没有出段', () => {
  const points = [
    { frame: 15, value: 70 },
    { frame: 40, value: 160 },
  ];
  const { editor, changes, clip } = setup(points);
  const track = keyframeTrack(editor, 'scale', 120);
  track.setCurve('linear');
  track.setCurve('hold');
  track.setCurve('bezier');
  keyframeTrack(editor, 'scale', 145).setCurve('hold');
  assert.equal(changes.length, 2);
  assert.equal(changes[0].keyframes.scale[0].curve, 'hold');
  assert.deepEqual(changes[1].keyframes.scale, [
    { ...points[0], curve: 'bezier', ease: [0.25, 0.1, 0.25, 1] },
    points[1],
  ]);
  clip.effects.keyframes = changes[1].keyframes;
  const bezier = keyframeTrack(editor, 'scale', 120);
  for (const ease of [
    [0.7, 0, 0.6, 1],
    [0, -0.1, 0, 0],
    [0, 0, 1, 1.1],
    [0, NaN, 1, 1],
    [0.25, 0.1, 0.25, 1],
  ]) {
    bezier.setEase(ease);
  }
  bezier.setEase([0, 1, 1, 0]);
  assert.equal(changes.length, 3);
  assert.deepEqual(changes[2].keyframes.scale[0].ease, [0, 1, 1, 0]);
});

test('拖拽限制控制点在单位方格中且横坐标不交叉，不改动原数组', () => {
  const original = Object.freeze([0.2, 0.2, 0.8, 0.7]);
  assert.deepEqual(moveHandle(original, 0, 2, -1), [0.8, 0, 0.8, 0.7]);
  assert.deepEqual(moveHandle(original, 2, -1, 2), [0.2, 0.2, 0.2, 1]);
  assert.deepEqual(moveHandle(original, 2, 0.046, -0.2), [0.2, 0.2, 0.846, 0.5]);
  assert.deepEqual(moveHandle([0.12345, 0.5, 0.7, 0.8], 0, 0, -0.1), [0.12345, 0.4, 0.7, 0.8]);
});

test('时间曲线同时调整时间和值，草稿不写入，提交保留插值并拒绝碰撞和非法值', () => {
  const point = { frame: 25, value: 110, curve: 'bezier', ease: [0.25, 0.1, 0.8, 1] };
  const { editor, clip, changes } = setup([point, { frame: 48, value: 170 }]);
  const before = structuredClone(clip);
  const track = keyframeTrack(editor, 'scale', 120, 25);
  for (const [frame, value] of [
    [10, 110],
    [33, 150],
    [-1, 150],
    [60, 150],
    [5, 301],
    [3, NaN],
  ]) {
    assert.equal(track.move(frame, value), false);
  }
  const expected = [
    { ...point, frame: 21, value: 125.5 },
    { frame: 48, value: 170 },
  ];
  assert.deepEqual(track.previewMove(6, 125.5), expected);
  assert.deepEqual(changes, []);
  assert.ok(track.move(6, 125.5));
  assert.ok(track.move(10, 120));
  assert.deepEqual(
    changes.map((change) => change.keyframes.scale),
    [
      expected,
      [
        { ...point, value: 120 },
        { frame: 48, value: 170 },
      ],
    ]
  );
  assert.deepEqual(clip, before);
});

test('路径按两轴各自的曲线取样，负偏移添加成对点且保留其他通道和原来的逐帧位置', async () => {
  const { sampleKeyframes } = await import('@/pages/smartEdit/lib/timelineInteraction/runtime.ts');
  const { editor, clip, changes } = setup([{ frame: 12, value: 120 }]);
  clip.effects.keyframeOffset = -12;
  clip.effects.reverse = true;
  const keys = clip.effects.keyframes;
  keys.x = [
    { frame: -12, value: -80, curve: 'bezier', ease: [0.2, 0, 0.8, 1] },
    { frame: 8, value: 40 },
  ];
  keys.y = [
    { frame: -15, value: 34, curve: 'hold' },
    { frame: 23, value: -2 },
  ];
  const before = structuredClone(clip);
  const path = positionTrack(editor, 130, 25);
  assert.equal(path.frame, -2);
  assert.ok(Math.abs(path.position.x + 20) < 1e-5);
  assert.equal(path.position.y, 34);
  assert.equal(path.occupied, false);
  assert.equal(path.move({ x: 0, y: 0 }), false);
  assert.equal(path.remove(), false);
  assert.ok(path.add());
  assert.equal(changes.length, 1);
  const saved = changes[0].keyframes;
  assert.deepEqual(
    saved.x.map(({ frame, curve }) => [frame, curve]),
    [
      [-12, 'bezier'],
      [-2, 'bezier'],
      [8, undefined],
    ]
  );
  assert.deepEqual(saved.y, [keys.y[0], { frame: -2, value: 34, curve: 'hold' }, keys.y[1]]);
  assert.deepEqual(saved.volume, keys.volume);
  assert.deepEqual(saved.scale, keys.scale);
  for (const axis of ['x', 'y']) {
    for (let at = -12; at <= 47; at++)
      assert.ok(Math.abs(sampleKeyframes(saved[axis], at, 0) - sampleKeyframes(keys[axis], at, 0)) < 0.0001);
  }
  assert.deepEqual(clip, before);
});

test('路径拖动补齐缺轴并保留当前出段，重复点击、预览或取消不产生额外写入', () => {
  const { editor, clip, changes } = setup();
  clip.effects.y = 7.25;
  const point = { frame: 25, value: 10, curve: 'bezier', ease: [0.1, 0.4, 0.6, 1] };
  clip.effects.keyframes.x = [point, { frame: 80, value: 60 }];
  const before = structuredClone(clip);
  const path = positionTrack(editor, 130, 30);
  assert.ok(path.occupied && !path.paired);
  assert.deepEqual(path.position, { x: 10, y: 7.25 });
  const preview = path.preview({ x: -100, y: 100 });
  assert.deepEqual(preview.x, [
    { ...point, value: -100 },
    { frame: 80, value: 60 },
  ]);
  assert.deepEqual(preview.y, [{ frame: 25, value: 100 }]);
  assert.deepEqual(clip, before);
  assert.deepEqual(changes, []);
  assert.ok(path.move({ x: -100, y: 100 }));
  assert.deepEqual(changes, [{ keyframes: preview }]);
  clip.effects.keyframes = preview;
  const paired = positionTrack(editor, 130, 30);
  assert.ok(paired.paired);
  assert.equal(paired.add(), false);
  assert.equal(paired.move(paired.position), false);
  assert.ok(paired.remove());
  assert.deepEqual(changes[1], {
    keyframes: { ...before.effects.keyframes, x: [{ frame: 80, value: 60 }] },
  });
  assert.equal(changes.length, 2);
});

test('片外、只读、非整数、存档越界和任一轴容量不足时禁止部分改写，已有满载点仍可移动', () => {
  const { editor, clip, changes } = setup();
  const keys = clip.effects.keyframes;
  keys.x = [
    { frame: 15, value: 0 },
    { frame: 25, value: 3 },
  ];
  keys.y = Array.from({ length: 32 }, (_, frame) => ({ frame: frame + 25, value: frame }));
  assert.match(positionTrack(editor, 120, 30).problem, /32/);
  assert.equal(positionTrack(editor, 120, 30).move({ x: 10, y: 20 }), false);
  for (const at of [119, 180, 120.1, NaN, 179]) assert.equal(positionTrack(editor, at, 30).add(), false);
  for (const layer of [clip, clip.effects, editor]) {
    layer.disabled = true;
    const locked = positionTrack(editor, 130, 30);
    assert.equal(locked.move({ x: 10, y: 12 }), false);
    assert.equal(locked.remove(), false);
    delete layer.disabled;
  }
  const path = positionTrack(editor, 130, 30);
  for (const point of [
    { x: NaN, y: 1 },
    { x: 101, y: 0 },
    { x: 0, y: -101 },
    { x: 0, y: Infinity },
  ])
    assert.equal(path.move(point), false);
  assert.deepEqual(changes, []);
  assert.ok(path.move({ x: 1, y: 1 }));
  assert.equal(changes[0].keyframes.y.length, 32);
  clip.effects.keyframes = {};
  clip.effects.keyframeOffset = 172799;
  assert.equal(positionTrack(editor, 122, 24).add(), false);
  assert.ok(positionTrack(editor, 121, 24).add({ x: 10, y: -10 }));
  assert.deepEqual(changes[1].keyframes, {
    x: [{ frame: 172800, value: 10 }],
    y: [{ frame: 172800, value: -10 }],
  });
});

test('路径删除只作用于片内同帧的两轴，清空最后的点时连同偏移一起移除', () => {
  const { editor, clip, changes } = setup();
  clip.effects.keyframes = { x: [{ frame: 14, value: 0 }], y: [{ frame: 15, value: 1 }] };
  assert.equal(positionTrack(editor, 119, 30).remove(), false);
  assert.ok(positionTrack(editor, 120, 30).remove());
  assert.deepEqual(changes, [{ keyframes: { x: [{ frame: 14, value: 0 }] } }]);
  clip.effects.keyframes = { x: [{ frame: 15, value: 0 }], y: [{ frame: 15, value: 1 }] };
  assert.ok(positionTrack(editor, 120, 30).remove());
  assert.deepEqual(changes[1], { keyframes: undefined, keyframeOffset: undefined });
});

test('长片段曲线取样覆盖两轴错开和片外保持跳变，不为每一帧建点', () => {
  const x = [
    { frame: -8, value: 1, curve: 'hold' },
    { frame: 3, value: 2 },
    { frame: 4, value: 3 },
  ];
  const y = [
    { frame: 4, value: 2, curve: 'hold' },
    { frame: 400000, value: 3 },
  ];
  const samples = graphSamples(-5, 400006, x, y);
  assert.ok(samples.length < 160);
  assert.equal(samples[0].frame, -5);
  assert.equal(samples.at(-1).frame, 400000);
  assert.deepEqual(
    samples.filter((item) => item.jump).map((item) => item.frame),
    [3, 400000]
  );
  assert.deepEqual(
    samples.filter((item) => item.key).map((item) => item.frame),
    [3, 4, 400000]
  );
  assert.ok(samples.some((item) => item.frame === 2) && samples.some((item) => item.frame === 399999));
  assert.deepEqual(
    graphSamples(7, 1).map((item) => item.frame),
    [7]
  );
});

test('长片段中的短贝塞尔区间仍显示中间轨迹，跨裁剪边界只采样可见部分', () => {
  const x = [
    { frame: -10, value: -90, curve: 'bezier' },
    { frame: 10, value: 0 },
    { frame: 25, value: 20, curve: 'bezier' },
    { frame: 45, value: 70 },
  ];
  const y = [
    { frame: 399990, value: 40, curve: 'bezier' },
    { frame: 400010, value: 100 },
  ];
  const samples = graphSamples(0, 400001, x, y);
  for (const [from, to] of [
    [0, 10],
    [25, 45],
    [399990, 400000],
  ]) {
    assert.ok(samples.filter(({ frame }) => frame > from && frame < to).length >= 4);
  }
  assert.equal(samples[0].frame, 0);
  assert.equal(samples.at(-1).frame, 400000);
  assert.equal(samples.filter(({ key }) => key).length, 4);
});

test('跨通道整组移动只写一次，能占用同时移走的旧帧，原有插值、片外点和未选点可往返', () => {
  const { editor, clip, changes } = setup([
    { frame: 2, value: 95 },
    { frame: 15, value: 100, curve: 'bezier', ease: [0.2, 0.6, 0.8, 0.9] },
    { frame: 25, value: 150, curve: 'hold' },
    { frame: 80, value: 125 },
  ]);
  clip.effects.reverse = true;
  clip.effects.ramp = 'fastMiddle';
  clip.effects.keyframes.x = [{ frame: 35, value: -7 }];
  const before = structuredClone(clip);
  const channels = channelsFor(false, true);
  const batch = keyframeBatch(editor, channels, 25);
  const selection = [
    { channel: 'scale', frame: 15 },
    { channel: 'scale', frame: 25 },
    { channel: 'volume', frame: 25 },
  ];
  const move = batch.move(selection, 10);
  assert.equal(move.problem, undefined);
  assert.deepEqual(changes, []);
  move.commit();
  assert.equal(changes.length, 1);
  assert.deepEqual(clip, before);
  assert.deepEqual(changes[0], {
    keyframes: {
      scale: [
        { frame: 2, value: 95 },
        { frame: 25, value: 100, curve: 'bezier', ease: [0.2, 0.6, 0.8, 0.9] },
        { frame: 35, value: 150, curve: 'hold' },
        { frame: 80, value: 125 },
      ],
      volume: [{ frame: 35, value: -6 }],
      x: [{ frame: 35, value: -7 }],
    },
  });
  clip.effects.keyframes = JSON.parse(JSON.stringify(changes[0].keyframes));
  const restore = keyframeBatch(editor, channels, 25).move(move.selection, -10);
  restore.commit();
  assert.deepEqual(changes[1].keyframes, before.effects.keyframes);
});

test('锁定、关闭效果或禁用片段都不接受增删、数值、时间和曲线写入', () => {
  for (const disable of [
    (editor) => {
      editor.disabled = true;
    },
    (editor) => {
      editor.clip.effects.disabled = true;
    },
    (editor) => {
      editor.clip.disabled = true;
    },
  ]) {
    const { editor, changes } = setup([
      { frame: 15, value: 80, curve: 'bezier' },
      { frame: 45, value: 140 },
    ]);
    disable(editor);
    const track = keyframeTrack(editor, 'scale', 123);
    assert.ok(track.disabled);
    track.add(123);
    track.move(5);
    track.setValue(170);
    track.setCurve('hold');
    track.setEase([0, 1, 0.8, 0.9]);
    track.remove();
    assert.deepEqual(changes, []);
  }
});

test('任一通道发生碰撞、越界、只读、片外或过期选点时整组不写入', () => {
  const { editor, clip, changes } = setup([
    { frame: 5, value: 130 },
    { frame: 15, value: 110 },
    { frame: 74, value: 180 },
  ]);
  clip.effects.keyframes.volume.push({ frame: 30, value: -2 });
  const channels = channelsFor(false, true);
  const first = { channel: 'scale', frame: 15 };
  const volume = { channel: 'volume', frame: 25 };
  const selection = [first, volume];
  const batch = keyframeBatch(editor, channels, 25);
  for (const delta of [0, -1, 5, 50, 0.1, NaN, Infinity]) {
    assert.ok(batch.move(selection, delta).problem, String(delta));
  }
  for (const invalid of [[], [first, first], [first, { ...volume, frame: 33 }], [{ ...first, frame: 5 }]]) {
    assert.ok(batch.move(invalid, 11).problem);
  }
  assert.ok(keyframeBatch(editor, channelsFor(false, false), 25).move(selection, 1).problem);
  for (const layer of [editor, clip, clip.effects]) {
    layer.disabled = true;
    assert.ok(keyframeBatch(editor, channels, 25).move(selection, 1).problem);
    layer.disabled = false;
  }
  clip.effects.keyframeOffset = 179999;
  clip.effects.keyframes.scale = [{ frame: 180000, value: 110 }];
  assert.ok(keyframeBatch(editor, channels, 25).move([{ ...first, frame: 180000 }], 1).problem);
  assert.deepEqual(changes, []);
});

test('预设从最早选点起算，跨帧率贴到播放头，负偏移与变速片段不再换算素材时钟', () => {
  const source = setup([
    { frame: 1, value: 130 },
    { frame: 15, value: 100, curve: 'bezier', ease: [0.12, 0.3, 0.45, 0.9] },
    { frame: 40, value: 130, curve: 'hold' },
    { frame: 80, value: 140 },
  ]);
  const channels = channelsFor(false, true);
  const preset = keyframeBatch(source.editor, channels, 25).copy([
    { channel: 'volume', frame: 25 },
    { channel: 'scale', frame: 40 },
    { channel: 'scale', frame: 15 },
  ]);
  assert.deepEqual(source.changes, []);
  assert.equal(preset.fps, 25);
  assert.deepEqual(
    preset.points.map(({ channel, frame }) => [channel, frame]),
    [
      ['scale', 0],
      ['scale', 25],
      ['volume', 10],
    ]
  );
  source.clip.effects.keyframes.scale[1].ease[0] = 0;
  const { clip, editor, changes } = setup([]);
  clip.effects.keyframeOffset = -12;
  clip.effects.reverse = true;
  clip.effects.ramp = 'slowMiddle';
  clip.sourceDuration = 150;
  const before = structuredClone(clip);
  const batch = keyframeBatch(editor, channels, 50);
  const paste = batch.apply(preset, clip.start + 3);
  assert.equal(paste.problem, undefined);
  paste.commit();
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0], {
    keyframes: {
      scale: [
        { frame: -9, value: 100, curve: 'bezier', ease: [0.12, 0.3, 0.45, 0.9] },
        { frame: 41, value: 130, curve: 'hold' },
      ],
      volume: [
        { frame: 11, value: -6 },
        { frame: 25, value: -6 },
      ],
    },
  });
  assert.deepEqual(clip, before);
  changes[0].keyframes.scale[0].ease[1] = 0;
  batch.apply(preset, clip.start + 4).commit();
  assert.deepEqual(changes[1].keyframes.scale[0].ease, [0.12, 0.3, 0.45, 0.9]);
  assert.deepEqual(paste.selection, [
    { channel: 'scale', frame: -9 },
    { channel: 'scale', frame: 41 },
    { channel: 'volume', frame: 11 },
  ]);
});

test('预设整组校验目标通道、容量、时基、控点和舍入碰撞，失败时不覆盖也不部分粘贴', () => {
  const { editor, clip, changes } = setup([{ frame: 20, value: 130 }]);
  const before = structuredClone(clip);
  const channels = channelsFor(false, true);
  const scale = { channel: 'scale', frame: 0, value: 125 };
  const volume = { channel: 'volume', frame: 10, value: -7, curve: 'hold' };
  const preset = { fps: 24, points: [scale, volume] };
  const batch = keyframeBatch(editor, channels, 24);
  assert.match(batch.apply(preset, 120).problem, /音量/);
  assert.match(batch.apply(preset, 125).problem, /缩放/);
  for (const at of [119, 170, 179, 180, 122.5, NaN]) assert.ok(batch.apply(preset, at).problem);
  for (const bad of [
    { fps: 60, points: [scale, { ...scale, frame: 1 }] },
    { fps: 24, points: [] },
    { fps: 0, points: [scale] },
    { fps: 24, points: [{ ...scale, frame: -1 }] },
    { fps: 24, points: [{ ...scale, value: NaN }] },
    { fps: 24, points: [{ ...scale, value: 301 }] },
    { fps: 24, points: [{ ...scale, curve: 'jump' }] },
    { fps: 24, points: [{ ...scale, curve: 'bezier', ease: [0.8, 0, 0.1, 1] }] },
    { fps: 24, points: [{ ...scale, ease: [0, 1, 0.5] }] },
  ])
    assert.ok(batch.apply(bad, 121).problem);
  assert.ok(keyframeBatch(editor, channelsFor(false, false), 24).apply(preset, 121).problem);
  assert.ok(keyframeBatch(editor, channelsFor(true, true), 24).apply(preset, 121).problem);
  for (const layer of [editor, clip, clip.effects]) {
    layer.disabled = true;
    assert.ok(keyframeBatch(editor, channels, 24).apply(preset, 121).problem);
    delete layer.disabled;
  }
  assert.deepEqual(clip, before);
  clip.effects.keyframes.scale = Array.from({ length: 32 }, (_, frame) => ({
    frame: 100 + frame,
    value: 120,
  }));
  assert.match(keyframeBatch(editor, channels, 24).apply(preset, 121).problem, /32/);
  clip.effects.keyframeOffset = 172799;
  clip.effects.keyframes = {};
  assert.ok(keyframeBatch(editor, channels, 24).apply(preset, 120).problem);
  assert.deepEqual(changes, []);
});

test('曲线图分清下降、保持跳变与贝塞尔，速度按相邻工程帧的实际差值计算', () => {
  const start = { frame: -2, value: 150 };
  const end = { frame: 2, value: 50 };
  const linear = curveSamples(start, end, 25);
  assert.deepEqual(linear.values, [150, 125, 100, 75, 50]);
  assert.deepEqual(linear.speeds, [-625, -625, -625, -625]);
  const held = curveSamples({ ...start, curve: 'hold' }, end, 50);
  assert.deepEqual(held.values, [150, 150, 150, 150, 50]);
  assert.deepEqual(held.speeds, [0, 0, 0, -5000]);
  const eased = curveSamples({ ...start, curve: 'bezier', ease: [0.2, 0, 0.8, 1] }, end, 25);
  assert.ok(Math.abs(eased.values[2] - 100) < 0.00001);
  assert.ok(eased.speeds[0] > -625);
  assert.ok(eased.speeds[1] < -625);
  const long = curveSamples({ ...start, curve: 'hold' }, { ...end, frame: 400000 }, 60);
  assert.ok(long.values.length <= 129);
  assert.equal(long.values.at(-1), 50);
  assert.equal(long.speeds.at(-1), -6000);
  const single = curveSamples(start, { frame: -1, value: 150 }, 24);
  assert.deepEqual(single.speeds, [0]);
});

test('在贝塞尔段按播放头取样加点，左右仍为贝塞尔且旧曲线逐帧不漂移', async () => {
  const { sampleKeyframes } = await import('@/pages/smartEdit/lib/timelineInteraction/runtime.ts');
  for (const ease of [undefined, [0, 0, 0, 1], [0.4, 0, 0.6, 1], [0.8, 0.6, 0.95, 0.7]]) {
    const points = [
      { frame: 15, value: 180, curve: 'bezier', ...(ease && { ease }) },
      { frame: 65, value: 70, curve: 'hold' },
    ];
    const { editor, changes } = setup(points);
    const before = structuredClone(points);
    const track = keyframeTrack(editor, 'scale', 140, undefined, 25);
    assert.equal(track.add(sampleKeyframes(points, 35, 100)), true);
    assert.equal(changes.length, 1);
    const updated = changes[0].keyframes.scale;
    assert.deepEqual(
      updated.map(({ curve }) => curve),
      ['bezier', 'bezier', 'hold']
    );
    for (let frame = 15; frame <= 65; frame++) {
      assert.ok(
        Math.abs(sampleKeyframes(points, frame, 0) - sampleKeyframes(updated, frame, 0)) < 0.00001,
        String(frame)
      );
    }
    assert.deepEqual(points, before);
  }
});

test('相同帧在不同通道复用同一个点对象时，不能误删未选的同帧点', () => {
  const shared = { frame: 15, value: 42, curve: 'linear' };
  const { clip, editor, changes } = setup([shared]);
  clip.effects.keyframes.x = [shared, { frame: 25, value: -5 }];
  const plan = keyframeBatch(editor, channelsFor(false, true), 30).move(
    [
      { channel: 'scale', frame: 15 },
      { channel: 'x', frame: 25 },
    ],
    1
  );
  plan.commit();
  assert.deepEqual(changes[0].keyframes.x, [shared, { frame: 26, value: -5 }]);
  assert.deepEqual(changes[0].keyframes.scale, [{ ...shared, frame: 16 }]);
});

test('片外贝塞尔起点或超出原生范围的分段控点会提示，仍可加点且不写非法曲线', async () => {
  const { sampleKeyframes } = await import('@/pages/smartEdit/lib/timelineInteraction/runtime.ts');
  for (const start of [
    { frame: 5, value: 120, curve: 'bezier' },
    { frame: 15, value: 120, curve: 'bezier', ease: [0.25, 1, 0.75, 0] },
  ]) {
    const points = [start, { frame: 55, value: 150 }];
    const { editor, changes } = setup(points);
    const track = keyframeTrack(editor, 'scale', 150, undefined, 30);
    assert.match(track.addWarning, /重新插值/);
    assert.ok(track.add(sampleKeyframes(points, track.frame, 100)));
    const updated = changes[0].keyframes.scale;
    assert.deepEqual(updated[0], start);
    assert.equal(updated[1].curve, 'bezier');
    assert.ok(updated[1].ease.every((value) => value >= 0 && value <= 1));
  }
});

test('六通道满载可移动并按原生工程时基重开，预设换算引发同帧碰撞时给出可操作的原因', async () => {
  const { emptyTimeline } = await import('@/domain/timeline');
  const { readTimeline } = await import('@/domain/timelineBook');
  const { visibleKeyframes } = await import('./batch.ts');
  const channels = channelsFor(false, true);
  for (const fps of [24, 25, 30, 50, 60]) {
    const { clip, editor, changes } = setup();
    Object.assign(clip, { asset: 'synthetic', track: 'v1', fade_in: 0, fade_out: 0 });
    clip.effects.keyframeOffset = -20;
    clip.effects.keyframes = Object.fromEntries(
      channels.map((channel) => [
        channel,
        Array.from({ length: 32 }, (_, index) => ({
          frame: index - 20,
          value: channel === 'volume' ? -1 - index : 10 + index,
          curve: ['linear', 'bezier', 'hold'][index % 3],
          ...(index % 3 === 1 && { ease: [0.3, 0, 0.7, 1] }),
        })),
      ])
    );
    const selection = visibleKeyframes(clip, channels);
    assert.equal(selection.length, 192);
    const batch = keyframeBatch(editor, channels, fps);
    const move = batch.move(selection, 28);
    move.commit();
    const timeline = {
      ...emptyTimeline(fps),
      clips: [{ ...clip, effects: { ...clip.effects, ...changes[0] } }],
    };
    const reopened = readTimeline(JSON.parse(JSON.stringify(timeline))).clips[0];
    keyframeBatch({ ...editor, clip: reopened }, channels, fps)
      .move(move.selection, -28)
      .commit();
    assert.deepEqual(changes[1].keyframes, clip.effects.keyframes);
    if (fps === 60) {
      const target = setup();
      target.clip.effects.keyframes = {};
      const paste = keyframeBatch(target.editor, channels, 24).apply(batch.copy(selection), 120);
      assert.match(paste.problem, /帧率/);
      assert.deepEqual(target.changes, []);
    }
  }
});
