// 用合成片段核对关键帧写入、裁剪偏移、可见通道与贝塞尔控制点。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { channelsFor, keyframeTrack, moveHandle } from './index.ts';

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
  const extended = setup([{ frame: 108000, value: 50 }]);
  extended.clip.effects.keyframeOffset = 107990;
  const track = keyframeTrack(extended.editor, 'scale', extended.clip.start + 11);
  assert.ok(track.inside);
  assert.ok(track.addReason);
  track.add(90);
  track.move(11);
  assert.equal(extended.changes.length, 0);
  assert.equal(keyframeTrack(extended.editor, 'scale', extended.clip.start + 9).add(100), true);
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
