// 外部只读选区不能泄露未选素材或字幕，也不能读取试剪副本。
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { captureMcpSelection } from '../src/pages/smartEdit/lib/mcpSelection/index.ts';

const assets = Object.fromEntries(
  ['one', 'two', 'unused'].map((key) => [
    key,
    {
      kind: 'video',
      name: key + '.mp4',
      path: '/private/' + key,
      asset_id: 'secret_' + key,
      duration: 12,
      has_audio: true,
    },
  ])
);
const clip = {
  track: 'v1',
  id: 'private_first',
  asset: 'one',
  start: 0,
  in: 10,
  duration: 90,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
const timeline = {
  ...emptyTimeline(),
  clips: [clip, { ...clip, id: 'private_second', start: 90, asset: 'two' }],
};
const captions = [
  { id: 'a', start: 0.5, end: 1, text: '秘密' },
  { id: 'b', start: 2.5, end: 3.2, text: '保密' },
];
const app = {
  assets,
  timeline,
  editing: { captions },
  captionProblem: '',
  editorRevision: 'private',
  token: 'secret',
};

test('单片段和整片都只读取实际引用，内部标识、原始素材名、字幕和路径不可见', () => {
  const single = captureMcpSelection(app, { kind: 'clip', id: clip.id });
  assert.equal(single.clips.length, 1);
  assert.equal(single.assets.length, 1);
  assert.equal(single.clips[0].sourceStartFrame, 10);
  assert.doesNotMatch(JSON.stringify(single), /private|secret|mp4|秘密|保密|unused/);
  const full = captureMcpSelection(app, { kind: 'all' });
  assert.equal(full.assets.length, 2);
  assert.deepEqual(full.ranges, [{ startFrame: 0, endFrame: 180 }]);
});

test('不连续台词分别截取授权范围，素材入点随裁边移动，不扩大到中间未选片段', () => {
  const view = captureMcpSelection(app, { kind: 'captions', ids: ['b', 'a'] });
  assert.deepEqual(
    view.clips.map((row) => [row.startFrame, row.endFrame, row.sourceStartFrame]),
    [
      [15, 30, 25],
      [75, 90, 85],
      [90, 96, 10],
    ]
  );
  assert.deepEqual(view.ranges, [
    { startFrame: 15, endFrame: 30 },
    { startFrame: 75, endFrame: 96 },
  ]);
  assert.doesNotMatch(JSON.stringify(view), /private|秘密|保密|mp4/);
});

test('失效选区、过期字幕、空工程、缺失素材不能扩大为整片', () => {
  assert.throws(() => captureMcpSelection(app, { kind: 'clip', id: 'missing' }));
  assert.throws(() => captureMcpSelection(app, { kind: 'captions', ids: ['a', 'bad'] }));
  assert.throws(() =>
    captureMcpSelection({ ...app, captionProblem: '过期' }, { kind: 'captions', ids: ['a'] })
  );
  const empty = { ...app, timeline: emptyTimeline() };
  assert.throws(() => captureMcpSelection(empty, { kind: 'captions', ids: ['a'] }));
  assert.throws(() => captureMcpSelection(empty, { kind: 'clip', id: 'missing' }));
  assert.throws(() => captureMcpSelection({ ...app, timeline: undefined }, { kind: 'all' }));
  assert.deepEqual(captureMcpSelection(empty, { kind: 'all' }), {
    kind: 'all',
    fps: 30,
    durationFrames: 0,
    ranges: [],
    assets: [],
    clips: [],
  });
  assert.throws(() => captureMcpSelection({ ...app, assets: {} }, { kind: 'all' }));
});
test('外部选区保持原有契约，分离画面视为静音，独立原声只在实际可听时生效，禁用片段不共享', () => {
  const detached = { ...clip, id: 'separate', track: 'a1', detachedFrom: clip.id };
  const view = {
    ...app,
    timeline: {
      ...timeline,
      clips: [{ ...clip, audioDetached: true }, detached, { ...timeline.clips[1], disabled: true }],
    },
  };
  const first = captureMcpSelection(view, { kind: 'all' });
  assert.deepEqual(
    first.clips.map((c) => [c.trackKind, c.muted]),
    [
      ['video', true],
      ['audio', false],
    ]
  );
  assert.equal(first.assets.length, 1);
  assert.throws(() => captureMcpSelection(view, { kind: 'clip', id: 'private_second' }));
  const solo = {
    ...view,
    timeline: {
      ...view.timeline,
      tracks: view.timeline.tracks.map((track) => ({ ...track, solo: track.kind === 'video' })),
    },
  };
  assert.equal(captureMcpSelection(solo, { kind: 'clip', id: 'separate' }).clips[0].muted, true);
  const mute = { ...app, timeline: { ...timeline, clips: [{ ...clip, audioMuted: true }] } };
  assert.equal(captureMcpSelection(mute, { kind: 'clip', id: clip.id }).clips[0].muted, true);
});
