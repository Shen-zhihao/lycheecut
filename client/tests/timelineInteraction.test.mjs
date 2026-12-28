// 用内存工程验证时间线控件写回的源帧、联动范围和编辑边界。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { validClipOverlaps } from '../../packages/renderer/runtime/timelineBounds.js';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href,
    };
  },
});
const { emptyTimeline } = await import('@/domain/timeline');
const { transcriptSource } = await import('@/domain/multitrack');
const {
  adjustClip,
  clipProblem,
  editingRows,
  volumePosition,
  loopFrames,
  markerAt,
  planRipple,
  setRangePoint,
  snapStart,
  toggleTrack,
  trackAudible,
} = await import('@/pages/smartEdit/lib/timelineInteraction');
hooks.deregister();

const assets = {
  main: { asset_id: 'a', kind: 'video', name: '主片', duration: 10, has_audio: true },
  score: { asset_id: 'b', kind: 'audio', name: '配乐', duration: 10 },
};
function clip(id, start, track = 'v1') {
  return {
    id,
    track,
    start,
    asset: track === 'a1' ? 'score' : 'main',
    in: 30,
    duration: 60,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  };
}
function project() {
  const timeline = emptyTimeline();
  timeline.tracks.push({ ...timeline.tracks[1], id: 'v2', name: '补画面' });
  timeline.clips = [
    clip('first', 0),
    clip('middle', 60),
    clip('last', 120),
    clip('cutaway', 120, 'v2'),
    { ...clip('music', 0, 'a1'), duration: 180 },
  ];
  timeline.transcriptSource = transcriptSource(timeline, assets);
  return timeline;
}
const fast = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] }, 6);

test('源帧设入出点，O 包含当前帧，变速后循环使用输出半开区间', () => {
  const timeline = setRangePoint(setRangePoint(project(), 'in', 30), 'out', 119);
  assert.equal(timeline.inFrame, 30);
  assert.equal(timeline.outFrame, 120);
  assert.deepEqual(loopFrames(timeline, fast), { start: 15, end: 60 });
  assert.equal(setRangePoint(timeline, 'in', 121).outFrame, undefined);
  assert.equal(setRangePoint(timeline, 'out', 29).inFrame, undefined);
  assert.equal(loopFrames(setRangePoint(timeline, 'clear', 0), fast), undefined);
  assert.deepEqual(loopFrames({ ...timeline, inFrame: 179, outFrame: 180 }, fast), { start: 89, end: 90 });
});

test('标记使用源帧，同帧再次标记保留已命名的颜色和标识', () => {
  const timeline = project();
  const marker = markerAt(timeline, 90);
  assert.equal(marker.frame, 90);
  assert.match(marker.color, /^#[a-f0-9]{6}$/i);
  const named = { ...marker, label: '核对口型', color: '#996633' };
  timeline.markers = [named];
  assert.equal(markerAt(timeline, 90), named);
  assert.notEqual(markerAt(timeline, 91).id, named.id);
});

test('独奏不覆盖其他轨道的静音偏好，视频原声与音轨共同参与独奏', () => {
  const timeline = project();
  const first = toggleTrack(timeline, 'v2', 'muted');
  const solo = toggleTrack(first, 'a1', 'solo');
  assert.deepEqual(
    solo.tracks.map((track) => trackAudible(solo, track)),
    [true, false, false]
  );
  const both = toggleTrack(solo, 'v1', 'solo');
  assert.deepEqual(
    both.tracks.map((track) => trackAudible(both, track)),
    [true, true, false]
  );
  const reset = toggleTrack(toggleTrack(both, 'v1', 'solo'), 'a1', 'solo');
  assert.deepEqual(
    reset.tracks.map((track) => trackAudible(reset, track)),
    [true, true, false]
  );
  assert.equal(
    timeline.tracks.some((track) => track.muted || track.solo),
    false
  );
});

test('锁定源轨和目标轨均拦截编辑，解锁后仍校验轨道类型、素材余量及重叠', () => {
  const timeline = toggleTrack(project(), 'v2', 'locked');
  const [first, middle, , cutaway] = timeline.clips;
  assert.ok(clipProblem(timeline, cutaway, { ...cutaway, volume_db: -9 }, assets.main));
  assert.ok(clipProblem(timeline, first, { ...first, track: 'v2' }, assets.main));
  assert.ok(clipProblem(timeline, first, { ...first, track: 'a1' }, assets.main));
  assert.ok(clipProblem(timeline, middle, { ...middle, start: 58 }, assets.main));
  assert.ok(clipProblem(timeline, middle, { ...middle, in: 241 }, assets.main));
  assert.equal(
    clipProblem(toggleTrack(timeline, 'v2', 'locked'), first, { ...first, track: 'v2' }, assets.main),
    ''
  );
});

test('音量线和淡变以按下时的片段为基准，限制音量、对侧淡变和素材长度', () => {
  const timeline = project();
  const source = { ...timeline.clips[1], fade_out: 5 };
  const drag = (mode, delta) => adjustClip(timeline, source, mode, delta, fast, assets.main);
  assert.equal(drag('volume', 0.25).volume_db, -15);
  assert.equal(drag('volume', -200).volume_db, 12);
  assert.equal(drag('volume', 200).volume_db, -60);
  assert.equal(drag('fade_in', 6).fade_in, 12);
  assert.equal(drag('fade_in', 100).fade_in, 55);
  assert.equal(drag('fade_out', 5).fade_out, 0);
  assert.equal(drag('right', 200).duration, 270);
  assert.equal(drag('left', 200).duration, 1);
  assert.equal(drag('move', -100).start, 0);
  assert.equal(source.fade_in, 0);
});

test('拖入叠化左边缘时保留末帧和素材对齐，不能超过素材余量', () => {
  const timeline = project();
  const incoming = {
    ...timeline.clips[1],
    start: 50,
    in: 10,
    duration: 70,
    fade_in: 10,
    effects: { transition: 'wipe' },
  };
  timeline.clips[1] = incoming;
  const next = adjustClip(timeline, incoming, 'transition', -30, fast, assets.main);
  assert.deepEqual([next.start, next.in, next.duration, next.fade_in], [40, 0, 80, 20]);
  assert.equal(next.effects.transition, 'wipe');
  assert.ok(validClipOverlaps(timeline.clips.map((item) => (item.id === next.id ? next : item))));
  const closed = adjustClip(timeline, incoming, 'transition', 10, fast, assets.main);
  assert.deepEqual([closed.start, closed.in, closed.duration, closed.fade_in], [60, 20, 60, 0]);
});

test('主轨波纹删除联动空闲轨、字幕、区间、标记和全局曲线，跨剪点音乐保持不动', () => {
  const timeline = project();
  timeline.markers = [{ id: 'mark', frame: 134, label: '检查', color: '#113355' }];
  timeline.inFrame = 62;
  timeline.outFrame = 160;
  const editing = normalizeEditing({
    captions: [
      { id: 'b', start: 2, end: 4, text: '删除' },
      { id: 'c', start: 4.5, end: 6, text: '保留' },
    ],
    automation: {
      version: 1,
      points: [
        { at: 0, speed: 1, gain: 1 },
        { at: 5, speed: 2, gain: 0.5 },
      ],
    },
  });
  const before = structuredClone({ timeline, editing });
  const plan = planRipple(timeline, editing, assets, 'middle', 'delete');
  assert.deepEqual(
    plan.timeline.clips.map((item) => [item.id, item.start]),
    [
      ['first', 0],
      ['last', 60],
      ['cutaway', 60],
      ['music', 0],
    ]
  );
  assert.equal(plan.timeline.clips.at(-1), timeline.clips.at(-1));
  assert.deepEqual(plan.editing.captions, [{ id: 'c', start: 2.5, end: 4, text: '保留' }]);
  assert.equal(plan.editing.automation.points.at(-1).at, 3);
  assert.equal(plan.timeline.markers[0].frame, 74);
  assert.equal(plan.timeline.inFrame, 60);
  assert.equal(plan.timeline.outFrame, 100);
  assert.equal(plan.timeline.transcriptSource, transcriptSource(plan.timeline, assets));
  assert.deepEqual({ timeline, editing }, before);
});

test('闭合片段前的间隙跳过锁定轨，已有的字幕待核对状态不能被清掉', () => {
  const timeline = toggleTrack(project(), 'v2', 'locked');
  timeline.clips.splice(1, 1);
  timeline.transcriptSource = 'previous';
  const plan = planRipple(timeline, normalizeEditing(), assets, 'last', 'gap');
  assert.equal(plan.timeline.clips.find((item) => item.id === 'last').start, 60);
  assert.equal(plan.timeline.clips.find((item) => item.id === 'cutaway').start, 120);
  assert.equal(plan.timeline.transcriptSource, 'previous');
  assert.throws(() => planRipple(timeline, normalizeEditing(), assets, 'cutaway', 'delete'), /锁/);
  assert.throws(() => planRipple(plan.timeline, normalizeEditing(), assets, 'last', 'gap'), /间隙/);
});

test('辅助轨波纹只改变本轨，主轨和字幕保持原样', () => {
  const timeline = project();
  timeline.clips.push(clip('overlay', 60, 'v2'));
  const editing = normalizeEditing({ captions: [{ id: 'b', start: 2, end: 4, text: '保留' }] });
  const plan = planRipple(timeline, editing, assets, 'overlay', 'delete');
  assert.equal(plan.timeline.clips.find((item) => item.id === 'last').start, 120);
  assert.equal(plan.timeline.clips.find((item) => item.id === 'cutaway').start, 60);
  assert.equal(plan.editing, editing);
});

test('波纹操作不截断跨剪点台词或破坏相邻转场', () => {
  const timeline = project();
  const editing = normalizeEditing({ captions: [{ id: 'b', start: 1.9, end: 4, text: '跨界' }] });
  assert.throws(() => planRipple(timeline, editing, assets, 'middle', 'delete'), /字幕/);
  timeline.clips[1] = { ...timeline.clips[1], start: 50, fade_in: 10 };
  assert.throws(() => planRipple(timeline, normalizeEditing(), assets, 'middle', 'delete'), /转场/);
});

test('只有尾端接近标记时仍吸附，按输出像素计算变速时的距离', () => {
  const timeline = project();
  timeline.markers = [{ id: 'beat', label: '重拍', frame: 155, color: '#113355' }];
  const source = { ...timeline.clips[1], duration: 40 };
  assert.equal(snapStart(timeline, source, 109, fast, 0, 2), 115);
  assert.equal(snapStart(timeline, source, 109, fast, 0, 4), 109);
});

test('独立声音淡变不覆盖画面转场，缩短后不允许声音或定格帧越界', () => {
  const timeline = project();
  const source = { ...timeline.clips[1], fade_in: 5, effects: { audioIn: 10, audioOut: 18, freeze: 40 } };
  const changed = adjustClip(timeline, source, 'audioIn', 5, fast, assets.main);
  assert.equal(changed.effects.audioIn, 20);
  assert.equal(changed.fade_in, 5);
  assert.equal(adjustClip(timeline, source, 'audioOut', -50, fast, assets.main).effects.audioOut, 50);
  assert.ok(clipProblem(timeline, source, { ...source, duration: 40 }, assets.main));
  assert.ok(
    clipProblem(timeline, source, { ...source, effects: { audioIn: 50, audioOut: 11 } }, assets.main)
  );
});

test('倒放片段裁掉左侧时固定素材入点，裁右侧时保持素材末帧', () => {
  const timeline = project();
  const source = { ...timeline.clips[1], effects: { reverse: true } };
  const left = adjustClip(timeline, source, 'left', 5, fast, assets.main);
  assert.deepEqual([left.in, left.duration], [30, 50]);
  const right = adjustClip(timeline, source, 'right', -5, fast, assets.main);
  assert.deepEqual([right.in, right.duration], [40, 50]);
});

test('四倍速出点在输出帧中间也应包含当前画面', () => {
  const map = createTimeMap({ version: 1, points: [{ at: 0, speed: 4, gain: 1 }] }, 6);
  const timeline = setRangePoint(setRangePoint(project(), 'in', 20), 'out', 40);
  assert.deepEqual(loopFrames(timeline, map), { start: 5, end: 11 });
});

test('默认空轨已独奏或锁定时仍能找回开关，正常空轨仍然收起', () => {
  const timeline = emptyTimeline();
  assert.equal(editingRows(timeline, assets, fast, '').length, 0);
  timeline.tracks[0].solo = true;
  timeline.tracks[1].locked = true;
  const rows = editingRows(timeline, assets, fast, '');
  assert.deepEqual(
    rows.map((row) => row.id),
    ['v1', 'a1']
  );
  assert.equal(rows[1].track, timeline.tracks[0]);
});

test('素材顺序打乱后，进入转场的片段仍叠在前一个画面上', () => {
  const timeline = project();
  timeline.clips[1] = { ...timeline.clips[1], start: 50, fade_in: 10 };
  timeline.clips.reverse();
  const rows = editingRows(timeline, assets, fast, '');
  assert.deepEqual(
    rows.find((row) => row.id === 'v1').items.map((item) => item.id),
    ['first', 'middle', 'last']
  );
  assert.deepEqual(
    rows.find((row) => row.linked && row.track.id === 'v1').items.map((item) => item.id),
    ['first', 'middle', 'last']
  );
});

test('增益线的绘制位置与上下拖动的音量对应，零分贝附近可微调', () => {
  const timeline = project();
  const clip = timeline.clips[0];
  assert.equal(volumePosition(0), 0.4);
  assert.equal(adjustClip(timeline, clip, 'volume', 0.25, fast, assets.main).volume_db, -15);
  assert.equal(
    adjustClip(timeline, { ...clip, volume_db: -15 }, 'volume', -0.25, fast, assets.main).volume_db,
    0
  );
  assert.equal(adjustClip(timeline, clip, 'volume', -0.15, fast, assets.main).volume_db, 6);
});
