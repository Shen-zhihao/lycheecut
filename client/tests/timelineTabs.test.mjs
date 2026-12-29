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
