// 智能画面分析的取景、跟踪、语义索引及离线边界回归。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { shared } = require('./headlessCore.cjs');
const { decodeSubjectFrame, encodeSubjectFrame } = require('./runtime/subjectMask.js');

function point(frame, x, cut = false) {
  return { frame, x, y: 0.5, confidence: 1, cut };
}
test('构图按源帧平滑抖动并在硬切处立即换焦，不跨镜插值', () => {
  const { planFraming, sampleFraming } = require('./runtime/autoReframe.js');
  const points = [point(20, 0.25), point(23, 0.253), point(26, 0.249), point(29, 0.8, true), point(32, 0.81)];
  const track = planFraming(points, 'steady', 30);
  assert.equal(sampleFraming(track, 24).x, 0.25);
  assert.equal(sampleFraming(track, 28).x, 0.25);
  assert.equal(sampleFraming(track, 29).x, 0.8);
  assert.equal(sampleFraming(track, 600).x, 0.8);
  assert.ok(track.points.length <= 32);
});
test('取景速度影响跟随，弱证据保持机位，轨迹压缩仍覆盖首尾', () => {
  const { planFraming, sampleFraming, validateFraming } = require('./runtime/autoReframe.js');
  const series = Array.from({ length: 121 }, (_, i) => point(i * 5, i === 0 ? 0.2 : 0.8));
  series[2] = { ...point(10, 0), confidence: 0.03 };
  const steady = planFraming(series, 'steady', 30);
  const fast = planFraming(series, 'fast', 30);
  assert.ok(sampleFraming(fast, 5).x > sampleFraming(steady, 5).x);
  assert.ok(Math.abs(sampleFraming(fast, 10).x - sampleFraming(fast, 5).x) < 0.02);
  assert.ok(fast.points.length <= 32);
  assert.equal(fast.points.at(-1).frame, 600);
  for (const bad of [
    { points: [] },
    { points: [{ frame: 0, x: 2, y: 0 }] },
    {
      points: [
        { frame: 1, x: 0, y: 0 },
        { frame: 1, x: 1, y: 1 },
      ],
    },
    { points: [{ frame: 1, x: 1, y: 0, filename: 'x' }] },
  ])
    assert.throws(() => validateFraming(bad, 30));
});

test('重构只生成候选，保留既有调色、关键帧、字幕和音频，锁定轨不被改写', () => {
  const { applyFraming } = shared('visualEdits');
  const timeline = {
    version: 1,
    fps: 30,
    width: 1920,
    height: 1080,
    tracks: [
      { id: 'v', kind: 'video' },
      { id: 'a', kind: 'audio' },
    ],
    clips: [
      {
        id: 'v1',
        asset: 's',
        track: 'v',
        start: 0,
        in: 10,
        duration: 30,
        effects: { look: 'cool', keyframes: { x: [{ frame: 0, value: 5 }] } },
      },
      { id: 'a1', track: 'a', start: 0, in: 0, duration: 30 },
    ],
    graphics: [{ text: '标题' }],
  };
  const original = structuredClone(timeline);
  const result = applyFraming(timeline, '9:16', [
    { clipId: 'v1', track: { points: [{ frame: 10, x: 0.8, y: 0.5 }] } },
  ]);
  assert.deepEqual(timeline, original);
  assert.deepEqual([result.width, result.height], [1080, 1920]);
  assert.deepEqual(result.clips[0].effects.keyframes, timeline.clips[0].effects.keyframes);
  assert.equal(result.clips[0].effects.look, 'cool');
  assert.deepEqual(result.clips[1], timeline.clips[1]);
  assert.deepEqual(result.graphics, timeline.graphics);
  assert.ok(result.clips[0].effects.reframe);
  assert.throws(() => applyFraming(timeline, '2:0', []));
  timeline.tracks[0].locked = true;
  assert.throws(() =>
    applyFraming(timeline, '1:1', [{ clipId: 'v1', track: result.clips[0].effects.reframe }])
  );
});

test('蒙版修补只修改指定帧，支持连笔补回、擦除和越界拒绝', () => {
  const { brushSubject } = require('./runtime/subjectTracking.js');
  const blank = encodeSubjectFrame(new Uint8Array(32 * 32));
  const mask = {
    version: 1,
    width: 32,
    height: 32,
    start: 40,
    frames: [blank, blank],
    inverted: false,
    feather: 0,
    mode: 'cutout',
  };
  const filled = brushSubject(
    mask,
    41,
    [
      { x: 0.25, y: 0.5 },
      { x: 0.75, y: 0.5 },
    ],
    2,
    true
  );
  assert.equal(mask.frames[1], blank);
  assert.equal(filled.frames[0], blank);
  const data = decodeSubjectFrame(filled.frames[1], 32, 32);
  assert.equal(data[16 * 32 + 16], 255);
  assert.equal(data[3], 0);
  const erased = brushSubject(filled, 41, [{ x: 0.5, y: 0.5 }], 2, false);
  assert.equal(decodeSubjectFrame(erased.frames[1], 32, 32)[16 * 32 + 16], 0);
  assert.throws(() => brushSubject(mask, 39, [{ x: 0.5, y: 0.5 }], 1, false));
});

test('双人同框时保持框选连通主体，抑制边缘闪烁，拒绝跟丢后跳到另一人', () => {
  const { isolateSubject, stabilizeAlpha } = require('./runtime/subjectTracking.js');
  const mask = new Uint8Array(48 * 32);
  for (let y = 5; y < 25; y++) {
    mask.fill(255, y * 48 + 3, y * 48 + 14);
    mask.fill(255, y * 48 + 32, y * 48 + 45);
  }
  const box = { x: 17, y: 50, width: 28, height: 75 };
  const selected = isolateSubject(mask, 48, 32, box);
  assert.equal(selected[10 * 48 + 7], 255);
  assert.equal(selected[10 * 48 + 38], 0);
  const next = selected.slice();
  next[10 * 48 + 3] = 180;
  const smoothed = stabilizeAlpha(next, selected, 48, 32, 0, 0);
  assert.ok(smoothed[10 * 48 + 3] > 180 && smoothed[10 * 48 + 3] < 255);
  assert.equal(smoothed[10 * 48 + 4], 255);
  assert.throws(() => isolateSubject(selected, 48, 32, { ...box, x: 80 }));
});

test('本地模型清单、缺失和损坏校验都不联网，损坏文件不可用于推理', async (t) => {
  const { manageVision, installedVision } = require('./visionModels.cjs');
  const folder = mkdtempSync(join(tmpdir(), 'lychee-vision-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const rows = await manageVision(folder, 'list');
  assert.ok(rows.some((row) => row.id === 'vision-scenes' && row.state === 'missing'));
  assert.ok(rows.some((row) => row.id === 'vision-portrait' && row.state === 'missing'));
  assert.deepEqual(readdirSync(folder), []);
  await assert.rejects(installedVision(folder, 'vision-scenes'), /not_ready/);
  mkdirSync(join(folder, 'vision-portrait'));
  writeFileSync(join(folder, 'vision-portrait', 'model.onnx'), 'broken');
  assert.equal(
    (await manageVision(folder, 'list')).find((row) => row.id === 'vision-portrait').state,
    'damaged'
  );
  await assert.rejects(installedVision(folder, 'vision-portrait'), /not_ready/);
  await assert.rejects(manageVision(folder, 'install', '../../x'));
  await manageVision(folder, 'remove', 'vision-portrait');
  assert.equal(
    (await manageVision(folder, 'list')).find((row) => row.id === 'vision-portrait').state,
    'missing'
  );
});

test('中文检索按图文向量余弦排序，不用文件名命中，也不返回原向量', () => {
  const { encodeFeature } = require('./visionInference.cjs');
  const { searchScenes } = shared('visualEdits');
  function feature(x, y) {
    const vector = new Float32Array(512);
    vector.set([x, y]);
    return encodeFeature(vector);
  }
  const rows = [
    { startFrame: 0, endFrame: 9, feature: feature(0, 1), labels: ['海滩'] },
    { startFrame: 9, endFrame: 20, feature: feature(1, 0), labels: ['日落'] },
  ];
  const ranked = searchScenes(rows, feature(1, 0));
  assert.equal(ranked[0].startFrame, 9);
  assert.equal(ranked[0].score, 1);
  assert.ok(!('feature' in ranked[0]));
  assert.equal(rows[0].startFrame, 0);
  assert.throws(() => searchScenes(rows, 'not an embedding'));
});
test('中文和英文子词词表保持顺序和特殊标记，不丢失未知词', () => {
  const { tokens } = require('./visionInference.cjs');
  const vocabulary = new Map([
    ['[CLS]', 101],
    ['[SEP]', 102],
    ['[UNK]', 100],
    ['海', 5],
    ['边', 6],
    ['sun', 7],
    ['##set', 8],
  ]);
  assert.deepEqual(tokens('海边 Sunset！', vocabulary), [101, 5, 6, 7, 8, 100, 102]);
  assert.throws(() => tokens(' '.repeat(2), vocabulary));
});
test('主体分析无权重时离线拒绝，已有蒙版可离线重构，过期和异常范围不能送入解码器', async (t) => {
  const { analyzeVisual } = require('./visualAnalysis.cjs');
  const folder = mkdtempSync(join(tmpdir(), 'lychee-offline-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const controller = new AbortController();
  const request = { type: 'subject', fps: 30, start: 20, frames: 3, detector: 'portrait', anchor: 0 };
  const asset = { kind: 'video', path: 'does-not-exist', duration: 4 };
  const run = (options) => analyzeVisual(asset, options, { root: folder, signal: controller.signal });
  await assert.rejects(run(request), /not_ready/);
  for (const change of [
    { frames: 361 },
    { start: -1 },
    { anchor: 3 },
    { detector: 'object', region: { x: 10, y: 10, width: 60, height: 60 } },
    { detector: 'unknown' },
    { path: 'outside' },
  ])
    await assert.rejects(run({ ...request, ...change }), /invalid_input/);
  const frame = encodeSubjectFrame(Uint8Array.from({ length: 1024 }, (_, i) => (i % 32 > 21 ? 255 : 0)));
  const mask = {
    version: 1,
    width: 32,
    height: 32,
    start: 20,
    frames: [frame, frame, frame],
    inverted: true,
    feather: 0,
    mode: 'blur',
  };
  const { track } = await run({
    type: 'reframe',
    fps: 30,
    start: 20,
    frames: 3,
    pace: 'normal',
    detector: 'portrait',
    mask,
  });
  assert.ok(track.points[0].x > 0.7);
  assert.equal(track.points[0].frame, 20);
  controller.abort();
  await assert.rejects(run(request), { name: 'AbortError' });
});

test('桌面只转发已授权的单个素材，离线检索缺少模型不会写入或下载', async (t) => {
  const { runVisualJob } = require('./visualAnalysis.cjs');
  const root = mkdtempSync(join(tmpdir(), 'vision-desktop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const query = {
    kind: 'visual-analysis',
    request: { type: 'search', query: '海边', fps: 30 },
    assets: {},
    allowDownload: false,
  };
  await assert.rejects(runVisualJob(query, { root, signal }), /not_ready/);
  await assert.rejects(
    runVisualJob({ ...query, request: { ...query.request, path: 'untrusted' } }, { root, signal }),
    /invalid_input/
  );
  await assert.rejects(
    runVisualJob({ ...query, request: { type: 'subject' }, assets: { a: {}, b: {} } }, { root, signal }),
    /invalid_input/
  );
  assert.deepEqual(readdirSync(root), []);
});

test('双端一致地只发布可定位的命中，低相关和过期索引不能当作精确匹配', () => {
  const { readSceneIndex, searchScenes } = shared('visualEdits');
  const { encodeFeature } = require('./visionInference.cjs');
  const vector = (x, y) =>
    encodeFeature(Float32Array.from({ length: 512 }, (_, i) => (i === 0 ? x : i === 1 ? y : 0)));
  const row = { startFrame: 0, endFrame: 30, posterFrame: 12, labels: ['办公'], feature: vector(1, 0) };
  const rows = readSceneIndex({ scenes: [row] }, 'asset', 30);
  assert.deepEqual(searchScenes(rows, vector(0, 1)), []);
  assert.deepEqual(searchScenes(rows, vector(1, 0)), [
    { assetId: 'asset', startFrame: 0, endFrame: 30, posterFrame: 12, labels: ['办公'], score: 1 },
  ]);
  for (const change of [
    { posterFrame: 30 },
    { feature: 'bad' },
    { startFrame: 7 },
    { labels: [null] },
    { endFrame: 50 },
    { path: '/not/allowed' },
  ])
    assert.throws(() => readSceneIndex({ scenes: [{ ...row, ...change }] }, 'id', 30));
});

test('跟踪标签和局部模糊沿用同一条蒙版轨迹，不覆盖已存钢笔蒙版', () => {
  const { subjectEdit } = shared('visualEdits');
  const pixels = Uint8Array.from({ length: 1024 }, (_, n) =>
    n % 32 > 8 && n % 32 < 23 && n >= 256 && n < 768 ? 255 : 0
  );
  const mask = {
    version: 1,
    frames: [encodeSubjectFrame(pixels), encodeSubjectFrame(pixels)],
    start: 2,
    width: 32,
    height: 32,
    feather: 0,
    inverted: false,
    mode: 'cutout',
  };
  const clip = { track: 'v', id: 'one', duration: 2, in: 2, start: 0 };
  const timeline = { fps: 30, width: 320, height: 320, clips: [clip], tracks: [{ id: 'v', kind: 'video' }] };
  const source = { width: 320, height: 320, mask, uncertainFrames: [] };
  assert.equal(
    subjectEdit(timeline, clip, source, { effect: 'track_label', text: '主角' }).graphics[0].text,
    '主角'
  );
  const blurred = subjectEdit(timeline, clip, source, { effect: 'track_blur' });
  assert.equal(blurred.clips[0].effects.regionMask.mode, 'blur');
  assert.throws(() => subjectEdit(blurred, blurred.clips[0], source, { effect: 'track_blur' }));
  assert.equal(
    subjectEdit(timeline, clip, source, { effect: 'blur_background' }).clips[0].effects.subjectMask.inverted,
    true
  );
  assert.equal(clip.effects, undefined);
});

test('无界面工作进程已有蒙版可直接制作画幅候选，不读取缺失模型，也不覆盖工程', async () => {
  const { execute } = require('./headlessEdit.cjs');
  const frame = encodeSubjectFrame(Uint8Array.from({ length: 1024 }, (_, n) => (n % 32 > 21 ? 255 : 0)));
  const clip = {
    id: 'one',
    track: 'v1',
    asset: 's',
    start: 0,
    in: 0,
    duration: 2,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
    effects: {
      subjectMask: {
        version: 1,
        width: 32,
        height: 32,
        start: 0,
        frames: [frame, frame],
        mode: 'cutout',
        inverted: false,
        feather: 0,
      },
    },
  };
  const timeline = {
    version: 1,
    width: 1920,
    height: 1080,
    tracks: [{ id: 'v1', kind: 'video', name: '主视频' }],
    fps: 30,
    clips: [clip],
  };
  const source = {
    timeline,
    assets: { s: { kind: 'video', duration: 1, path: 'ignored' } },
    subtitles: false,
  };
  const run = (args) => execute({ action: 'preview_reframe', source, args }, new AbortController().signal);
  const result = await run({ ratio: '9:16', clipId: 'one' });
  assert.equal(result.timeline.height, 1920);
  assert.equal(result.sourceFrames, 2);
  assert.equal(result.frames, 2);
  assert.ok(result.timeline.clips[0].effects.reframe.points[0].x > 0.7);
  assert.deepEqual(result.timeline.clips[0].effects.subjectMask, clip.effects.subjectMask);
  assert.equal(timeline.width, 1920);
  assert.equal(clip.effects.reframe, undefined);
  await assert.rejects(run({ ratio: '9:16', clipId: 'gone' }), /snapshot_stale/);
});

test('跟踪标签贴顶、贴边移动时整块文字始终留在画内，避免被画幅截断', () => {
  const { bindMotion } = shared('motion');
  const timeline = {
    fps: 30,
    width: 640,
    height: 360,
    tracks: [{ id: 'v', kind: 'video' }],
    clips: [{ id: 'c', duration: 39, track: 'v', start: 0, in: 0 }],
  };
  const motion = {
    kind: 'track',
    clipId: 'c',
    width: 640,
    height: 360,
    box: { width: 12, height: 96 },
    samples: [
      { frame: 0, x: 6, y: 48, width: 12, height: 96, confidence: 1 },
      { frame: 38, x: 94, y: 51, width: 12, height: 94, confidence: 0.9 },
    ],
  };
  const layer = bindMotion(timeline, motion, { kind: 'label', text: '主角' }).graphics[0];
  for (const point of layer.motionPath) {
    assert.ok(layer.x + point.x >= layer.width / 2 && layer.x + point.x <= 100 - layer.width / 2);
    assert.ok(layer.y + point.y >= layer.height / 2 && layer.y + point.y <= 100 - layer.height / 2);
  }
});

test('按需加载只检查被选模型，不遍历其他损坏目录，取消时不发布临时文件', async (t) => {
  const fs = require('node:fs');
  const { ensureVision } = require('./visionModels.cjs');
  const folder = mkdtempSync(join(tmpdir(), 'vision-select-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const controller = new AbortController();
  const prev = global.fetch;
  t.after(() => {
    global.fetch = prev;
  });
  const urls = [];
  global.fetch = async (url) => {
    urls.push(url);
    controller.abort();
    return new Response(new Uint8Array([1, 2]));
  };
  fs.symlinkSync(folder, join(folder, 'vision-scenes'), 'dir');
  await assert.rejects(
    ensureVision(folder, 'vision-object', controller.signal, () => {}),
    { name: 'AbortError' }
  );
  assert.equal(urls.length, 1);
  assert.match(urls[0], /U-2-Netp/);
  assert.deepEqual(readdirSync(join(folder, 'vision-object')), []);
});
test('长中文查询不丢弃尾部内容，画面索引以多个代表帧的归一化均值检索', () => {
  const { tokens, encodeFeature, meanFeature } = require('./visionInference.cjs');
  const vocabulary = new Map([
    ['[CLS]', 101],
    ['[SEP]', 102],
    ['[UNK]', 100],
    ['山', 5],
    ['海', 6],
  ]);
  assert.deepEqual(tokens('山'.repeat(75) + '海', vocabulary).slice(-2), [6, 102]);
  const a = Float32Array.from({ length: 512 }, (_, i) => Number(i === 0));
  const b = Float32Array.from({ length: 512 }, (_, i) => Number(i === 1));
  const feature = meanFeature([a, b]);
  const vector = Buffer.from(encodeFeature(feature), 'base64');
  assert.ok(Math.abs(vector.readFloatLE(0) - Math.SQRT1_2) < 0.0001);
  assert.ok(Math.abs(vector.readFloatLE(4) - Math.SQRT1_2) < 0.0001);
});

test('反选后的补回和擦除遵循复查界面白色选中区，始终按源时钟落笔', () => {
  const { brushSubject } = require('./runtime/subjectTracking.js');
  const white = encodeSubjectFrame(new Uint8Array(32 * 32).fill(255));
  const mask = {
    version: 1,
    width: 32,
    height: 32,
    start: 10,
    frames: [white, white],
    mode: 'blur',
    feather: 0,
    inverted: true,
  };
  const visible = brushSubject(mask, 10, [{ x: 0.5, y: 0.5 }], 3, true);
  assert.equal(decodeSubjectFrame(visible.frames[0], 32, 32)[528], 0);
  assert.equal(visible.frames[1], white);
  const hidden = brushSubject(visible, 10, [{ x: 0.5, y: 0.5 }], 3, false);
  assert.equal(hidden.frames[0], white);
});
test('连续运动保留，孤立一帧的反向跳变不触发横摇，硬切仍然即时切换', () => {
  const { planFraming, sampleFraming } = require('./runtime/autoReframe.js');
  const track = planFraming(
    [
      point(0, 0.35),
      point(6, 0.36),
      point(12, 0.96),
      point(18, 0.35),
      point(24, 0.82, true),
      point(30, 0.81),
    ],
    'normal',
    30
  );
  assert.ok(Math.abs(sampleFraming(track, 12).x - 0.35) < 0.03);
  assert.equal(sampleFraming(track, 24).x, 0.82);
});

test('晚起视频的非零入点按视频首帧计时，两个共享片段之间的原画面不能进入索引', async (t) => {
  const { execFileSync } = require('node:child_process');
  const { analyzeVisual } = require('./visualAnalysis.cjs');
  const { encodeFeature } = require('./visionInference.cjs');
  const { readSceneIndex } = shared('visualEdits');
  const dir = mkdtempSync(join(tmpdir(), 'lychee-visual-clock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'offset.mp4');
  execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=mono:d=3.5',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=128x72:r=30:d=1',
    '-f',
    'lavfi',
    '-i',
    'color=lime:s=128x72:r=30:d=1',
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=128x72:r=30:d=1',
    '-filter_complex',
    '[1:v][2:v][3:v]concat=n=3:v=1:a=0,setpts=PTS+0.5/TB[v]',
    '-map',
    '[v]',
    '-map',
    '0:a',
    '-fps_mode',
    'passthrough',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    file,
  ]);
  const frames = [];
  const feature = encodeFeature(Float32Array.from({ length: 512 }, (_, i) => Number(i === 1)));
  const session = {
    describe: async (images) => {
      frames.push(...images.map((rgb) => [...rgb.slice(0, 3)]));
      return { feature, labels: [] };
    },
  };
  const ranges = [
    { start: 30, end: 39 },
    { start: 60, end: 69 },
  ];
  const result = await analyzeVisual(
    { path: file, kind: 'video', duration: 3 },
    { type: 'scenes', fps: 30, ranges },
    { signal: new AbortController().signal, session }
  );
  const rows = readSceneIndex(result, 'a', 90, ranges);
  assert.deepEqual(
    rows.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
    [
      [30, 39],
      [60, 69],
    ]
  );
  assert.equal(frames.length, 2);
  assert.ok(frames[0][1] > 220 && frames[1][2] > 220, JSON.stringify(frames));
  assert.throws(() =>
    readSceneIndex({ ...result, scenes: [{ ...rows[0], startFrame: 0 }] }, 'a', 90, ranges)
  );
});

test('先绑定画布蒙版再重构必须显式解除，不能让选段或其他画面漏遮', () => {
  const { applyFraming } = shared('visualEdits');
  const mask = {
    points: [
      { x: 70, y: 45 },
      { x: 80, y: 45 },
      { x: 80, y: 55 },
      { x: 70, y: 55 },
    ],
    mode: 'blur',
    feather: 0,
    inverted: false,
  };
  const timeline = {
    fps: 30,
    width: 1920,
    height: 1080,
    tracks: [{ id: 'v', kind: 'video' }],
    clips: [
      { id: 'a', track: 'v', in: 0, start: 0, duration: 31, effects: { regionMask: mask } },
      { id: 'b', track: 'v', start: 31, in: 0, duration: 31 },
    ],
  };
  for (const clipId of ['a', 'b'])
    assert.throws(
      () => applyFraming(timeline, '9:16', [{ clipId, track: { points: [{ frame: 0, x: 0.75, y: 0.5 }] } }]),
      /蒙版/
    );
});
test('动态构图中的静止目标在画布上有运动，往返和切镜两侧均不得漏遮', () => {
  const { bindMotion } = shared('motion');
  const { sampleMask } = require('./runtime/regionMask.js');
  const { sampleFraming, framingWindow } = require('./runtime/autoReframe.js');
  const reframe = {
    points: [
      { frame: 10, x: 0.5, y: 0.5 },
      { frame: 25, x: 0.4, y: 0.5 },
      { frame: 26, x: 0.6, y: 0.5, cut: true },
      { frame: 40, x: 0.5, y: 0.5 },
    ],
  };
  const timeline = {
    fps: 30,
    width: 1080,
    height: 1920,
    tracks: [{ id: 'v', kind: 'video' }],
    clips: [{ id: 'a', track: 'v', in: 10, start: 0, duration: 31, effects: { reframe } }],
  };
  const motion = {
    clipId: 'a',
    kind: 'track',
    width: 1920,
    height: 1080,
    samples: [0, 30].map((frame) => ({ frame, x: 50, y: 50, width: 5, height: 15, confidence: 1 })),
    box: { width: 5, height: 15 },
  };
  const mask = bindMotion(timeline, motion, { kind: 'blur', strength: 25 }).clips[0].effects.regionMask;
  for (let i = 0; i < 31; i++) {
    const window = framingWindow(sampleFraming(reframe, 10 + i), 16 / 9, 9 / 16);
    const x = ((0.5 - window.left) * 100) / window.width;
    const points = sampleMask(mask, i);
    assert.ok(Math.abs((points[0].x + points[2].x) / 2 - x) < 0.22, 'frame ' + i);
  }
});
test('无界面全局变速时视觉候选的源帧计数不使用成片帧计数', async () => {
  const { execute } = require('./headlessEdit.cjs');
  const bytes = encodeSubjectFrame(Uint8Array.from({ length: 1024 }, (_, i) => (i % 32 > 21 ? 255 : 0)));
  const clip = {
    id: 'one',
    asset: 's',
    track: 'v',
    start: 0,
    duration: 30,
    in: 0,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
    effects: {
      subjectMask: {
        version: 1,
        width: 32,
        height: 32,
        start: 0,
        frames: new Array(30).fill(bytes),
        mode: 'cutout',
        inverted: false,
        feather: 0,
      },
    },
  };
  const timeline = {
    version: 1,
    width: 1920,
    height: 1080,
    fps: 30,
    tracks: [{ id: 'v', kind: 'video' }],
    clips: [clip],
  };
  const source = {
    timeline,
    editing: { automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } },
    assets: { s: { kind: 'video', duration: 1, path: 'ignored' } },
    subtitles: false,
  };
  const output = await execute(
    { action: 'preview_reframe', source, args: { ratio: '9:16' } },
    new AbortController().signal
  );
  assert.deepEqual([output.sourceFrames, output.frames], [30, 15]);
});

test('无界面以已保存蒙版为基础修补，逐镜手动取景绕过推理并拒绝畸形笔画', async () => {
  const { visualCandidate } = require('./headlessVision.cjs');
  const blank = encodeSubjectFrame(new Uint8Array(256));
  const mask = {
    version: 1,
    start: 15,
    width: 16,
    height: 16,
    frames: [blank, blank],
    mode: 'cutout',
    inverted: false,
    feather: 0,
  };
  const clip = {
    id: 'c1',
    track: 'v',
    asset: 's',
    in: 15,
    start: 0,
    duration: 2,
    effects: { subjectMask: mask },
  };
  const timeline = { width: 640, height: 360, fps: 30, tracks: [{ id: 'v', kind: 'video' }], clips: [clip] };
  const source = {
    timeline,
    assets: { s: { kind: 'video', duration: 2, path: 'ignored' } },
    subtitles: false,
  };
  const signal = new AbortController().signal;
  const args = {
    clipId: 'c1',
    detector: 'saved',
    effect: 'blur_background',
    strokes: [{ frame: 1, radius: 3, mode: 'restore', points: [{ x: 50, y: 50 }] }],
  };
  const fixed = await visualCandidate(source, 'preview_subject', args, {}, signal);
  const result = fixed.timeline.clips[0].effects.subjectMask;
  assert.equal(result.frames[0], blank);
  assert.equal(decodeSubjectFrame(result.frames[1], 16, 16)[136], 255);
  assert.equal(result.inverted, true);
  for (const bad of [
    { frame: 2 },
    { radius: 80 },
    { points: [{ x: 0, y: 0, file: 'evil' }] },
    { mode: 'paint' },
  ])
    await assert.rejects(
      visualCandidate(
        source,
        'preview_subject',
        { ...args, strokes: [{ ...args.strokes[0], ...bad }] },
        {},
        signal
      )
    );
  const reframe = await visualCandidate(
    source,
    'preview_reframe',
    { clipId: 'c1', ratio: '4:5', focusPoints: [{ frame: 0, x: 25, y: 50 }] },
    {},
    signal
  );
  assert.deepEqual(reframe.timeline.clips[0].effects.reframe, { points: [{ frame: 15, x: 0.25, y: 0.5 }] });
  assert.equal(reframe.timeline.width / reframe.timeline.height, 4 / 5);
});

test('竖屏人像漏掉上半身时，用同一模型镜像复核，只合并与原主体相连的区域', async () => {
  const { refinePortrait } = require('./portraitRefinement.cjs');
  const width = 64,
    height = 128;
  const rgb = new Uint8Array(width * height * 3);
  const primary = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      rgb[(y * width + x) * 3] = x * 4;
      if (x >= 36 && x < 52 && y >= 72 && y < 120) primary[y * width + x] = 255;
    }
  const before = primary.slice();
  let calls = 0;
  const segment = async (bytes, w, h) => {
    calls++;
    assert.equal(w, h);
    assert.ok(bytes[0] > 230);
    assert.ok(bytes[(w - 1) * 3] < 8);
    return Uint8Array.from({ length: w * h }, (_, i) => {
      const x = (1 - ((i % w) + 0.5) / w) * width,
        y = ((Math.floor(i / w) + 0.5) / h) * height;
      return (x >= 36 && x < 52 && y >= 38 && y < 120) || (x >= 6 && x < 18 && y >= 40 && y < 100) ? 255 : 0;
    });
  };
  const fixed = await refinePortrait(rgb, width, height, primary, segment);
  assert.equal(fixed[50 * width + 42], 255);
  assert.equal(fixed[90 * width + 45], 255);
  assert.equal(fixed[52 * width + 11], 0);
  assert.deepEqual(primary, before);
  assert.equal(calls, 1);
  assert.equal(await refinePortrait(rgb, width, height, fixed, segment), fixed);
  assert.equal(calls, 1);
  assert.equal(await refinePortrait(rgb, height, width, primary, segment), primary);
  assert.equal(calls, 1);
  for (const value of [0, 255])
    assert.equal(
      await refinePortrait(rgb, width, height, primary, async (_, w, h) => new Uint8Array(w * h).fill(value)),
      primary
    );
  await assert.rejects(
    refinePortrait(rgb, width, height, primary, async () => {
      throw Error('cancelled');
    }),
    /cancelled/
  );
});

test('接触倒影后轮廓突然扩张或断开须复核，稳定平移不误报', () => {
  const { observeSubject } = require('./runtime/subjectTracking.js');
  const mask = (left, right, top = 8) =>
    Uint8Array.from({ length: 64 * 96 }, (_, index) => {
      const x = index % 64,
        y = Math.floor(index / 64);
      return x >= left && x < right && y >= top && y < 80 ? 255 : 0;
    });
  const current = observeSubject(mask(26, 50), 64, 96, 0);
  const merged = observeSubject(mask(12, 50), 64, 96, 1, current);
  assert.ok(merged.confidence < 0.65);
  assert.ok(observeSubject(current.alpha, 64, 96, 2, merged).confidence < 0.65);
  assert.ok(observeSubject(mask(26, 50, 36), 64, 96, 1, current).confidence < 0.65);
  assert.ok(observeSubject(mask(28, 52), 64, 96, 1, current).confidence > 0.8);
});

test('中文人物短语保留原词并补充画面语境，合批后向量顺序和数量不变', async () => {
  const { queryEmbeddings, encodeFeature } = require('./visionInference.cjs');
  const { decodeFeature } = shared('visualEdits');
  const words = [
    '跑步的人',
    '海边的大桥',
    '海面',
    '遛狗的人',
    '没有人的沙滩',
    'someone reading',
    '视频中有走路的人',
    '在教室里学习的人',
  ];
  const batches = [];
  const feature = (axis) => encodeFeature(Float32Array.from({ length: 512 }, (_, i) => Number(i === axis)));
  const results = await queryEmbeddings(words, async (requests) => {
    batches.push(requests);
    return requests.map((text) => feature(words.includes(text) ? words.indexOf(text) : 10));
  });
  assert.equal(results.length, words.length);
  assert.deepEqual(batches, [words, ['视频中有跑步的人', '视频中有遛狗的人', '视频中有在教室里学习的人']]);
  for (const [index, result] of results.entries()) {
    const values = decodeFeature(result);
    if ([0, 3, 7].includes(index)) {
      assert.ok(values[index] > values[10]);
      assert.ok(values[10] > 0.1);
    } else assert.equal(result, feature(index));
  }
});
