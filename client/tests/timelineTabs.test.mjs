// 多时间线归档与切换回归测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyTimeline } from '../../packages/editor-core/src/timeline.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import {
  readTimeline,
  readTimelineBook,
  changeTimeline,
  initialTimelineBook,
} from '../src/domain/timelineBook/index.ts';

const main = {
  timeline: emptyTimeline(),
  editing: normalizeEditing({ captions: [{ id: 'a', start: 0, end: 1, text: '第一稿' }] }),
  subtitles: true,
};
test('新建空时间线和多机位时间线不继承当前字幕、变速或母带，也不会清空原时间线', () => {
  const nextTimeline = { ...emptyTimeline(25), width: 1920, height: 1080 };
  const next = changeTimeline(initialTimelineBook(), main, 'concert', {
    timeline: nextTimeline,
    name: '现场',
  });
  assert.equal(next.book.tabs.at(-1).name, '现场');
  assert.deepEqual(next.content, { timeline: nextTimeline, editing: normalizeEditing(), subtitles: false });
  assert.deepEqual(changeTimeline(next.book, next.content, 'main').content, main);
});

const instance = (id, sourceId, start = 0, duration = 30) => ({ id, sourceId, start, duration, in: 0 });
const childSequence = (id, fps = 30) => ({
  id,
  name: '子序列 ' + id,
  purpose: '测试',
  draft: {
    timeline: {
      ...emptyTimeline(fps),
      clips: [
        {
          id: id + '-clip',
          asset: 'lib_' + id,
          track: 'v1',
          start: 0,
          in: 0,
          duration: 150,
          fade_in: 0,
          fade_out: 0,
          volume_db: 0,
        },
      ],
    },
    editing: normalizeEditing(),
    subtitles: false,
  },
});

test('子序列插入预算与渲染层级一致，首尾相接复用，重叠一帧新增合成轨', async () => {
  const { resolveSequences } = await import('../src/domain/timelineBook/index.ts');
  const book = initialTimelineBook();
  book.tabs.push(childSequence('opening'));
  const timeline = emptyTimeline();
  while (timeline.tracks.length < 23)
    timeline.tracks.push({ ...timeline.tracks[0], id: 'extra' + timeline.tracks.length });
  timeline.nested = [instance('intro', 'opening', 0), instance('tail', 'opening', 30)];
  assert.ok(resolveSequences(book, { ...main, timeline }).sources.opening);
  timeline.nested[1].start = 29;
  assert.throws(() => resolveSequences(book, { ...main, timeline }), /24/);
});

test('子序列引用可重用，渲染只携带可达依赖和真实媒体槽，原工程不写入渲染快照', async () => {
  const { resolveSequences, sequenceChoices } = await import('../src/domain/timelineBook/index.ts');
  const { timelineFrames } = await import('../../packages/editor-core/src/timeline.ts');
  const book = initialTimelineBook();
  const source = childSequence('one');
  const inner = childSequence('two');
  source.draft.timeline.nested = [instance('grand', 'two')];
  book.tabs.push(source, inner, childSequence('unused'));
  const current = {
    ...main,
    timeline: { ...main.timeline, nested: [instance('first', 'one'), instance('second', 'one', 60)] },
  };
  assert.equal(timelineFrames(current.timeline), 90);
  const before = structuredClone(current);
  const { sources, slots } = resolveSequences(book, current);
  assert.deepEqual(Object.keys(sources).sort(), ['one', 'two']);
  assert.deepEqual([...slots].sort(), ['lib_one', 'lib_two']);
  assert.deepEqual(current, before);
  assert.equal(sequenceChoices(book, current).find((choice) => choice.id === 'two').frames, 150);
  const child = changeTimeline(book, current, 'one');
  assert.match(
    sequenceChoices(child.book, child.content).find((choice) => choice.id === 'main').problem,
    /循环/
  );
  child.content.timeline.clips[0].volume_db = -6;
  const back = changeTimeline(child.book, child.content, 'main');
  assert.equal(resolveSequences(back.book, back.content).sources.one.timeline.clips[0].volume_db, -6);
});

test('子序列使用变速后的输出时钟，拒绝非法边界、循环、缺失、越层和跨帧率引用', async () => {
  const { resolveSequences, sequenceChoices } = await import('../src/domain/timelineBook/index.ts');
  const book = initialTimelineBook();
  const child = childSequence('one', 25);
  child.draft.editing.automation = { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] };
  book.tabs.push(child);
  const current = { ...main, timeline: { ...emptyTimeline(25), nested: [instance('x', 'one', 0, 75)] } };
  assert.equal(sequenceChoices(book, current)[0].frames, 75);
  assert.ok(resolveSequences(book, current).sources.one);
  const invalid = (changes) => ({
    ...current,
    timeline: { ...current.timeline, nested: [{ ...current.timeline.nested[0], ...changes }] },
  });
  for (const changes of [
    { in: 1 },
    { sourceId: 'main' },
    { sourceId: 'gone' },
    { id: '../x' },
    { volumeDb: -61 },
    { transparent: 'true' },
    { start: -1 },
    { duration: 0 },
    { in: 1.5 },
    { path: '/private' },
    { muted: 1 },
  ])
    assert.throws(() => resolveSequences(book, invalid(changes)));
  assert.throws(() => readTimeline({ ...current.timeline, sequenceSources: {} }));
  assert.throws(() =>
    readTimeline({ ...current.timeline, nested: [instance('x', 'one'), instance('x', 'one')] })
  );
  child.draft.timeline.fps = 30;
  assert.throws(() => resolveSequences(book, current), /帧率/);
  child.draft.timeline.fps = 25;
  child.draft.timeline.nested = [instance('cyclic', 'main')];
  assert.throws(() => resolveSequences(book, current), /循环/);
  for (let index = 2; index <= 5; index++) {
    const id = 'level' + index;
    book.tabs.at(-1).draft.timeline.nested = [instance('deeper', id)];
    book.tabs.push(childSequence(id, 25));
  }
  assert.throws(() => resolveSequences(book, current), /层/);
});
test('单时间线旧工程无需迁移，复制后不共享字幕对象', () => {
  const old = readTimelineBook(undefined);
  assert.deepEqual(old, initialTimelineBook());
  const next = changeTimeline(old, main, 'alt', true);
  assert.notEqual(next.content.timeline, main.timeline);
  assert.notEqual(next.content.editing.captions, main.editing.captions);
  assert.equal(next.book.tabs[0].draft, main);
  assert.equal(next.book.tabs[1].draft, undefined);
});
test('往返保存重开时，当前内容由兼容字段提供，非当前版本不变', () => {
  const alt = changeTimeline(initialTimelineBook(), main, 'alt', true);
  alt.content.timeline.width = 1920;
  alt.content.timeline.height = 1080;
  alt.content.subtitles = false;
  alt.content.editing.captions[0].text = '横屏稿';
  const back = changeTimeline(alt.book, alt.content, 'main');
  assert.deepEqual(back.content, main);
  const restored = readTimelineBook(JSON.parse(JSON.stringify(back.book)));
  const second = changeTimeline(restored, main, 'alt');
  assert.deepEqual(second.content, alt.content);
  assert.equal(second.book.tabs[1].draft, undefined);
  assert.equal(second.book.tabs[0].draft.timeline.width, 1080);
});
test('拒绝丢失草稿、重复标识、非法轨道和活动项错位', () => {
  const { book } = changeTimeline(initialTimelineBook(), main, 'b', true);
  assert.throws(() => readTimelineBook({ ...book, activeId: 'lost' }));
  assert.throws(() => readTimelineBook({ ...book, tabs: [...book.tabs, book.tabs[1]] }));
  assert.throws(() => readTimelineBook({ ...book, tabs: [{ ...book.tabs[0], draft: null }, book.tabs[1]] }));
  assert.throws(() =>
    readTimelineBook({
      ...book,
      tabs: [
        { ...book.tabs[0], draft: { ...main, timeline: { ...main.timeline, tracks: [] } } },
        book.tabs[1],
      ],
    })
  );
  assert.throws(() => changeTimeline(book, main, 'missing'));
});
test('带分离原声、轨道增益和色标的时间线重新打开，拒绝无效的新字段', () => {
  const { book } = changeTimeline(initialTimelineBook(), structuredClone(main), 'alt', true);
  const timeline = book.tabs[0].draft.timeline;
  Object.assign(
    timeline.tracks.find((track) => track.kind === 'audio'),
    { height: 78, gainDb: -3, duckUnder: 'v1', duckDb: 12, color: '#2F5FD0' }
  );
  const video = {
    id: 'picture',
    track: 'v1',
    asset: 'asset_x',
    start: 0,
    in: 0,
    duration: 30,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
  };
  timeline.clips = [
    { ...video, audioDetached: true },
    { ...video, id: 'voice', track: 'a1', detachedFrom: 'picture', audioMuted: true },
  ];
  const restored = readTimelineBook(JSON.parse(JSON.stringify(book)));
  assert.deepEqual(restored.tabs[0].draft.timeline, timeline);
  for (const invalid of [
    { height: -1 },
    { color: 'invalid' },
    { gainDb: '4' },
    { duckDb: 50 },
    { duckUnder: 'missing' },
  ]) {
    const bad = structuredClone(book);
    Object.assign(
      bad.tabs[0].draft.timeline.tracks.find((track) => track.kind === 'audio'),
      invalid
    );
    assert.throws(() => readTimelineBook(bad));
  }
  for (const invalid of [
    { disabled: 1 },
    { audioMuted: 'true' },
    { audioDetached: true },
    { detachedFrom: 'voice' },
  ]) {
    const bad = structuredClone(book);
    Object.assign(bad.tabs[0].draft.timeline.clips[1], invalid);
    assert.throws(() => readTimelineBook(bad));
  }
});

test('当前工程与时间线副本都验证关键帧、调整层和倍率，保存重开保留曲线', () => {
  const clip = {
    id: 'shot',
    asset: 'asset_test',
    track: 'v1',
    in: 0,
    start: 0,
    duration: 60,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
    sourceDuration: 120,
    keepPitch: false,
    effects: {
      keyframeOffset: 2,
      keyframes: {
        scale: [
          { frame: 2, value: 100, curve: 'bezier', ease: [0.2, 0, 0.9, 1] },
          { frame: 61, value: 125 },
        ],
      },
    },
  };
  const layer = { id: 'l', name: '开头', start: 10, duration: 22, effects: { exposure: -0.5, contrast: 25 } };
  const timeline = { ...emptyTimeline(), clips: [clip], adjustments: [layer] };
  const { book } = changeTimeline(initialTimelineBook(), { ...main, timeline }, 'separate', true);
  assert.deepEqual(readTimelineBook(JSON.parse(JSON.stringify(book))).tabs[0].draft.timeline, timeline);
  assert.deepEqual(readTimeline(structuredClone(timeline)), timeline);
  for (const change of [
    { sourceDuration: 0 },
    { sourceDuration: 3 },
    { sourceDuration: 6010 },
    { keepPitch: 'false' },
    { groupId: 0 },
    { compoundId: [] },
    { splitLinked: true },
    {
      effects: {
        keyframes: {
          scale: [
            { value: 100, frame: 3 },
            { value: 120, frame: 1 },
          ],
        },
      },
    },
    { effects: { keyframes: { volume: [{ value: 100, frame: 2 }] } } },
    { effects: { keyframes: { x: [{ value: 12, frame: 2, ease: [1, 0, 0.4, 0.7] }] } } },
  ]) {
    assert.throws(() => readTimeline({ ...timeline, clips: [{ ...clip, ...change }] }));
  }
  for (const adjustments of [
    [layer, layer],
    [{ ...layer, start: -1 }],
    [{ ...layer, effects: { grain: 101 } }],
    { title: 'bad' },
  ]) {
    assert.throws(() => readTimeline({ ...timeline, adjustments }));
  }
});
test('不允许旧的整片剪切流程把变速素材时码当成普通片段，也不能裁掉调整层', async () => {
  const { wholeSource, mergeCuts } = await import('../../packages/renderer/runtime/wholeEdit.js');
  const video = {
    id: 'shot',
    asset: 'main',
    track: 'v1',
    in: 0,
    start: 0,
    duration: 60,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
  };
  const assets = { main: { kind: 'video', has_audio: true } };
  const plain = { ...emptyTimeline(), clips: [video] };
  assert.equal(wholeSource(plain, main.editing, assets).frames, 60);
  for (const timeline of [
    { ...plain, clips: [{ ...video, sourceDuration: 120 }] },
    { ...plain, clips: [{ ...video, effects: { keyframes: { scale: [{ frame: 12, value: 120 }] } } }] },
    { ...plain, adjustments: [{ id: 'a', name: '调整', start: 0, duration: 30, effects: { grain: 10 } }] },
  ]) {
    assert.throws(() => wholeSource(timeline, main.editing, assets), /整片/);
    assert.throws(() => mergeCuts(timeline, main.editing, [{ start: 0, end: 11, index: 0 }]), /整片/);
  }
});

test('原生帧率下图文和多语言轨在时间线副本里独立，非法图文拒绝打开', () => {
  const timeline = emptyTimeline(25);
  timeline.graphics = [
    {
      id: 'graphic-title',
      kind: 'text',
      text: '胶片相机',
      color: '#ffffff',
      align: 'center',
      fontSize: 7,
      x: 50,
      y: 25,
      width: 70,
      height: 12,
      opacity: 100,
      start: 0,
      duration: 75,
    },
  ];
  const editing = normalizeEditing({
    captions: [],
    caption_tracks: [
      {
        id: 'en',
        label: 'English',
        language: 'en',
        enabled: true,
        captions: [{ id: 'en1', start: 0, end: 1, text: 'Camera' }],
      },
    ],
  });
  const copy = changeTimeline(initialTimelineBook(), { timeline, editing, subtitles: true }, 'version', true);
  copy.content.timeline.graphics[0].text = '副本标题';
  copy.content.editing.caption_tracks[0].captions[0].text = 'Another version';
  const archived = readTimelineBook(JSON.parse(JSON.stringify(copy.book))).tabs[0].draft;
  assert.equal(archived.timeline.graphics[0].text, '胶片相机');
  assert.equal(archived.editing.caption_tracks[0].captions[0].text, 'Camera');
  for (const bad of [{ duration: 0 }, { y: 105 }, { color: 'green' }, { kind: 'background' }]) {
    assert.throws(() => readTimeline({ ...timeline, graphics: [{ ...timeline.graphics[0], ...bad }] }));
  }
});

test('重构副本继承原字幕、自动化和画面参数，独立撤销且切换后原稿不变', () => {
  const copy = changeTimeline(initialTimelineBook(), main, 'vertical', {
    timeline: { ...main.timeline, width: 1080, height: 1920 },
    name: '重构 9:16',
    copyCurrent: true,
  });
  assert.equal(copy.content.subtitles, true);
  assert.deepEqual(copy.content.editing, main.editing);
  copy.content.editing.captions[0].text = '竖屏版';
  const original = changeTimeline(copy.book, copy.content, 'main');
  assert.equal(original.content.editing.captions[0].text, '第一稿');
  assert.equal(original.book.tabs[1].draft.timeline.height, 1920);
});
