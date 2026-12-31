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
const { bindMotion } = await import('@/domain/visualIntelligence');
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

test('主轨波纹删除会剪掉嵌套序列的对应源帧，保留两侧取材与层级', () => {
  const timeline = project();
  timeline.nested = [
    { id: 'scene', sourceId: 'concert', start: 30, in: 10, duration: 150, volumeDb: -6 },
    { id: 'over', sourceId: 'news', start: 78, in: 6, duration: 24 },
  ];
  const plan = planRipple(timeline, normalizeEditing(), assets, 'middle', 'delete');
  assert.deepEqual(
    plan.timeline.nested.map((item) => [item.sourceId, item.start, item.in, item.duration, item.volumeDb]),
    [
      ['concert', 30, 10, 30, -6],
      ['concert', 60, 100, 60, -6],
    ]
  );
  assert.equal(new Set(plan.timeline.nested.map((item) => item.id)).size, 2);
  assert.equal(timeline.nested[0].duration, 150);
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

test('同步锁区分旧工程、显式退出随动和辅助轨驱动主轨，原工程不被改写', () => {
  const existing = project();
  const optedOut = toggleTrack(toggleTrack(existing, 'v2', 'syncLocked'), 'v2', 'syncLocked');
  assert.equal(optedOut.tracks.at(-1).syncLocked, false);
  const cut = planRipple(optedOut, normalizeEditing(), assets, 'middle', 'delete');
  assert.equal(cut.timeline.clips.find((item) => item.id === 'cutaway').start, 120);
  assert.deepEqual(cut.movedTracks, [existing.tracks[1].name]);
  const timeline = toggleTrack(existing, 'v1', 'syncLocked');
  timeline.clips = existing.clips.filter((item) => item.id !== 'middle');
  timeline.markers = [{ id: 'm', frame: 150, label: '尾', color: '#112233' }];
  const editing = normalizeEditing({ captions: [{ id: 'a', start: 4, end: 5, text: '片尾' }] });
  timeline.clips.push(clip('anchor', 0, 'v2'));
  const plan = planRipple(timeline, editing, assets, 'cutaway', 'gap');
  assert.equal(plan.timeline.clips.find((item) => item.id === 'last').start, 60);
  assert.equal(plan.timeline.markers[0].frame, 90);
  assert.equal(plan.editing.captions[0].start, 2);
  assert.equal(existing.tracks[1].syncLocked, undefined);
  assert.equal(timeline.markers[0].frame, 150);
});

test('辅助轨波纹带动关联的后段音画和编组，不能越过硬锁、退出随动或跨剪点成员', () => {
  const timeline = project();
  timeline.clips = [
    clip('front', 0, 'v2'),
    clip('next', 60, 'v2'),
    { ...clip('audio', 67, 'a1'), detachedFrom: 'next', splitLinked: true, groupId: 'g' },
    { ...clip('peer', 90), groupId: 'g' },
  ];
  const plan = () => planRipple(timeline, normalizeEditing(), assets, 'front', 'delete');
  assert.deepEqual(
    plan().timeline.clips.map((item) => item.start),
    [0, 7, 30]
  );
  timeline.tracks[0].locked = true;
  assert.throws(plan, /联动|关联/);
  timeline.tracks[0].locked = false;
  timeline.tracks[1].syncLocked = false;
  assert.throws(plan, /联动|关联|编组/);
  delete timeline.tracks[1].syncLocked;
  timeline.clips[3].start = 35;
  assert.throws(plan, /联动|关联|编组/);
  assert.equal(timeline.clips[1].start, 60);
});

test('同步轨跨越收拢区时先拦截，辅助轨删除关联成员也不能静默拆开', () => {
  const timeline = toggleTrack(project(), 'a1', 'syncLocked');
  assert.throws(() => planRipple(timeline, normalizeEditing(), assets, 'middle', 'delete'), /同步锁/);
  const other = project();
  other.clips[3].groupId = 'g';
  other.clips[2].groupId = 'g';
  assert.throws(() => planRipple(other, normalizeEditing(), assets, 'cutaway', 'delete'), /关联|编组/);
});

test('闭合关联片段前的间隙允许整组移动，仍保护最后一段', () => {
  const timeline = project();
  timeline.clips = [
    { ...clip('moved', 120, 'v2'), groupId: 'same' },
    { ...clip('peer', 120), groupId: 'same' },
  ];
  const plan = planRipple(timeline, normalizeEditing(), assets, 'moved', 'gap');
  assert.deepEqual(
    plan.timeline.clips.map((item) => item.start),
    [0, 0]
  );
  const single = project();
  single.clips = [clip('only', 0)];
  assert.throws(() => planRipple(single, normalizeEditing(), assets, 'only', 'delete'), /至少保留/);
});

test('硬锁优先于已开启的同步锁，禁止静默让随动轨落在原位', () => {
  const timeline = toggleTrack(project(), 'v2', 'syncLocked');
  timeline.tracks.at(-1).locked = true;
  assert.throws(() => planRipple(timeline, normalizeEditing(), assets, 'middle', 'delete'), /同步锁.*锁定/);
});

test('图文和附加字幕在主轨波纹后按同一剪点位移，跨句只裁时间保留原文', () => {
  const timeline = project();
  const layer = {
    id: 'price',
    kind: 'text',
    text: '示例价格',
    align: 'center',
    fontSize: 7,
    color: '#ffffff',
    x: 50,
    y: 50,
    width: 70,
    height: 20,
    opacity: 100,
    start: 100,
    duration: 80,
  };
  timeline.graphics = [layer, { ...layer, id: 'gone', start: 60, duration: 40 }];
  const editing = normalizeEditing({
    caption_tracks: [
      {
        id: 'en',
        language: 'en',
        label: '字幕',
        enabled: true,
        captions: [
          { id: 'inside', start: 2.2, end: 3.8, text: 'cut' },
          { id: 'held', start: 3.9, end: 5, text: 'retained' },
          { id: 'later', start: 5, end: 6, text: 'later' },
        ],
      },
    ],
  });
  const plan = planRipple(timeline, editing, assets, 'middle', 'delete');
  assert.deepEqual(plan.timeline.graphics, [{ ...layer, start: 60, duration: 60 }]);
  assert.deepEqual(
    plan.editing.caption_tracks[0].captions.map(({ start, end, text }) => [start, end, text]),
    [
      [2, 3, 'retained'],
      [3, 4, 'later'],
    ]
  );
  assert.equal(timeline.graphics.length, 2);
  assert.equal(editing.caption_tracks[0].captions.length, 3);
});

test('主片后独立图文有有效时长，片尾字幕可用且纯图文有独立时钟', async () => {
  const { timelineFrames } = await import('../../packages/editor-core/src/timeline.ts');
  const { subtitleReview } = await import('../../packages/editor-core/src/multitrack.ts');
  const timeline = project();
  timeline.graphics = [{ id: 'credit', kind: 'text', text: '片尾', start: 180, duration: 90 }];
  assert.equal(timelineFrames(timeline), 270);
  assert.equal(subtitleReview(timeline, assets, [{ start: 6, end: 9, text: '字幕' }]), '');
  assert.match(subtitleReview(timeline, assets, [{ start: 6, end: 9.5, text: '太长' }]), /超出/);
});

test('跟踪结果映射到画布并保留图文源帧，局部模糊只作用于框选区域，防抖保留声音', async () => {
  const { validateGraphics, splitClip } = await import('../../packages/editor-core/src/timeline.ts');
  const input = project();
  input.width = 1920;
  input.height = 1080;
  const video = input.clips[1];
  const result = {
    clipId: video.id,
    kind: 'track',
    width: 1920,
    height: 1080,
    box: { width: 14, height: 10 },
    samples: [
      { frame: 0, x: 30, y: 50, confidence: 1 },
      { frame: 30, x: 40, y: 55, confidence: 0.82 },
      { frame: 59, x: 50, y: 60, confidence: 1 },
    ],
  };
  const before = structuredClone(input);
  const tagged = bindMotion(input, result, { kind: 'label', text: '主角', strength: 75 });
  const title = tagged.graphics[0];
  assert.equal(title.start, 60);
  assert.equal(title.duration, 60);
  assert.equal(title.motionPath.length, 3);
  assert.equal(title.motionPath.at(-1).x, 20);
  assert.equal(validateGraphics(tagged.graphics, 30).length, 1);
  assert.throws(() => validateGraphics([{ ...title, motionPath: [{ frame: -1, x: 0, y: 3 }] }], 30));
  const hidden = bindMotion(input, result, { kind: 'blur', strength: 16 });
  const keys = hidden.clips[1].effects.regionMask.keyframes;
  assert.equal(keys.at(-1).frame, 59);
  assert.equal(keys[0].points[0].x, 23);
  const sliced = splitClip(hidden, video.id, 85);
  const right = sliced.clips.find((item) => item.track === 'v1' && item.start === 85);
  assert.equal(right.effects.regionMask.keyframes[0].frame, 0);
  assert.ok(Math.abs(right.effects.regionMask.keyframes[0].points[0].x - 31.33333333) < 0.0001);
  const smoothed = bindMotion(
    input,
    {
      ...result,
      kind: 'stabilize',
      samples: [
        { frame: 0, x: 50, y: 50, confidence: 1 },
        { frame: 3, x: 52, y: 49, confidence: 0.9 },
        { frame: 59, x: 50, y: 50, confidence: 1 },
      ],
    },
    { kind: 'stabilize', strength: 100 }
  );
  assert.ok(smoothed.clips[1].effects.keyframes.x[1].value < 0);
  assert.ok(smoothed.clips[1].effects.keyframes.scale[0].value > 100);
  assert.equal(smoothed.clips[1].volume_db, video.volume_db);
  assert.deepEqual(input, before);
  input.tracks[1].locked = true;
  assert.throws(() => bindMotion(input, result, { kind: 'blur', strength: 10 }));
});

test('从片头或片尾拖短后，保留帧沿用同一段推拉进度和原关键帧', () => {
  const timeline = project();
  for (const media of [{}, { sourceDuration: 120 }]) {
    const current = {
      ...timeline.clips[1],
      ...media,
      effects: { motion: 'in', scale: 150, keyframes: { x: [{ frame: 21, value: 18 }] }, keyframeOffset: 4 },
    };
    const head = adjustClip(timeline, current, 'left', 5, fast, assets.main);
    assert.deepEqual(
      [
        head.start,
        head.duration,
        head.effects.motionOffset,
        head.effects.motionLength,
        head.effects.keyframeOffset,
      ],
      [70, 50, 10, 60, 14]
    );
    const tail = adjustClip(timeline, head, 'right', -3, fast, assets.main);
    assert.deepEqual(
      [tail.start, tail.duration, tail.effects.motionOffset, tail.effects.motionLength],
      [70, 44, 10, 60]
    );
    const tailOnly = adjustClip(timeline, current, 'right', -3, fast, assets.main);
    assert.equal(tailOnly.effects.motionLength, 60);
    assert.equal(current.effects.motionLength, undefined);
  }
});

test('直接拖动转场与右键一致，关键帧、定格和运镜不因重叠改变，收拢到零清除转场样式', () => {
  const timeline = project();
  const incoming = {
    ...timeline.clips[1],
    start: 50,
    in: 10,
    duration: 70,
    fade_in: 10,
    effects: {
      transition: 'wipe',
      freeze: 18,
      motion: 'out',
      motionOffset: 9,
      motionLength: 90,
      keyframes: { x: [{ frame: 10, value: 10 }] },
      keyframeOffset: 2,
    },
  };
  timeline.clips[1] = incoming;
  const next = adjustClip(timeline, incoming, 'transition', -3, fast, assets.main);
  assert.deepEqual([next.start, next.duration, next.in, next.fade_in], [44, 76, 4, 16]);
  assert.equal(next.in + next.effects.freeze, 28);
  assert.equal(next.effects.keyframeOffset, -4);
  assert.equal(next.effects.motionOffset, 3);
  assert.equal(next.effects.motionLength, 90);
  assert.equal(clipProblem(timeline, incoming, next, assets.main), '');
  const closed = adjustClip(timeline, incoming, 'transition', 5, fast, assets.main);
  assert.equal(closed.effects?.transition, undefined);
  assert.equal(closed.in + closed.effects.freeze, 28);
});

test('拖动片头保留定格对应的真实源帧，禁止切掉定格源帧和越过运镜余量', () => {
  const timeline = project();
  const current = { ...timeline.clips[1], effects: { freeze: 14 } };
  const next = adjustClip(timeline, current, 'left', 5, fast, assets.main);
  assert.equal(next.in + next.effects.freeze, 44);
  const past = adjustClip(timeline, current, 'left', 10, fast, assets.main);
  assert.match(clipProblem(timeline, current, past, assets.main), /定格/);
  const pan = {
    ...current,
    start: 70,
    duration: 50,
    effects: { motion: 'pulse', motionOffset: 3, motionLength: 60 },
  };
  timeline.clips[1] = pan;
  const allowed = adjustClip(timeline, pan, 'left', -1.5, fast, assets.main);
  assert.equal(clipProblem(timeline, pan, allowed, assets.main), '');
  assert.deepEqual([allowed.start, allowed.effects.motionOffset], [67, 0]);
  const extended = adjustClip(timeline, pan, 'left', -4, fast, assets.main);
  assert.match(clipProblem(timeline, pan, extended, assets.main), /运镜/);
});

test('变速片段裁边后定格仍引用同一源帧，若新的采样位置不可达须提示', () => {
  const timeline = project();
  const current = { ...timeline.clips[1], sourceDuration: 90, effects: { freeze: 9 } };
  const head = adjustClip(timeline, current, 'left', 0.5, fast, assets.main);
  assert.equal(head.in + Math.floor((head.effects.freeze * head.sourceDuration) / head.duration), 43);
  const other = { ...current, effects: { freeze: 2 } };
  const unreachable = adjustClip(timeline, other, 'left', 0.5, fast, assets.main);
  assert.match(clipProblem(timeline, other, unreachable, assets.main), /定格/);
});
