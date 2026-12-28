// 工程素材去重、转写定位、源帧选段与上轨约束的回归测试。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';

const source = new URL(import.meta.url.split('/pages/smartEdit/')[0] + '/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return { shortCircuit: true, url: new URL(name.slice(2) + '/index.ts', source).href };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');
const { transcriptSource, subtitleReview } = await import('@/domain/multitrack');
const { captureTimeline } = await import('@/pages/smartEdit/lib/editProposal');
const { libraryItems, searchLibrary } = await import(
  '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems'
);
const { sourceFrames, scrubFrame, markSource, thumbnailWindow, samplePreview } = await import(
  '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange'
);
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
  while (app.timeline.tracks.length < 8)
    app.timeline.tracks.push({ ...app.timeline.tracks[0], id: 'audio' + app.timeline.tracks.length });
  const before = structuredClone(app);
  assert.throws(() => place(app, { mode: 'overlay', playheadFrame: 61 }), /轨道|8/);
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
  app.timeline.clips[1].start = 107970;
  assert.throws(() => place(app), /60 分钟/);
  const full = project();
  for (let i = 0; i < 96; i++) full.timeline.clips.push(clip('audio' + i, 'a1', 230 + i, 1, 'lib_2'));
  assert.throws(() => place(full), /100/);
  assert.equal(place(full, { playheadFrame: 90 }).timeline.clips.length, 100);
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
