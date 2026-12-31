// 工程素材去重、转写定位、源帧选段与上轨约束的回归测试。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';

const source = new URL(import.meta.url.split('/pages/smartEdit/')[0] + '/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const path = name.slice(2);
    return {
      shortCircuit: true,
      url: new URL(path.endsWith('.ts') ? path : path + '/index.ts', source).href,
    };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');
const { transcriptSource, subtitleReview } = await import('@/domain/multitrack');
const { captureTimeline } = await import('@/pages/smartEdit/lib/editProposal');
const { libraryItems, searchLibrary } =
  await import('@/pages/smartEdit/components/MediaLibrary/lib/libraryItems');
const { sourceFrames, scrubFrame, markSource, thumbnailWindow, samplePreview } =
  await import('@/pages/smartEdit/components/MediaLibrary/lib/sourceRange');
const { placeSource } = await import('@/pages/smartEdit/components/MediaLibrary/lib/placeSource');

const video = {
  name: 'Interview.mov',
  kind: 'video',
  duration: 10,
  path: '/sample.mov',
  asset_id: 'sample.mov',
};
const assets = {
  asset_old: video,
  lib_1: { ...video },
  lib_2: { name: '配乐', kind: 'audio', duration: 20, path: '/audio.wav', asset_id: 'audio.wav' },
  lib_3: { name: '封面', kind: 'image', path: '/cover.png', asset_id: 'cover.png' },
  lib_4: { ...video, asset_id: 'offline.mov', missing: true, path: '' },
  lib_5: { ...video, asset_id: undefined },
};
const filter = { kind: 'all', status: 'all', onTimeline: 'all', query: '' };

test('同一工程素材合并库与轨道槽位的引用，缺失或没有授权标识的素材不可用', () => {
  const items = libraryItems(assets, { clips: [{ asset: 'asset_old' }, { asset: 'lib_1' }] });
  assert.deepEqual(
    items.map(({ id, status, usageCount }) => [id, status, usageCount]),
    [
      ['asset_old', 'ready', 2],
      ['lib_2', 'ready', 0],
      ['lib_3', 'ready', 0],
      ['lib_4', 'missing', 0],
      ['lib_5', 'missing', 0],
    ]
  );
});

test('按已有转写的源时码定位，跨词匹配、重复片段去重，支持带引号的名称与台词组合检索', () => {
  const items = libraryItems(assets, { clips: [{ asset: 'asset_old' }] });
  const words = [
    { asset: 'asset_old', text: '你好', sourceStart: 7, sourceEnd: 7.4, start: 0, end: 0.4, level: 'token' },
    { asset: 'asset_old', text: '世界', sourceStart: 7.4, sourceEnd: 8, start: 0.4, end: 1, level: 'token' },
    { asset: 'asset_old', text: '你好', sourceStart: 7, sourceEnd: 7.4, start: 1, end: 1.4, level: 'token' },
    {
      asset: 'asset_old',
      text: '你好世界',
      sourceStart: 9.1,
      sourceEnd: 9.7,
      start: 1.4,
      end: 2,
      level: 'segment',
    },
  ];
  function search(query, settings = {}) {
    return searchLibrary(items, { ...filter, query, ...settings }, assets, words).map(({ item, matches }) => [
      item.id,
      matches.map((match) => match.frame),
    ]);
  }
  assert.deepEqual(search('你好世界'), [['asset_old', [210, 273]]]);
  assert.deepEqual(search('INTER “你好世界”', { onTimeline: 'yes' }), [['asset_old', [210, 273]]]);
  assert.deepEqual(search('世界', { kind: 'audio' }), []);
  assert.deepEqual(search('"Interview"'), []);
  assert.deepEqual(search('inter', { status: 'ready' }), [['asset_old', []]]);
  assert.deepEqual(search('配乐', { onTimeline: 'no' }), [['lib_2', []]]);
  assert.deepEqual(searchLibrary(items, { ...filter, query: '你好' }, assets), []);
});

test('滑到最右侧和同帧 I/O 可取最后一帧，重设越过另一端的标记时仍保留有效范围', () => {
  assert.equal(sourceFrames(assets.lib_3), 150);
  assert.equal(sourceFrames({ ...video, duration: 2.999999 }), 90);
  assert.equal(sourceFrames({ ...video, duration: Number.NaN }), 0);
  assert.equal(scrubFrame(1, 300), 299);
  assert.equal(scrubFrame(-0.2, 300), 0);
  assert.equal(scrubFrame(0.5, 300), 150);
  const selected = markSource({ start: 0, end: 20 }, 'i', 299, 300);
  assert.deepEqual(selected, { start: 299, end: 300 });
  assert.deepEqual(markSource(selected, 'o', 0, 300), { start: 0, end: 1 });
  assert.deepEqual(markSource({ start: 15, end: 300 }, 'o', 15, 300), { start: 15, end: 16 });
});

function clip(id, track, start, duration, asset = 'asset_old') {
  return { id, track, asset, start, duration, in: 0, volume_db: 0, fade_in: 0, fade_out: 0 };
}
function project() {
  const timeline = emptyTimeline();
  timeline.clips = [
    { ...clip('main', 'v1', 0, 90), in: 15, volume_db: -3 },
    clip('next', 'v1', 90, 30),
    clip('music', 'a1', 0, 220, 'lib_2'),
  ];
  return { timeline, assets, editing: { captions: [] } };
}

test('传给 AI 的槽位必须能在当前工程的去重快照中找到', () => {
  const app = project();
  const snapshot = captureTimeline(app, 'test', 0, { kind: 'all' });
  const [item] = libraryItems(app.assets, app.timeline);
  assert.equal(item.id, snapshot.slots.get('a1'));
});

const options = {
  mode: 'insert',
  slot: 'lib_1',
  range: { start: 60, end: 75 },
  playheadFrame: 45,
  snap: true,
};
function place(app, changes = {}) {
  return placeSource(app, { ...options, ...changes });
}

test('主轨插入跨越子序列时在插入点让出空位，不改变子取材时间', () => {
  const app = project();
  app.timeline.nested = [{ id: 'part', sourceId: 'group', start: 30, in: 12, duration: 60, muted: true }];
  const { timeline } = place(app);
  assert.deepEqual(
    timeline.nested.map((item) => [item.start, item.in, item.duration, item.muted]),
    [
      [30, 12, 15, true],
      [60, 27, 45, true],
    ]
  );
  assert.notEqual(timeline.nested[0].id, timeline.nested[1].id);
  assert.equal(app.timeline.nested.length, 1);
});
test('插入只顺移目标轨，片内切开保留原入点、音量与后续片段，原工程不变', () => {
  const app = project();
  const before = structuredClone(app);
  const { timeline } = place(app);
  assert.deepEqual(app, before);
  assert.deepEqual(
    timeline.clips
      .filter((item) => item.track === 'v1')
      .sort((left, right) => left.start - right.start)
      .map((item) => [item.start, item.in, item.duration, item.volume_db]),
    [
      [0, 15, 45, -3],
      [45, 60, 15, 0],
      [60, 60, 45, -3],
      [105, 0, 30, 0],
    ]
  );
  assert.deepEqual(
    timeline.clips.find((item) => item.track === 'a1'),
    before.timeline.clips[2]
  );
  assert.equal(new Set(timeline.clips.map((item) => item.id)).size, 5);
});

test('吸附到切点和标记，关闭吸附时用原始播放头帧，追加按本轨末尾，图片按选段时长加入', () => {
  const app = project();
  app.timeline.markers = [{ id: 'mark', frame: 52, label: '停顿', color: 'blue' }];
  const snapped = place(app, { playheadFrame: 88 });
  assert.equal(snapped.clip.start, 90);
  assert.equal(snapped.timeline.clips.length, 4);
  assert.equal(place(app, { playheadFrame: 49 }).clip.start, 52);
  assert.equal(place(app, { playheadFrame: 88, snap: false }).clip.start, 88);
  assert.equal(place(app, { mode: 'append' }).clip.start, 120);
  const audio = place(app, { mode: 'append', slot: 'lib_2' });
  assert.equal(audio.clip.start, 220);
  assert.equal(audio.clip.track, 'a1');
  assert.equal(audio.assets[audio.clip.asset].asset_id, 'audio.wav');
  const image = place(app, { mode: 'append', slot: 'lib_3' });
  assert.equal(image.clip.duration, 15);
  assert.equal(image.clip.in, 0);
});

test('叠放复用空闲上层的半开区间，已有重叠则新建上层，轨道满时无副作用', () => {
  const app = project();
  app.timeline.tracks.push({ ...app.timeline.tracks[1], id: 'v2' });
  app.timeline.clips.push(clip('broll', 'v2', 60, 30));
  const overlay = place(app, { mode: 'overlay' });
  assert.equal(overlay.clip.track, 'v2');
  assert.equal(overlay.timeline.tracks.length, 3);
  const clash = place(app, { mode: 'overlay', playheadFrame: 61 });
  assert.equal(clash.timeline.tracks.length, 4);
  assert.equal(clash.timeline.tracks.at(-1).id, clash.clip.track);
  assert.equal(clash.clip.start, 60);
  while (app.timeline.tracks.length < 24)
    app.timeline.tracks.push({ ...app.timeline.tracks[0], id: 'audio' + app.timeline.tracks.length });
  const before = structuredClone(app);
  assert.throws(() => place(app, { mode: 'overlay', playheadFrame: 61 }), /轨道|24/);
  assert.deepEqual(app, before);
});

test('禁止错开后续字幕，其他轨道不受影响，尾部追加不伪造原有失效的字幕关联', () => {
  const app = project();
  app.editing.captions = [{ id: 'c', start: 1, end: 2.5, text: '你好世界' }];
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  app.subtitles = false;
  assert.throws(() => place(app), /字幕/);
  for (const changes of [{ mode: 'overlay' }, { mode: 'append' }, { playheadFrame: 90 }, { slot: 'lib_2' }]) {
    const next = place(app, changes);
    assert.equal(subtitleReview(next.timeline, next.assets, app.editing.captions), '');
  }
  app.timeline.transcriptSource = '[]';
  assert.equal(place(app, { mode: 'append' }).timeline.transcriptSource, '[]');
});

test('不会突破锁定、静音、隐藏、助手专用或类型不符的目标轨，也不把缺失文件写入工程', () => {
  for (const field of ['muted', 'hidden', 'locked']) {
    const app = project();
    app.timeline.tracks[1][field] = true;
    app.timeline.tracks.push({ ...emptyTimeline().tracks[1], id: 'v2' });
    assert.equal(place(app, { mode: 'append' }).clip.track, 'v2');
    assert.throws(() => place(app, { trackId: 'v1' }), /轨道/);
  }
  const app = project();
  app.timeline.tracks.push({ ...app.timeline.tracks[1], id: 'overlay_assistant' });
  assert.notEqual(place(app, { mode: 'overlay' }).clip.track, 'overlay_assistant');
  for (const trackId of ['a1', 'gone', 'overlay_assistant'])
    assert.throws(() => place(app, { trackId }), /轨道/);
  for (const slot of ['lib_4', 'lib_5', 'unknown']) assert.throws(() => place(app, { slot }), /素材/);
});

test('叠化内部及边界、无效源帧、分割后片段超限及尾部超长均整次拒绝', () => {
  const app = project();
  app.timeline.clips[1].start = 80;
  app.timeline.clips[1].fade_in = 10;
  for (const playheadFrame of [80, 85, 90]) assert.throws(() => place(app, { playheadFrame }), /叠化|转场/);
  for (const range of [
    { start: -1, end: 15 },
    { start: 0.5, end: 30 },
    { start: 50, end: 50 },
    { start: 20, end: 301 },
  ])
    assert.throws(() => place(app, { range }), /选段/);
  app.timeline.clips[1].start = 215970;
  assert.throws(() => place(app), /120 分钟/);
  const full = project();
  for (let i = 0; i < 996; i++) full.timeline.clips.push(clip('audio' + i, 'a1', 230 + i, 1, 'lib_2'));
  assert.throws(() => place(full), /1000/);
  assert.equal(place(full, { playheadFrame: 90 }).timeline.clips.length, 1000);
});

test('长素材滑看分段取样，落点按源帧细看，预览拒绝非缩略图数据', () => {
  const asset = { ...video, duration: 1260.2 };
  const window = thumbnailWindow(asset, 36010, false);
  assert.ok(window.start <= 1200 && window.end > 1200 && window.end - window.start <= 600);
  assert.ok(window.count > 1 && window.count <= 16);
  const detail = thumbnailWindow(asset, 36010, true);
  assert.deepEqual(detail, { start: 1200, end: 1200.5, count: 15 });
  const images = Array.from(
    { length: 15 },
    (_, index) => 'data:image/jpeg;base64,' + Buffer.from('test' + index).toString('base64')
  );
  assert.deepEqual(samplePreview(detail, images, 36010, asset.name), {
    url: images[10],
    time: 36010 / 30,
    name: asset.name,
  });
  assert.equal(samplePreview(detail, images, 36015, asset.name), undefined);
  for (const url of [
    'file:///sample',
    'https://example.com',
    'data:text/html;base64,QQ==',
    'data:image/svg+xml;base64,QQ==',
  ]) {
    images[10] = url;
    assert.equal(samplePreview(detail, images, 36010, asset.name), undefined);
  }
  assert.deepEqual(thumbnailWindow(asset, 37805, true), { start: 1260, end: 1260.2, count: 6 });
});

test('跨片段跳切的两个词不能拼成原声搜索命中，连续源词可查', () => {
  const items = libraryItems(assets);
  const first = {
    asset: 'asset_old',
    text: '春',
    sourceStart: 2,
    sourceEnd: 2.3,
    start: 0,
    end: 0.3,
    level: 'token',
  };
  const second = { ...first, text: '天', sourceStart: 3, sourceEnd: 3.3, start: 0.3, end: 0.6 };
  const lookup = (words) => searchLibrary(items, { ...filter, query: '春天' }, assets, words);
  assert.deepEqual(lookup([first, second]), []);
  assert.equal(lookup([first, { ...second, start: 1, end: 1.3 }])[0].matches[0].frame, 60);
});

test('插入后分割造成独立声音淡变超过片段长度时，原工程保持不变', () => {
  const app = project();
  app.timeline.clips[0].effects = { audioIn: 50, audioOut: 10 };
  const before = structuredClone(app);
  assert.throws(() => place(app), /淡变|淡入/);
  assert.deepEqual(app, before);
});

test('音频叠放忽略独奏之外的轨道，已有上层声音不遮挡空闲音轨', () => {
  const app = project();
  app.timeline.tracks.push(
    { ...app.timeline.tracks[0], id: 'a2', solo: true },
    { ...app.timeline.tracks[0], id: 'a3' }
  );
  app.timeline.clips.push(clip('voice', 'a3', 0, 100, 'lib_2'));
  assert.equal(place(app, { mode: 'overlay', slot: 'lib_2' }).track.id, 'a2');
  assert.throws(() => place(app, { mode: 'append', slot: 'lib_2', trackId: 'a3' }), /轨道/);
  app.timeline.tracks[2].locked = true;
  assert.throws(() => place(app, { mode: 'overlay', slot: 'lib_2' }), /独奏/);
});

test('不足半秒的尾块按完整帧选择，不因容器尾数重复前一帧', () => {
  const tail = thumbnailWindow({ ...video, duration: 1.24 }, 36, true);
  const images = Array.from(
    { length: 7 },
    (_, i) => 'data:image/jpeg;base64,' + Buffer.from('frame' + i).toString('base64')
  );
  assert.equal(samplePreview(tail, images, 36, video.name)?.url, images[6]);
});

test('尾块先换算绝对帧再减去窗口起点，不能丢掉时长容差内的最后一帧', () => {
  const asset = { ...video, duration: 1.2663333333333333 };
  const tail = thumbnailWindow(asset, 37, true);
  assert.equal(sourceFrames(asset), 38);
  assert.equal(tail.count, 8);
  const images = Array.from(
    { length: 8 },
    (_, i) => 'data:image/jpeg;base64,' + Buffer.from('frame' + i).toString('base64')
  );
  for (let frame = 30; frame < 38; frame++)
    assert.equal(samplePreview(tail, images, frame, asset.name)?.url, images[frame - 30]);
  assert.equal(samplePreview(tail, images, 38, asset.name), undefined);
});

test('素材选段、缩略图尾帧和上轨入点使用实际工程时钟，不先舍入到 30 帧', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const app = project();
    app.timeline.fps = fps;
    const asset = { ...video, duration: 2 };
    assert.equal(sourceFrames(asset, fps), 2 * fps);
    const window = thumbnailWindow(asset, 2 * fps - 1, true, fps);
    assert.ok(window.count <= 16);
    const images = Array.from({ length: window.count }, () => 'data:image/jpeg;base64,YQ==');
    assert.equal(samplePreview(window, images, 2 * fps - 1, asset.name, fps)?.time, (2 * fps - 1) / fps);
    const result = place(app, { mode: 'append', range: { start: 1, end: fps + 1 } });
    assert.equal(result.clip.in, 1);
    assert.equal(result.clip.duration, fps);
  }
});

const videoWithAudio = { ...video, has_audio: true };
function withSourceAudio(app = project()) {
  return { ...app, assets: { ...app.assets, asset_old: videoWithAudio, lib_1: videoWithAudio } };
}

function laneParts(timeline, track) {
  return timeline.clips
    .filter((item) => item.track === track)
    .sort((left, right) => left.start - right.start)
    .map((item) => [item.start, item.in, item.duration]);
}

test('节目出点排除末界，从一个源点推导完整选段，按项目帧率且不吸附', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const app = project();
    Object.assign(app.timeline, { fps, inFrame: 92, outFrame: 92 + fps });
    const range = { start: 5, end: 100 };
    const anchoredIn = place(app, { mode: 'overwrite', anchor: 'sourceIn', range });
    assert.deepEqual([anchoredIn.clip.start, anchoredIn.clip.in, anchoredIn.clip.duration], [92, 5, fps]);
    const anchoredOut = place(app, { mode: 'overwrite', anchor: 'sourceOut', range });
    assert.deepEqual(
      [anchoredOut.clip.start, anchoredOut.clip.in, anchoredOut.clip.duration],
      [92, 100 - fps, fps]
    );
    assert.deepEqual([anchoredOut.timeline.inFrame, anchoredOut.timeline.outFrame], [92, 92 + fps]);
  }
  const app = project();
  assert.throws(() => place(app, { anchor: 'sourceIn' }), /节目/);
  Object.assign(app.timeline, { inFrame: 90, outFrame: 120 });
  assert.throws(() => place(app, { anchor: 'sourceOut', range: { start: 0, end: 20 } }), /素材|选段/);
  assert.throws(() => place(app, { anchor: 'sourceIn', range: { start: 290, end: 300 } }), /素材|选段/);
  app.timeline.outFrame = 91;
  assert.equal(place(app, { anchor: 'sourceOut', range: { start: 0, end: 300 } }).clip.in, 299);
});

test('覆盖预演统计真正被覆盖的片段，保留双侧或单侧并删除整段', () => {
  const app = project();
  const within = place(app, { mode: 'overwrite', playheadFrame: 25, snap: false });
  assert.deepEqual(laneParts(within.timeline, 'v1'), [
    [0, 15, 25],
    [25, 60, 15],
    [40, 55, 50],
    [90, 0, 30],
  ]);
  assert.deepEqual(within.overwrite.conflicts, [{ clipId: 'main', trackId: 'v1', start: 25, end: 40 }]);
  assert.equal(within.timeline.clips.find((item) => item.id === 'main').duration, 25);
  app.timeline.clips.push(clip('boundary', 'v1', 120, 30), clip('tail', 'v1', 150, 30));
  const before = structuredClone(app);
  const wide = place(app, {
    mode: 'overwrite',
    range: { start: 0, end: 100 },
    playheadFrame: 50,
    snap: false,
  });
  assert.deepEqual(laneParts(wide.timeline, 'v1'), [
    [0, 15, 50],
    [50, 0, 100],
    [150, 0, 30],
  ]);
  assert.deepEqual(
    wide.overwrite.conflicts.map(({ clipId, start, end }) => [clipId, start, end]),
    [
      ['main', 50, 90],
      ['next', 90, 120],
      ['boundary', 120, 150],
    ]
  );
  const head = place(app, { mode: 'overwrite', playheadFrame: 90 });
  assert.deepEqual(laneParts(head.timeline, 'v1'), [
    [0, 15, 90],
    [90, 60, 15],
    [105, 15, 15],
    [120, 0, 30],
    [150, 0, 30],
  ]);
  assert.equal(head.timeline.clips.find((item) => item.id === 'next').start, 105);
  assert.deepEqual(app, before);
});

test('覆盖保留倒放变速和后段关键帧，拒绝子帧、曲线变速、独立淡变或转场的危险切点', () => {
  const app = project();
  const main = app.timeline.clips[0];
  Object.assign(main, {
    sourceDuration: 135,
    effects: { reverse: true, keyframeOffset: 4, keyframes: { opacity: [{ frame: 30, value: 0.5 }] } },
  });
  const overwrite = { mode: 'overwrite', range: { start: 0, end: 18 }, playheadFrame: 24, snap: false };
  const result = place(app, overwrite);
  assert.deepEqual(laneParts(result.timeline, 'v1'), [
    [0, 114, 24],
    [24, 0, 18],
    [42, 15, 48],
    [90, 0, 30],
  ]);
  const right = result.timeline.clips.find((item) => item.start === 42);
  assert.equal(right.sourceDuration, 72);
  assert.equal(right.effects.keyframeOffset, 46);
  assert.throws(() => place(app, { ...overwrite, playheadFrame: 25 }), /完整素材帧/);
  main.effects.ramp = 'fastMiddle';
  assert.throws(() => place(app, overwrite), /曲线变速/);
  delete main.effects.ramp;
  main.effects.audioIn = 40;
  assert.throws(() => place(app, overwrite), /淡变/);
  delete main.effects.audioIn;
  Object.assign(app.timeline.clips[1], { start: 78, fade_in: 12 });
  assert.throws(() => place(app, { ...overwrite, playheadFrame: 82 }), /叠化|转场/);
});

test('插入顺移同步轨的完整后段，拒绝跨剪点或锁轨，关闭同步的轨道不动', () => {
  const app = project();
  app.timeline.tracks[0].syncLocked = true;
  assert.throws(() => place(app), /同步.*剪点/);
  app.timeline.clips[2].duration = 45;
  app.timeline.clips.push(clip('laterAudio', 'a1', 45, 100, 'lib_2'));
  app.timeline.tracks.push({ ...app.timeline.tracks[1], id: 'v2', syncLocked: false });
  app.timeline.clips.push(clip('stationary', 'v2', 75, 30));
  Object.assign(app.timeline, {
    inFrame: 30,
    outFrame: 45,
    markers: [44, 45, 90].map((frame) => ({ id: 'm' + frame, frame, label: '标记', color: 'blue' })),
  });
  const before = structuredClone(app);
  const next = place(app).timeline;
  assert.deepEqual(laneParts(next, 'a1'), [
    [0, 0, 45],
    [60, 0, 100],
  ]);
  assert.deepEqual(laneParts(next, 'v2'), [[75, 0, 30]]);
  assert.deepEqual(
    next.markers.map((mark) => mark.frame),
    [44, 60, 105]
  );
  assert.deepEqual([next.inFrame, next.outFrame], [30, 45]);
  assert.deepEqual(app, before);
  app.timeline.tracks[0].locked = true;
  assert.throws(() => place(app), /同步.*锁/);
  assert.equal(
    place(app, { playheadFrame: 145, snap: false }).timeline.clips.find((item) => item.id === 'laterAudio')
      .start,
    45
  );
});

test('仅画面静音，独立原声引用相同素材与范围，双轨追加在最晚轨尾对齐', () => {
  const app = withSourceAudio();
  const picture = place(app, { mode: 'append', mapping: 'picture' });
  assert.equal(picture.clip.audioMuted, true);
  assert.equal(picture.timeline.clips.length, 4);
  const separate = place(app, { mode: 'append', mapping: 'separate', audioTrackId: 'a1' });
  const audio = separate.timeline.clips.find((item) => item.detachedFrom === separate.clip.id);
  assert.ok(audio);
  assert.equal(separate.clip.audioDetached, true);
  assert.equal(separate.clip.start, 220);
  assert.deepEqual(
    [audio.track, audio.start, audio.in, audio.duration, audio.asset, audio.splitLinked],
    ['a1', 220, 60, 15, separate.clip.asset, true]
  );
  assert.throws(() => place(project(), { mode: 'append', mapping: 'separate' }), /原声/);
  app.timeline.tracks[0].muted = true;
  assert.throws(() => place(app, { mode: 'append', mapping: 'separate', audioTrackId: 'a1' }), /音轨/);
});

test('双轨覆盖会重新绑定被切开的联动音画，只覆盖其中一轨时整次拒绝', () => {
  const app = withSourceAudio();
  app.timeline.clips = [];
  const original = place(app, { mode: 'append', mapping: 'separate', range: { start: 30, end: 90 } });
  app.timeline = original.timeline;
  app.assets = original.assets;
  const overwrite = { mode: 'overwrite', mapping: 'separate', playheadFrame: 20, snap: false };
  assert.throws(() => place(app, { ...overwrite, mapping: 'embedded' }), /关联|联动/);
  const result = place(app, overwrite);
  assert.equal(result.overwrite.conflicts.length, 2);
  for (const item of result.timeline.clips.filter((clip) => clip.track === 'a1')) {
    const picture = result.timeline.clips.find((clip) => clip.id === item.detachedFrom);
    assert.deepEqual(
      [picture.start, picture.in, picture.duration, picture.audioDetached],
      [item.start, item.in, item.duration, true]
    );
    assert.equal(item.splitLinked, true);
  }
  assert.deepEqual(laneParts(result.timeline, 'a1'), [
    [0, 30, 20],
    [20, 60, 15],
    [35, 65, 25],
  ]);
});

test('J/L 可以整体随动且保留音画相差，插入剪开一侧或显式关闭同步时拦截', () => {
  const app = withSourceAudio();
  app.timeline.tracks[0].syncLocked = true;
  app.timeline.clips = [
    { ...clip('picture', 'v1', 60, 60), in: 8, audioDetached: true },
    { ...clip('voice', 'a1', 50, 80), in: 0, detachedFrom: 'picture', splitLinked: true },
  ];
  const next = place(app).timeline;
  assert.equal(next.clips.find((clip) => clip.id === 'picture').start, 75);
  assert.equal(next.clips.find((clip) => clip.id === 'voice').start, 65);
  assert.throws(() => place(app, { playheadFrame: 55, snap: false }), /同步.*剪点/);
  app.timeline.tracks[0].syncLocked = false;
  assert.throws(() => place(app), /关联|联动/);
});

test('编组可整体平移或完整覆盖，局部裁剪和拆开跨轨声部都被拦截', () => {
  const app = project();
  const [main, next, music] = app.timeline.clips;
  main.groupId = next.groupId = 'group';
  assert.throws(() => place(app), /编组|关联/);
  assert.equal(place(app, { playheadFrame: 0 }).timeline.clips.find((clip) => clip.id === 'next').start, 105);
  assert.throws(() => place(app, { mode: 'overwrite', playheadFrame: 90 }), /编组|关联/);
  assert.equal(
    place(app, { mode: 'overwrite', playheadFrame: 0, range: { start: 0, end: 120 } }).overwrite.conflicts
      .length,
    2
  );
  delete main.groupId;
  delete next.groupId;
  next.stemPair = music.stemPair = 'stems';
  assert.throws(() => place(app, { playheadFrame: 90 }), /声部|关联/);
});

test('插入顺移完整字幕及词时码，覆盖预演完整字幕删除，剪点跨句拒绝', () => {
  const app = project();
  const first = { id: 'first', start: 0, end: 1, text: '之前' };
  const second = {
    id: 'second',
    start: 2,
    end: 2.4,
    text: '下句',
    word_timing: { start: 2, end: 2.4, words: [{ text: '下句', start: 2, end: 2.3, level: 'token' }] },
  };
  const last = { id: 'last', start: 3, end: 3.5, text: '之后' };
  app.editing.captions = [first, second, last];
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const insert = place(app);
  assert.deepEqual(
    insert.editing.captions.map(({ start, end }) => [start, end]),
    [
      [0, 1],
      [2.5, 2.9],
      [3.5, 4],
    ]
  );
  assert.deepEqual(insert.editing.captions[1].word_timing.words[0], {
    text: '下句',
    start: 2.5,
    end: 2.8,
    level: 'token',
  });
  assert.equal(subtitleReview(insert.timeline, insert.assets, insert.editing.captions), '');
  const removal = place(app, { mode: 'overwrite', playheadFrame: 60 });
  assert.deepEqual(removal.editing.captions, [first, last]);
  assert.equal(removal.overwrite.removedCaptions, 1);
  assert.throws(() => place(app, { mode: 'overwrite', playheadFrame: 66, snap: false }), /字幕/);
  assert.throws(() => place(app, { playheadFrame: 66, snap: false }), /字幕/);
});

test('插入保护跨剪点的全局变速或调整层，完整后续调整层随动', () => {
  const app = project();
  const layer = { id: 'layer', name: '调色', start: 30, duration: 60, effects: { saturation: -5 } };
  app.timeline.adjustments = [layer];
  assert.throws(() => place(app), /调整层/);
  app.timeline.adjustments = [{ ...layer, start: 50 }];
  assert.equal(place(app).timeline.adjustments[0].start, 65);
  app.editing.automation = {
    version: 1,
    points: [
      { at: 0, speed: 1, gain: 1 },
      { at: 3, speed: 2, gain: 1 },
    ],
  };
  assert.throws(() => place(app), /曲线/);
});

test('仅原声可独立上音轨，保持视频素材和源时码，也能继续分割', () => {
  const app = withSourceAudio();
  const sound = place(app, { mode: 'append', mapping: 'audio', audioTrackId: 'a1' });
  assert.equal(sound.timeline.clips.length, 4);
  assert.equal(sound.clip.track, 'a1');
  assert.equal(sound.clip.start, 220);
  assert.equal(sound.clip.in, 60);
  assert.equal(sound.assets[sound.clip.asset].kind, 'video');
  assert.ok(sound.clip.detachedFrom);
  assert.equal(sound.clip.splitLinked, undefined);
  assert.equal(
    sound.timeline.clips.some((item) => item.id === sound.clip.detachedFrom),
    false
  );
  const result = place(
    { ...app, timeline: sound.timeline, assets: sound.assets },
    {
      mode: 'overwrite',
      mapping: 'audio',
      playheadFrame: 225,
      snap: false,
      range: { start: 0, end: 3 },
    }
  );
  assert.deepEqual(laneParts(result.timeline, 'a1'), [
    [0, 0, 220],
    [220, 60, 5],
    [225, 0, 3],
    [228, 68, 7],
  ]);
});

test('插入拦截尾端随动字幕越过新节目长度，原工程保持不变', () => {
  const app = project();
  app.editing.captions = [{ id: 'tail', start: 7, end: 7.2, text: '片尾' }];
  const before = structuredClone(app);
  assert.throws(() => place(app), /字幕.*时间线/);
  assert.deepEqual(app, before);
});

test('单音轨插入可以带动同步主轨和另一同步音轨，主轨未随动时节目标记不移动', () => {
  const app = project();
  app.timeline.tracks[1].syncLocked = true;
  app.timeline.tracks.push({ ...app.timeline.tracks[0], id: 'a2', syncLocked: true });
  app.timeline.clips.push(clip('otherSound', 'a2', 100, 30, 'lib_2'));
  app.timeline.markers = [{ id: 'mark', frame: 90, label: '标记', color: 'blue' }];
  const audioInsert = { slot: 'lib_2', trackId: 'a1', playheadFrame: 90 };
  const shifted = place(app, audioInsert).timeline;
  assert.deepEqual(
    [
      shifted.markers[0].frame,
      ...['next', 'otherSound'].map((id) => shifted.clips.find((clip) => clip.id === id).start),
    ],
    [105, 105, 115]
  );
  app.timeline.tracks[1].syncLocked = false;
  const stationary = place(app, audioInsert).timeline;
  assert.equal(stationary.markers[0].frame, 90);
  assert.equal(stationary.clips.find((clip) => clip.id === 'otherSound').start, 115);
});

test('覆盖保持未选中的同步锁轨道，整段替换不增加已满时间线的片段数', () => {
  const app = project();
  Object.assign(app.timeline.tracks[0], { syncLocked: true, locked: true });
  for (let i = 0; i < 997; i++) app.timeline.clips.push(clip('tail' + i, 'a1', 230 + i, 1, 'lib_2'));
  const result = place(app, { mode: 'overwrite', playheadFrame: 90, range: { start: 0, end: 30 } });
  assert.equal(result.timeline.clips.length, 1000);
  assert.equal(result.overwrite.conflicts.length, 1);
  assert.deepEqual(
    result.timeline.clips.filter((clip) => clip.track === 'a1'),
    app.timeline.clips.filter((clip) => clip.track === 'a1')
  );
  assert.throws(() => place(app, { mode: 'overwrite' }), /1000/);
});

test('插入带动明确联动的空闲轨，即使其同步锁尚未设置，保留 J/L 偏移', () => {
  const app = withSourceAudio();
  app.timeline.clips = [
    { ...clip('picture', 'v1', 60, 60), in: 8, audioDetached: true },
    { ...clip('voice', 'a1', 50, 80), detachedFrom: 'picture', splitLinked: true },
    clip('next-audio', 'a1', 155, 20, 'lib_2'),
  ];
  assert.equal(app.timeline.tracks[0].syncLocked, undefined);
  const shift = () => place(app, { playheadFrame: 45, snap: false }).timeline;
  assert.deepEqual(
    ['picture', 'voice', 'next-audio'].map((id) => shift().clips.find((item) => item.id === id).start),
    [75, 65, 170]
  );
  app.timeline.tracks[0].locked = true;
  assert.throws(shift, /联动|关联/);
  app.timeline.tracks[0].locked = false;
  app.timeline.tracks[0].syncLocked = false;
  assert.throws(shift, /联动|关联/);
  assert.equal(app.timeline.clips[0].start, 60);
});

test('插入和覆盖连同图文和外语字幕核对时间，禁止截断译文', () => {
  const app = project();
  const logo = {
    kind: 'image',
    id: 'logo',
    asset: 'lib_3',
    x: 90,
    y: 10,
    width: 8,
    height: 8,
    opacity: 93,
    start: 50,
    duration: 60,
  };
  app.timeline.graphics = [logo];
  app.editing.caption_tracks = [
    {
      id: 'en',
      language: 'en',
      label: '英文',
      enabled: true,
      captions: [{ id: 'a', start: 2, end: 3, text: 'Hello' }],
    },
  ];
  const next = place(app);
  assert.equal(next.timeline.graphics[0].start, 65);
  assert.equal(next.editing.caption_tracks[0].captions[0].start, 2.5);
  assert.throws(() => place(app, { mode: 'overwrite', playheadFrame: 65, snap: false }), /字幕/);
  const replaced = place(app, {
    mode: 'overwrite',
    playheadFrame: 60,
    snap: false,
    range: { start: 0, end: 30 },
  });
  assert.equal(replaced.editing.caption_tracks[0].captions.length, 0);
  assert.equal(replaced.overwrite.removedCaptions, 1);
  assert.deepEqual(replaced.timeline.graphics, [logo]);
});

test('素材台词搜索使用原声连续区间，倍速和曲线下能跨词命中，删掉的内容不能跨剪点拼接', async () => {
  const { projectSpeech } = await import('@/domain/timelineSpeech');
  const items = libraryItems(assets);
  const words = ['海', '边', '有', '山'].map((text, i) => ({
    text,
    start: 2 + i * 0.5,
    end: 2.4 + i * 0.5,
    level: 'token',
  }));
  const sources = new Map([
    ['sample.mov', { words, captions: [{ id: 'c', text: '海边有山', start: 2, end: 3.9 }], silence: [] }],
  ]);
  const base = {
    id: 'a',
    start: 0,
    in: 60,
    asset: 'asset_old',
    track: 'v1',
    duration: 30,
    sourceDuration: 60,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  };
  function lookup(clips, query) {
    const speech = projectSpeech({ ...emptyTimeline(), clips }, assets, sources);
    assert.ok(speech.words.length >= 2);
    return searchLibrary(items, { ...filter, query }, assets, speech.words).flatMap((row) =>
      row.matches.map((match) => match.frame)
    );
  }
  assert.deepEqual(lookup([base], '“海边”'), [60]);
  assert.deepEqual(lookup([{ ...base, effects: { ramp: 'slowMiddle' } }], '边有'), [75]);
  const split = [
    { ...base, sourceDuration: 30, duration: 15 },
    { ...base, id: 'b', in: 90, sourceDuration: 30, duration: 15, start: 15 },
  ];
  assert.deepEqual(lookup(split, '边有'), [75]);
  assert.deepEqual(
    lookup(
      [
        { ...base, sourceDuration: 15, duration: 15 },
        { ...base, id: 'b', in: 90, sourceDuration: 30, duration: 30, start: 30 },
      ],
      '海有'
    ),
    []
  );
});
