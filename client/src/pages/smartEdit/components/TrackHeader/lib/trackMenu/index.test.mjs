// 用内存轨道验证右键目标、锁定范围和实际交给编辑器的写入参数。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audioSources, hasTrackAudio, settingsPatch, trackMenu } from './index.ts';

function setup() {
  const music = { id: 'music', name: '配乐', kind: 'audio', hidden: false, muted: false };
  const video = { ...music, id: 'video', name: '画面', kind: 'video' };
  const narration = { ...music, id: 'speech', name: '解说' };
  const tracks = [music, video, narration];
  const clips = tracks.map((track) => ({ id: 'clip-' + track.id, track: track.id }));
  const calls = [];
  const record =
    (action) =>
    (...args) =>
      calls.push([action, ...args]);
  const options = {
    track: music,
    visible: ['speech', 'video', 'music'],
    editing: {
      t: { tracks, clips },
      toggle: record('toggle'),
      addTrack: record('add'),
      reorder: record('move'),
      removeTrack: record('remove'),
      updateTrack: record('update'),
    },
    locked: false,
    onVoiceover: record('record'),
    locate: record('locate'),
    configure: record('configure'),
  };
  return { music, video, narration, tracks, clips, calls, options };
}

test('联动原声只控制共享锁和声音，定位画面不触发选片、删轨或旁白', () => {
  const { options, video, calls } = setup();
  const { items } = trackMenu({ ...options, track: video, linked: true });
  assert.ok(!items.some(({ label }) => /删除|移除|上移|下移|添加|重命名|旁白/.test(label)));
  for (const item of items) item.run?.();
  assert.deepEqual(calls, [
    ['toggle', 'video', 'locked'],
    ['toggle', 'video', 'muted'],
    ['toggle', 'video', 'syncLocked'],
    ['toggle', 'video', 'solo'],
    ['locate'],
    ['configure', 'sound'],
  ]);
});

test('视频轨的画面开关和整轨原声静音分别写入，保留取消原声独奏入口', () => {
  const { options, video, calls } = setup();
  video.solo = true;
  const menu = trackMenu({ ...options, track: video });
  menu.action.run();
  menu.items.find((item) => item.label.includes('静音')).run();
  menu.items.find((item) => item.label.includes('独奏')).run();
  assert.deepEqual(calls, [
    ['toggle', 'video', 'hidden'],
    ['toggle', 'video', 'muted'],
    ['toggle', 'video', 'solo'],
  ]);
});

test('锁轨后只可解锁和定位，预览期间连解锁也不可写入', () => {
  const { options, video, calls } = setup();
  video.locked = true;
  for (const locked of [false, true]) {
    const { items } = trackMenu({ ...options, track: video, linked: true, locked });
    for (const item of items) {
      if (item.run) item.run();
      else assert.ok(item.reason);
    }
  }
  assert.deepEqual(calls, [['toggle', 'video', 'locked'], ['locate'], ['locate']]);
});

test('独立音轨被锁或预览占用时不进入设置和录音，未提供录音入口时不显示旁白命令', () => {
  const { music, options, calls } = setup();
  for (const locked of [false, true]) {
    music.locked = !locked;
    for (const item of trackMenu({ ...options, locked }).items) item.run?.();
  }
  assert.deepEqual(calls, [['toggle', 'music', 'locked']]);
  const { items } = trackMenu({ ...options, onVoiceover: undefined });
  assert.equal(
    items.some((item) => item.label.includes('旁白')),
    false
  );
});

test('上方和下方加同类轨都以点中轨为准，旁白只发给独立音轨', () => {
  const { options, music, video, calls } = setup();
  for (const track of [music, video]) {
    const { items } = trackMenu({ ...options, track });
    for (const item of items) if (/添加|旁白/.test(item.label)) item.run?.();
  }
  assert.deepEqual(calls, [
    ['record', 'music'],
    ['add', 'audio', 'music', 'above'],
    ['add', 'audio', 'music', 'below'],
    ['add', 'video', 'video', 'above'],
    ['add', 'video', 'video', 'below'],
  ]);
});

test('从显示顺序换算排序跨度，邻轨锁定或目标不存在均不移动', () => {
  const { options, narration, calls } = setup();
  options.visible = ['speech', 'music'];
  for (const locked of [false, true]) {
    narration.locked = locked;
    for (const item of trackMenu(options).items) if (/移/.test(item.label)) item.run?.();
  }
  assert.deepEqual(calls, [['move', 'music', 2]]);
});

test('删除只对可写的空轨开放，保留最后一轨，二十四轨时不能加轨', () => {
  const { options, music, tracks, clips, calls } = setup();
  function remove() {
    const item = trackMenu(options).items.find((item) => item.label.includes('删除'));
    if (item.run) item.run();
    else assert.ok(item.reason);
  }
  remove();
  clips.length = 0;
  music.locked = true;
  remove();
  music.locked = false;
  remove();
  tracks.length = 1;
  remove();
  for (let i = 1; i < 24; i++) tracks.push({ ...music, id: 'other' + i });
  for (const item of trackMenu(options).items) if (item.label.includes('添加')) item.run?.();
  assert.deepEqual(calls, [['remove', 'music']]);
});

test('重命名去掉首尾空白，清除自定义名称恢复同类轨默认编号', () => {
  const { options, narration, calls } = setup();
  assert.deepEqual(settingsPatch(narration, { panel: 'name', name: '  旁白  ' }), { name: '旁白' });
  for (const name of ['', '  ', ' 解说 ']) {
    assert.equal(settingsPatch(narration, { panel: 'name', name }), undefined);
  }
  const menu = trackMenu({ ...options, track: narration });
  menu.items.find((item) => item.label.includes('清除名称')).run();
  assert.deepEqual(calls, [['update', 'speech', { name: '音频 2' }]]);
});

test('高度仅接受 48～132 的整数，色标和高度一次提交，可还原默认值', () => {
  const { music } = setup();
  const color = '#137343';
  const patch = (height) => settingsPatch(music, { panel: 'appearance', height, color });
  for (const value of [48, 132]) assert.deepEqual(patch(String(value)), { height: value, color });
  for (const value of ['47', '48.5', '133', 'NaN']) assert.equal(patch(value), undefined);
  Object.assign(music, { height: 72, color });
  assert.deepEqual(settingsPatch(music, { panel: 'appearance', height: '', color: undefined }), {
    height: undefined,
    color: undefined,
  });
});

test('压低来源使用有声行的真实轨道 ID，排除自身、空轨、离线和已分离的原声', () => {
  const { music, video, narration, clips, options } = setup();
  const audio = { kind: 'audio' };
  const source = { kind: 'video', has_audio: true };
  const rows = [
    { kind: 'video', track: video, items: [{ id: clips[1].id, asset: source }] },
    { kind: 'audio', track: video, linked: true, items: [{ id: clips[1].id, asset: source }] },
    { kind: 'audio', track: music, items: [{ id: clips[0].id, asset: audio }] },
    { kind: 'audio', track: narration, items: [{ id: clips[2].id, asset: audio }] },
  ];
  const ids = () => {
    const { t } = options.editing;
    const sources = rows.filter((row) => hasTrackAudio(t, row)).map((row) => ({ audioSource: row.track.id }));
    return audioSources(t, music.id, sources).map((item) => item.value);
  };
  assert.deepEqual(ids(), ['video', 'speech']);
  clips[1].audioDetached = true;
  rows[3].items = [];
  assert.deepEqual(ids(), []);
  clips[1].audioDetached = false;
  source.has_audio = false;
  assert.deepEqual(ids(), []);
  source.has_audio = true;
  source.missing = true;
  assert.deepEqual(ids(), []);
  source.missing = false;
  clips[1].disabled = true;
  assert.deepEqual(ids(), []);
  clips[2].detachedFrom = clips[1].id;
  rows[3].items = [{ id: clips[2].id, asset: source }];
  assert.deepEqual(ids(), ['speech']);
  clips[2].audioMuted = true;
  assert.deepEqual(ids(), []);
});

test('来源列表保留轨号区分同名轨道，忽略已经删除的轨道和当前轨', () => {
  const { options, music, narration } = setup();
  narration.name = music.name;
  const sources = audioSources(options.editing.t, 'video', [
    { audioSource: 'speech', badge: 'A2' },
    { audioSource: 'old', badge: 'A4' },
    { audioSource: 'video', badge: 'A1' },
    { audioSource: 'music', badge: 'A3' },
  ]);
  assert.deepEqual(
    sources.map((item) => item.value),
    ['speech', 'music']
  );
  assert.notEqual(sources[0].label, sources[1].label);
});

test('增益边界、压低档位和来源均校验，关闭时同时清除来源和衰减', () => {
  const { music } = setup();
  const patch = (gainDb, duckUnder = 'speech', duckDb = 12) =>
    settingsPatch(music, { panel: 'sound', gainDb, duckUnder, duckDb }, [{ value: 'speech' }]);
  for (const gain of [-60, -1.5, 12]) {
    for (const duckDb of [6, 12, 18, 24]) {
      assert.deepEqual(patch(String(gain), 'speech', duckDb), { gainDb: gain, duckUnder: 'speech', duckDb });
    }
  }
  for (const gain of ['-60.1', '12.1', '', ' ', 'NaN']) assert.equal(patch(gain), undefined);
  for (const id of ['music', 'other']) assert.equal(patch('0', id), undefined);
  for (const db of [-12, 0, 9, 30]) assert.equal(patch('0', 'speech', db), undefined);
  Object.assign(music, { duckUnder: 'speech', duckDb: 12 });
  assert.equal(patch('0'), undefined);
  assert.deepEqual(patch('-6'), { gainDb: -6 });
  assert.deepEqual(patch('0', ''), { duckUnder: undefined, duckDb: undefined });
});

test('同步锁可显式开启、关闭或恢复旧工程的自动随动，锁轨时不可改写', () => {
  const { options, video, calls } = setup();
  const automatic = trackMenu({ ...options, track: video });
  assert.equal(automatic.sync.label, '开启同步锁');
  assert.equal(
    automatic.items.find((item) => item.label === '恢复自动随动'),
    undefined
  );
  video.syncLocked = true;
  const explicit = trackMenu({ ...options, track: video });
  assert.equal(explicit.sync.label, '关闭同步锁');
  explicit.sync.run();
  explicit.items.find((item) => item.label === '恢复自动随动').run();
  assert.deepEqual(calls, [
    ['toggle', 'video', 'syncLocked'],
    ['update', 'video', { syncLocked: undefined }],
  ]);
  video.locked = true;
  assert.equal(trackMenu({ ...options, track: video }).sync.run, undefined);
});
