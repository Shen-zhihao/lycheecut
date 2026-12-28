// 用合成测量值核对片段增益计算、真峰保护、撤销快照和过期结果处理。
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchLevels, matchedTimeline, readGoal } from './index.ts';

function selection() {
  const clips = ['first', 'second', 'third'].map((id, index) => ({
    id,
    track: 'audio',
    asset: 'audio',
    start: index * 60,
    in: 30,
    duration: 60,
    volume_db: -3,
    fade_in: 3,
    fade_out: 4,
  }));
  const timeline = { clips, tracks: [{ id: 'audio', kind: 'audio' }], master: { gainDb: -6 } };
  const app = {
    timeline,
    timelineActive: true,
    editorRevision: 'first',
    editorProject: { generation: 1, workspaceId: 'local', id: 'draft' },
    timelineBook: { activeId: 'main' },
    assets: { audio: { asset_id: 'synthetic.wav', path: '/synthetic.wav', kind: 'audio', has_audio: true } },
  };
  return { app, clips, locked: false };
}
const goal = { target: -16, ceiling: -1.5 };

test('目标与上限接受常用预设和自定义小数，不把空输入当成零', () => {
  for (const target of [-70, -23, -16, -14, -13.7, -5]) {
    assert.deepEqual(readGoal(String(target), '-1.5'), { target, ceiling: -1.5 });
  }
  for (const target of ['', ' ', 'NaN', '-70.1', '-4.9']) assert.equal(readGoal(target, '-1'), undefined);
  for (const ceiling of ['', ' ', '-18.1', '0.1', 'Infinity'])
    assert.equal(readGoal('-16', ceiling), undefined);
});

test('新增益按素材响度求绝对值，真峰保护优先于目标，正增益不超过 12 dB', () => {
  const scope = selection();
  const rows = matchLevels(
    scope,
    [
      { id: 'first', integrated: -19, truePeak: -8 },
      { id: 'second', integrated: -26, truePeak: -1.04 },
      { id: 'third', integrated: -45, truePeak: -26 },
    ],
    goal
  );
  assert.deepEqual(
    rows.map((row) => row.gain),
    [3, -0.46, 12]
  );
  assert.match(rows[1].note, /真峰/);
  assert.match(rows[2].note, /上限/);
  assert.ok(rows[1].gain + rows[1].measurement.truePeak <= goal.ceiling);
  assert.deepEqual(
    scope.clips.map((clip) => clip.volume_db),
    [-3, -3, -3]
  );
});

const results = [
  { id: 'first', integrated: -20, truePeak: -10 },
  { id: 'second', integrated: -14, truePeak: -1 },
  { id: 'third', integrated: -24, truePeak: -5 },
];

test('跳过静音、低于门限和未知真峰的片段，不推高不可测信号', () => {
  const scope = selection();
  const rows = matchLevels(
    scope,
    [
      { id: 'first', integrated: null, truePeak: null },
      { id: 'second', integrated: null, truePeak: -3 },
      { id: 'third', integrated: -26, truePeak: null },
    ],
    goal
  );
  assert.match(rows[0].note, /静音/);
  assert.match(rows[1].note, /门限/);
  assert.match(rows[2].note, /真峰/);
  assert.ok(rows.every((row) => row.gain === undefined));
  assert.equal(matchedTimeline(scope, scope, rows), undefined);
});

test('只改可调整片段的推子，保留停用的音量关键帧、声部、特效和原撤销快照', () => {
  const scope = selection();
  const before = scope.app.timeline;
  const [first, second, third] = scope.clips;
  first.stem = 'voice';
  first.stemPair = 'pair';
  first.effects = { keyframes: { x: [{ frame: 0, value: 4 }] }, denoise: 10 };
  second.effects = { disabled: true, keyframes: { volume: [{ frame: 4, value: -9 }] } };
  third.audioMuted = true;
  const rows = matchLevels(scope, results, goal);
  assert.match(rows[1].note, /关键帧/);
  assert.match(rows[2].note, /静音/);
  assert.deepEqual(
    rows.map((row) => row.gain),
    [4, undefined, undefined]
  );
  const next = matchedTimeline(scope, scope, rows);
  assert.notEqual(next, before);
  assert.deepEqual(next.clips[0], { ...first, volume_db: 4 });
  assert.equal(next.clips[1], second);
  assert.equal(next.clips[2], third);
  assert.equal(next.master, before.master);
  assert.equal(before.clips[0].volume_db, -3);
});

test('多段一次生成新时间线，重测同目标不叠加增益，既有结果不能用于其他工程', () => {
  const first = selection();
  const rows = matchLevels(first, results, goal);
  const next = matchedTimeline(first, first, rows);
  assert.deepEqual(
    next.clips.map((clip) => clip.volume_db),
    [4, -2, 3.5]
  );
  const refreshed = { ...first, app: { ...first.app, timeline: next }, clips: next.clips };
  const repeated = matchLevels(refreshed, results, goal);
  assert.equal(matchedTimeline(refreshed, refreshed, repeated), undefined);
  for (const current of [
    { ...first, locked: true },
    { ...first, clips: first.clips.slice(1) },
    { ...first, app: { ...first.app, timelineActive: false } },
    { ...first, app: { ...first.app, editorRevision: 'other' } },
    { ...first, app: { ...first.app, timelineBook: { activeId: 'other' } } },
    { ...first, app: { ...first.app, editorProject: { ...first.app.editorProject, generation: 2 } } },
    refreshed,
  ])
    assert.equal(matchedTimeline(first, current, rows), undefined);
  first.app.timeline.tracks[0].locked = true;
  assert.equal(matchedTimeline(first, first, rows), undefined);
});

test('增益下限仍不能保护真峰时跳过，其他片段保留可达的增益', () => {
  const rows = matchLevels(
    selection(),
    [
      { id: 'first', integrated: -5, truePeak: -1 },
      { id: 'second', integrated: -12, truePeak: 50 },
      { id: 'third', integrated: -69, truePeak: -50 },
    ],
    { target: -70, ceiling: -18 }
  );
  assert.deepEqual(
    rows.map((row) => row.gain),
    [-60, undefined, -1]
  );
  assert.match(rows[0].note, /下限/);
  assert.match(rows[1].note, /跳过/);
});

test('编辑目标时保留已测素材信息，输入无效或回执缺项时不写入', () => {
  const scope = selection();
  const incomplete = matchLevels(scope, results.slice(0, 2), goal);
  assert.equal(matchedTimeline(scope, scope, incomplete), undefined);
  const pending = matchLevels(scope, results, undefined);
  assert.deepEqual(
    pending.map((row) => row.measurement),
    results
  );
  assert.equal(matchedTimeline(scope, scope, pending), undefined);
});

test('确认时再检查轨道静音、片段禁用、音量关键帧和离线素材', () => {
  const scope = selection();
  const rows = matchLevels(scope, results, goal);
  scope.app.timeline.tracks[0].muted = true;
  assert.equal(matchedTimeline(scope, scope, rows), undefined);
  scope.app.timeline.tracks[0].muted = false;
  scope.clips[0].disabled = true;
  assert.equal(matchedTimeline(scope, scope, rows), undefined);
  scope.clips[0].disabled = false;
  scope.clips[0].effects = { keyframes: { volume: [{ frame: 0, value: 0 }] } };
  assert.equal(matchedTimeline(scope, scope, rows), undefined);
  delete scope.clips[0].effects;
  scope.app.assets.audio.missing = true;
  assert.equal(matchedTimeline(scope, scope, rows), undefined);
});
