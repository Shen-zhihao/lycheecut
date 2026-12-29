// 仅用合成时间线检查原声引用、两轨互补声部和恢复边界。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL(name.slice(2) + (name.endsWith('.ts') ? '' : '/index.ts'), source).href,
    };
  },
});
after(() => hooks.deregister());
const { emptyTimeline } = await import('@/domain/timeline');
const { expandAudio, detachAudio } = await import('@/pages/smartEdit/lib/audioLinks');
const { separateVoice, restoreVoice, voiceAction } = await import('./index.ts');

function project(video = false) {
  const timeline = emptyTimeline();
  timeline.master = { pan: -12, limiterDb: -2 };
  timeline.clips = [
    {
      id: 'source',
      track: video ? 'v1' : 'a1',
      asset: 'sample',
      in: 75,
      start: 45,
      duration: 120,
      sourceDuration: 180,
      keepPitch: false,
      volume_db: -8,
      fade_in: 3,
      fade_out: 5,
      effects: {
        audioCurve: 'smooth',
        keyframeOffset: 4,
        reverse: true,
        keyframes: { volume: [{ frame: 6, value: -6, curve: 'bezier', ease: [0.2, 0.4, 0.4, 1] }] },
      },
    },
  ];
  const assets = {
    sample: {
      kind: video ? 'video' : 'audio',
      path: '/synthetic',
      has_audio: true,
      duration: 10,
      asset_id: 'generated',
    },
  };
  return { timeline, assets };
}

test('单一声部沿用音频原片段，不另占轨道和名额，重新打开后可恢复未经分离的原声', () => {
  for (const part of ['voice', 'background']) {
    const app = project();
    const before = structuredClone(app);
    const { timeline, selectedId } = separateVoice(app, 'source', part);
    assert.equal(selectedId, 'source');
    assert.equal(timeline.tracks, app.timeline.tracks);
    assert.deepEqual(timeline.clips, [{ ...before.timeline.clips[0], stem: part }]);
    assert.equal(voiceAction(timeline, timeline.clips[0]), 'restore');
    const restored = restoreVoice({ ...app, timeline: JSON.parse(JSON.stringify(timeline)) }, selectedId);
    assert.deepEqual(restored.timeline, before.timeline);
    assert.deepEqual(app, before);
  }
});

test('两条同源声部可分别调整，重混保留人声片段身份、音量和关键帧，不改其他片段', () => {
  const app = project();
  const input = app.timeline.clips[0];
  const later = { ...input, id: 'later', start: 200 };
  app.timeline.clips.push(later);
  const before = structuredClone(app);
  const { timeline, selectedId } = separateVoice(app, input.id, 'both');
  const [voice, background] = timeline.clips.filter((item) => item.stem);
  assert.equal(selectedId, input.id);
  assert.equal(voice.stem, 'voice');
  assert.equal(background.stem, 'background');
  assert.ok(voice.stemPair);
  assert.equal(background.stemPair, voice.stemPair);
  assert.notEqual(voice.id, background.id);
  assert.notEqual(voice.track, background.track);
  assert.equal(voiceAction(timeline, background), 'merge');
  assert.equal(timeline.clips[1], later);
  assert.equal(timeline.master, app.timeline.master);
  for (const field of [
    'asset',
    'start',
    'in',
    'duration',
    'sourceDuration',
    'keepPitch',
    'volume_db',
    'fade_in',
    'fade_out',
    'effects',
  ])
    assert.deepEqual(background[field], input[field]);
  background.effects.keyframes.volume[0].ease[1] = 0.1;
  background.audioMuted = true;
  assert.equal(voice.effects.keyframes.volume[0].ease[1], 0.4);
  assert.deepEqual(app, before);
  const merged = restoreVoice({ ...app, timeline }, background.id);
  assert.equal(merged.selectedId, voice.id);
  assert.deepEqual(merged.timeline.clips, app.timeline.clips);
});

test('视频与派生原声共用同一路径，画面仍在原位且不重复发声，可从画面还原，也可保留独立原声', () => {
  for (const mode of ['both', 'voice', 'background']) {
    const app = project(true);
    app.timeline.clips[0].effects.keyframes.x = [{ frame: 8, value: 40 }];
    const before = structuredClone(app);
    const { timeline, selectedId } = separateVoice(app, 'source', mode);
    const [video, ...stems] = timeline.clips;
    assert.deepEqual(video, { ...before.timeline.clips[0], audioDetached: true });
    assert.equal(stems.length, mode === 'both' ? 2 : 1);
    assert.equal(selectedId, stems[0].id);
    assert.equal(voiceAction(timeline, video), mode === 'both' ? 'merge' : 'restore');
    for (const stem of stems) {
      assert.equal(stem.detachedFrom, 'source');
      assert.equal(stem.asset, 'sample');
      assert.equal(stem.effects.keyframes.x, undefined);
      assert.equal(stem.audioDetached, undefined);
      assert.equal(stem.splitLinked, undefined);
    }
    const detached = restoreVoice({ ...app, timeline }, selectedId);
    assert.equal(detached.timeline.clips.length, 2);
    assert.equal(detached.timeline.clips[0].audioDetached, true);
    assert.equal(detached.timeline.clips[1].detachedFrom, 'source');
    assert.equal(detached.timeline.clips[1].stem, undefined);
    const restored = restoreVoice({ ...app, timeline }, video.id);
    assert.equal(restored.selectedId, 'source');
    assert.deepEqual(restored.timeline.clips, before.timeline.clips);
    assert.deepEqual(app, before);
  }
});

test('不复用混音不同、锁定或重叠的音轨，新增声部继承源轨混音但不共用处理器对象', () => {
  const app = project(true);
  const [audio, video] = app.timeline.tracks;
  Object.assign(video, {
    pan: 25,
    compressor: { thresholdDb: -22, ratio: 4 },
    reverb: 9,
    deEss: 17,
    limiterDb: -4,
    bypass: true,
  });
  app.timeline.tracks.push(
    { ...video, id: 'a2', kind: 'audio', locked: true },
    { ...video, id: 'a3', kind: 'audio' }
  );
  const occupied = { ...app.timeline.clips[0], id: 'existing', track: 'a3', asset: 'other' };
  app.timeline.clips.push(occupied);
  const { timeline } = separateVoice(app, 'source', 'both');
  assert.equal(
    timeline.clips.find((item) => item.id === 'existing'),
    occupied
  );
  assert.equal(
    timeline.tracks.find((track) => track.id === 'a1'),
    audio
  );
  for (const stem of timeline.clips.filter((item) => item.stem)) {
    const track = timeline.tracks.find((item) => item.id === stem.track);
    assert.equal(track.kind, 'audio');
    assert.ok(!['a1', 'a2', 'a3'].includes(track.id));
    for (const key of ['pan', 'compressor', 'deEss', 'limiterDb', 'reverb', 'bypass'])
      assert.deepEqual(track[key], video[key]);
    assert.notEqual(track.compressor, video.compressor);
  }
});

test('轨道和片段上限只计真实新增数量，失败后视频不会被部分分离', () => {
  const app = project(true);
  for (let i = 0; i < 998; i++)
    app.timeline.clips.push({ ...app.timeline.clips[0], id: 'tail' + i, start: 300 + i * 120 });
  const before = structuredClone(app);
  assert.throws(() => separateVoice(app, 'source', 'both'), /100/);
  assert.equal(separateVoice(app, 'source', 'voice').timeline.clips.length, 1000);
  assert.deepEqual(app, before);
  const full = project();
  for (let i = 0; i < 22; i++) full.timeline.tracks.push({ ...full.timeline.tracks[1], id: 'v' + (i + 2) });
  assert.throws(() => separateVoice(full, 'source', 'both'), /24|音轨/);
  assert.equal(separateVoice(full, 'source', 'background').timeline.tracks.length, 24);
  Object.assign(full.timeline.tracks.at(-1), { kind: 'audio', id: 'free' });
  assert.equal(separateVoice(full, 'source', 'both').timeline.clips[1].track, 'free');
});

test('拒绝离线、超出素材、无音频、编组、J/L、锁定和交叉淡化，已分离原声不能再次从视频创建', () => {
  for (const change of [
    (app) => {
      app.assets.sample.missing = true;
    },
    (app) => {
      app.assets.sample.has_audio = false;
    },
    (app) => {
      app.assets.sample.duration = 8;
    },
    (app) => {
      app.timeline.tracks[0].locked = true;
    },
    (app) => {
      app.timeline.clips[0].compoundId = 'compound';
    },
    (app) => {
      app.timeline.clips[0].groupId = 'group';
    },
    (app) => {
      app.timeline.clips.push({ ...app.timeline.clips[0], start: 160, id: 'cross', fade_in: 5 });
    },
  ]) {
    const app = project();
    change(app);
    const before = structuredClone(app);
    assert.throws(() => separateVoice(app, 'source', 'both'));
    assert.deepEqual(app, before);
  }
  const app = project(true);
  const expanded = expandAudio(app.timeline, 'source', app.assets);
  for (const clip of expanded.clips)
    assert.throws(() => separateVoice({ ...app, timeline: expanded }, clip.id, 'both'));
  const detached = detachAudio(app.timeline, 'source', app.assets);
  assert.throws(() => separateVoice({ ...app, timeline: detached }, 'source', 'voice'));
  assert.equal(
    separateVoice({ ...app, timeline: detached }, detached.clips[1].id, 'both').timeline.clips.length,
    3
  );
});

test('只有同源、同速、对齐且未分割的两条互补声部能合并，缺失和锁轨不误删', () => {
  const app = project(true);
  const pair = separateVoice(app, 'source', 'both').timeline;
  assert.throws(() => separateVoice({ ...app, timeline: pair }, pair.clips[1].id, 'both'));
  for (const change of [
    (t) => {
      t.clips.pop();
    },
    (t) => {
      t.clips.push({ ...t.clips[2], id: 'third', start: 300 });
    },
    (t) => {
      t.clips[2].start++;
    },
    (t) => {
      t.clips[2].duration--;
    },
    (t) => {
      t.clips[2].in++;
    },
    (t) => {
      t.clips[2].sourceDuration--;
    },
    (t) => {
      t.clips[2].keepPitch = true;
    },
    (t) => {
      t.clips[2].effects.reverse = false;
    },
    (t) => {
      t.clips[2].effects.disabled = true;
    },
    (t) => {
      t.clips[2].stem = 'voice';
    },
    (t) => {
      t.clips[2].detachedFrom = 'wrong';
    },
    (t) => {
      t.clips[2].asset = 'other';
    },
    (t) => {
      t.clips[2].groupId = 'group';
    },
    (t) => {
      t.clips[0].audioDetached = false;
    },
    (t) => {
      t.clips.shift();
    },
    (t) => {
      t.tracks.find((track) => track.id === t.clips[2].track).locked = true;
    },
    (t) => {
      t.tracks.find((track) => track.id === 'v1').locked = true;
    },
    (t) => {
      t.clips.push({
        ...t.clips[2],
        id: 'cross',
        stem: undefined,
        stemPair: undefined,
        start: 160,
        fade_in: 5,
      });
    },
  ]) {
    const timeline = structuredClone(pair);
    change(timeline);
    const before = structuredClone(timeline);
    assert.throws(() => restoreVoice({ ...app, timeline }, pair.clips[1].id));
    assert.deepEqual(timeline, before);
  }
});

test('已有兼容音轨可直接用作两条声部，不改名、不改混音，另一轨的锁定内容保持原位', () => {
  const app = project(true);
  const [first] = app.timeline.tracks;
  first.name = '同期录音';
  const second = { ...first, id: 'free', name: '环境' };
  const locked = { ...first, id: 'locked', locked: true };
  app.timeline.tracks.push(locked, second);
  const before = structuredClone(app);
  const { timeline } = separateVoice(app, 'source', 'both');
  assert.deepEqual(timeline.tracks, before.timeline.tracks);
  assert.deepEqual(
    timeline.clips.slice(1).map((item) => item.track),
    [first.id, second.id]
  );
  assert.equal(
    timeline.tracks.find((track) => track.id === locked.id),
    locked
  );
  assert.deepEqual(app, before);
});

test('两声部共同修剪后可合并到独立轨，画面未对齐时拒绝直接覆盖原声', () => {
  const app = project(true);
  const { timeline } = separateVoice(app, 'source', 'both');
  for (const sound of timeline.clips.slice(1)) {
    sound.duration -= 4;
    sound.sourceDuration -= 6;
  }
  const before = structuredClone(timeline);
  assert.throws(() => restoreVoice({ ...app, timeline }, 'source'), /对齐|时码/);
  const merged = restoreVoice({ ...app, timeline }, timeline.clips[2].id).timeline;
  assert.equal(merged.clips[1].duration, 116);
  assert.equal(merged.clips[1].sourceDuration, 174);
  assert.equal(merged.clips[0].audioDetached, true);
  assert.deepEqual(timeline, before);
});
