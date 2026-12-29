// 验证复合片段的成员编辑、独立子序列提取和原子写回。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const suffix = name.endsWith('/runtime') ? '.ts' : '/index.ts';
    return { shortCircuit: true, url: new URL(name.slice(2) + suffix, source).href };
  },
});
after(() => hooks.deregister());
const { emptyTimeline, splitClip, splitProblem, timelineFrames } = await import('@/domain/timeline');
const { changeTimeline, initialTimelineBook, readTimelineBook, resolveSequences } =
  await import('@/domain/timelineBook');
const { extractSequence } = await import('@/pages/smartEdit/lib/sequenceExtraction');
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

function extractionProject() {
  const book = initialTimelineBook();
  const timeline = { ...emptyTimeline(25), width: 1920, height: 1080 };
  const active = changeTimeline(book, {}, 'test', { timeline, name: '测试' }).content;
  timeline.tracks.push({ ...timeline.tracks[1], id: 'v2', name: '补画面' });
  const first = { ...make('first', 'v1', 30), effects: { keyframes: { x: [{ frame: 5, value: 20 }] } } };
  const last = { ...make('last', 'v1', 60), sourceDuration: 45, volume_db: -4 };
  timeline.clips = [
    { ...make('before', 'v1', 0), audioMuted: true },
    last,
    make('sound', 'a1', 42),
    first,
    { ...make('after', 'v1', 90), audioMuted: true },
  ];
  const ids = ['first', 'last', 'sound'];
  active.timeline = changeCollection(changeCollection(timeline, ids, 'group'), ids, 'compound', '开场');
  const [group] = compounds(active.timeline);
  return { book, active, id: group.id };
}

test('提取后仍停在父级，源区间归零，轨序、素材入点、局部变速和关键帧均保留', () => {
  const { book, active, id } = extractionProject();
  const timeline = active.timeline;
  timeline.markers = [{ id: 'mark', frame: 54, label: '节拍', color: '#ff0000' }];
  timeline.inFrame = 8;
  timeline.outFrame = 94;
  timeline.graphics = [
    {
      id: 'logo',
      kind: 'shape',
      shape: 'ellipse',
      start: 40,
      duration: 100,
      x: 50,
      y: 50,
      width: 8,
      height: 8,
      opacity: 80,
      color: '#ffffff',
    },
  ];
  active.editing.captions.push({ id: 'word', start: 1.5, end: 2, text: '开场' });
  active.subtitles = true;
  const original = structuredClone({ book, active });
  const { book: next, content, sourceId } = extractSequence(book, active, id, '  片头  ');
  assert.equal(next.activeId, 'main');
  assert.deepEqual(next.tabs.slice(0, -1), book.tabs);
  assert.match(sourceId, /^[a-zA-Z0-9_-]{1,64}$/);
  const tab = next.tabs.at(-1);
  assert.equal(tab.id, sourceId);
  assert.equal(tab.name, '片头');
  const [reference] = content.timeline.nested;
  assert.match(reference.id, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.deepEqual(content, {
    ...active,
    timeline: {
      ...timeline,
      clips: [timeline.clips[0], timeline.clips[4]],
      nested: [{ id: reference.id, sourceId, start: 30, in: 0, duration: 60 }],
    },
  });
  assert.equal(timelineFrames(content.timeline), 140);
  const child = tab.draft;
  assert.equal(child.subtitles, false);
  assert.deepEqual(child.editing.captions, []);
  assert.deepEqual(child.editing.automation.points, [{ at: 0, speed: 1, gain: 1 }]);
  assert.deepEqual(child.timeline, {
    ...emptyTimeline(25),
    width: 1920,
    height: 1080,
    clips: [
      { ...make('last', 'v1', 30), sourceDuration: 45, volume_db: -4 },
      make('sound', 'a1', 12),
      { ...make('first', 'v1', 0), effects: { keyframes: { x: [{ frame: 5, value: 20 }] } } },
    ],
  });
  assert.equal(timelineFrames(child.timeline), 60);
  const reopened = readTimelineBook(JSON.parse(JSON.stringify(next)));
  assert.deepEqual(resolveSequences(reopened, content).sources[sourceId], child);
  const entered = changeTimeline(reopened, content, sourceId);
  assert.deepEqual(changeTimeline(entered.book, entered.content, 'main').content, content);
  child.timeline.clips[2].effects.keyframes.x[0].value = 9;
  child.timeline.tracks[0].muted = true;
  assert.deepEqual({ book, active }, original);
});

test('拒绝丢失的复合组、重名、成员锁定、跨组关系和双向原声关联，失败不改变输入', () => {
  const { book, active, id } = extractionProject();
  for (const name of [' ', '主剪辑', '片'.repeat(61)])
    assert.throws(() => extractSequence(book, active, id, name), /名称|同名/);
  assert.throws(() => extractSequence(book, active, 'missing', '新序列'), /复合/);
  for (const [mutate, pattern] of [
    [(t) => (t.tracks[0].locked = true), /锁/],
    [(t) => (t.clips[0].groupId = t.clips[1].groupId), /编组/],
    [(t) => (t.clips[1].audioDetached = true), /原声|分离/],
    [(t) => Object.assign(t.clips[2], { detachedFrom: 'first', splitLinked: true }), /原声|联动/],
    [(t) => t.clips.push({ ...make('linked', 'a1', 100), detachedFrom: 'last' }), /原声|分离/],
    [(t) => Object.assign(t.clips[2], { stem: 'voice', stemPair: 'pair' }), /声部|分离/],
    [(t) => (t.clips[3].start = 30.5), /时间线|片段/],
    [(t) => (t.clips[3].volume_db = 13), /音量|片段/],
  ]) {
    const copy = structuredClone(active);
    mutate(copy.timeline);
    const before = structuredClone({ book, copy });
    assert.throws(() => extractSequence(book, copy, id, '新序列'), pattern);
    assert.deepEqual({ book, copy }, before);
  }
});

test('引用区间须有连续可见画面，拒绝外部叠加、跨边界转场或声音路由变化', () => {
  for (const [mutate, pattern] of [
    [(t) => t.clips.push(make('overlay', 'v2', 89)), /覆盖|重叠|叠加/],
    [(t) => t.clips.push(make('bed', 'a1', 72)), /重叠|声音|音频/],
    [
      (t) => Object.assign(t.clips[4], { start: 85, fade_in: 5, effects: { transition: 'black' } }),
      /转场|重叠/,
    ],
    [(t) => (t.clips[3].duration = 29), /画面|空隙/],
    [(t) => (t.clips[1].disabled = true), /画面|空隙/],
    [(t) => (t.tracks[1].hidden = true), /画面|空隙/],
    [(t) => (t.tracks[2].solo = true), /独奏/],
    [(t) => Object.assign(t.tracks[2], { duckUnder: 'a1', duckDb: 6 }), /压低|闪避/],
    [(t) => (t.clips[0].effects = { duck: 5 }), /压低|闪避/],
    [(t) => (t.tracks[1].compressor = { thresholdDb: -12, ratio: 2 }), /混音|动态/],
    [(t) => (t.tracks[0].reverb = 20), /混音|混响/],
    [(_, editing) => (editing.automation.points[0].gain = 0.8), /音量/],
    [(_, editing) => (editing.automation.points[0].speed = 1.5), /变速/],
  ]) {
    const { book, active, id } = extractionProject();
    mutate(active.timeline, active.editing);
    assert.throws(() => extractSequence(book, active, id, '新序列'), pattern);
  }
});

test('独立预混不能把父级限幅拆成两次，显式静音的组仍能保留父级母带和其他声音', () => {
  const { book, active, id } = extractionProject();
  const { timeline } = active;
  timeline.clips[0].audioMuted = false;
  assert.throws(() => extractSequence(book, active, id, '新序列'), /组外|声音|限幅/);
  timeline.clips[0].audioMuted = true;
  timeline.master = { gainDb: -3 };
  assert.throws(() => extractSequence(book, active, id, '新序列'), /母带|限幅/);
  timeline.clips[0].audioMuted = false;
  for (const clip of timeline.clips) if (clip.compoundId === id) clip.audioMuted = true;
  const result = extractSequence(book, active, id, '静音画面');
  assert.deepEqual(result.content.timeline.master, { gainDb: -3 });
  assert.equal(result.content.timeline.clips[0].audioMuted, false);
  const child = result.book.tabs.at(-1).draft.timeline;
  assert.equal(child.master, undefined);
  assert.ok(child.clips.every((clip) => clip.audioMuted));
});

function addSequence(book, target) {
  const id = 'tab' + book.tabs.length;
  const timeline = emptyTimeline(25);
  if (target) timeline.nested = [{ id: 'ref', sourceId: target, start: 0, in: 0, duration: 1 }];
  else timeline.clips = [make('child', 'v1', 0)];
  const draft = changeTimeline(book, {}, id, { timeline, name: id }).content;
  book.tabs.push({ id, name: id, purpose: '独立时间线', draft });
  return id;
}

test('保留相接的已有引用和组内叠化，末尾只剩引用时父级总长不变', () => {
  const { book, active, id } = extractionProject();
  const sourceId = addSequence(book);
  const existing = { id: 'existing', sourceId, start: 0, in: 0, duration: 30, muted: true };
  active.timeline.nested = [existing];
  active.timeline.clips = active.timeline.clips.filter((clip) => clip.compoundId === id);
  Object.assign(active.timeline.clips[0], { start: 54, fade_in: 6, effects: { transition: 'wipe' } });
  const result = extractSequence(book, active, id, '新序列');
  assert.equal(result.book.tabs.length, 3);
  assert.notEqual(result.sourceId, sourceId);
  assert.equal(result.book.tabs[1], book.tabs[1]);
  assert.deepEqual(result.content.timeline.clips, []);
  assert.equal(result.content.timeline.nested[0], existing);
  assert.equal(timelineFrames(result.content.timeline), 84);
  const child = result.book.tabs.at(-1).draft.timeline;
  assert.equal(child.clips[0].start, 24);
  assert.equal(child.clips[0].fade_in, 6);
  assert.equal(child.clips[0].effects.transition, 'wipe');
  assert.equal(timelineFrames(child), 54);
});

test('从祖先时间线看也不能超过四层，缺失、越界、循环引用都须报错', () => {
  const { book, active, id } = extractionProject();
  let sourceId = book.activeId;
  for (let depth = 0; depth < 3; depth++) sourceId = addSequence(book, sourceId);
  const fourth = extractSequence(book, active, id, '第四层');
  assert.equal(Object.keys(resolveSequences(fourth.book, fourth.content, sourceId).sources).length, 4);
  addSequence(book, sourceId);
  assert.throws(() => extractSequence(book, active, id, '第五层'), /4 层|四层/);
  const bad = initialTimelineBook();
  const child = addSequence(bad);
  const ref = { id: 'old', sourceId: child, start: 0, in: 0, duration: 30, muted: true };
  for (const [patch, pattern] of [
    [{ sourceId: 'gone' }, /丢失|缺失/],
    [{ sourceId: 'main' }, /循环/],
    [{ in: 1 }, /片尾|越界/],
    [{ start: 1 }, /重叠/],
  ]) {
    active.timeline.nested = [{ ...ref, ...patch }];
    assert.throws(() => extractSequence(bad, active, id, '新序列'), pattern);
  }
});

test('旧时间线中不符合嵌套存档或渲染契约的标签、素材槽和片段标识不能被带入新草稿', () => {
  const { book, active, id } = extractionProject();
  const old = { ...book, activeId: 'old.tab', tabs: [{ ...book.tabs[0], id: 'old.tab' }] };
  assert.throws(() => extractSequence(old, active, id, '新序列'), /标识/);
  for (const patch of [
    { asset: '' },
    { asset: 'constructor' },
    { asset: 'a'.repeat(65) },
    { id: 'clip.1' },
  ]) {
    const copy = structuredClone(active);
    Object.assign(copy.timeline.clips[1], patch);
    assert.throws(() => extractSequence(book, copy, id, '新序列'), /标识|素材/);
  }
  active.timeline.tracks[2].id = 'bad track';
  assert.throws(() => extractSequence(book, active, id, '新序列'), /轨道|标识/);
});

test('可写入第 64 个引用，超过实例数或没有空余合成轨时拒绝', () => {
  const { book, active, id } = extractionProject();
  const sourceId = addSequence(book);
  active.timeline.nested = Array.from({ length: 63 }, (_, index) => ({
    id: 'n' + index,
    sourceId,
    start: 120 + index,
    in: 0,
    duration: 1,
    muted: true,
  }));
  const next = extractSequence(book, active, id, '最后一个');
  assert.equal(next.content.timeline.nested.length, 64);
  active.timeline.nested.push({ id: 'last', sourceId, start: 183, in: 0, duration: 1 });
  assert.throws(() => extractSequence(book, active, id, '已满'), /64/);
  delete active.timeline.nested;
  for (let index = 3; index < 24; index++)
    active.timeline.tracks.push({ ...active.timeline.tracks[1], id: 'v' + index });
  assert.throws(() => extractSequence(book, active, id, '已满'), /24|轨道/);
});
