// 分离与重链只改工程数据，投影、字幕时码和渲染绑定共用原视频素材。
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyTimeline, splitClip } from '../../packages/editor-core/src/timeline.ts';
import { cutTimelineRanges, transcriptSource } from '../../packages/editor-core/src/multitrack.ts';
import { projectSpeech, speechSources } from '../../packages/editor-core/src/timelineSpeech.ts';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { clipClock } from '../../packages/renderer/clipClock.cjs';
import { detachAudio, relinkAudio } from '../src/pages/smartEdit/lib/audioLinks/index.ts';
import { timelineRows } from '../src/pages/smartEdit/lib/timelineRows/index.ts';

const assets = {
  camera: { kind: 'video', path: '/camera', asset_id: 'movie', name: '访谈', has_audio: true, duration: 8 },
};
const clip = {
  id: 'take',
  asset: 'camera',
  track: 'v1',
  start: 30,
  in: 60,
  duration: 90,
  volume_db: -8,
  fade_in: 4,
  fade_out: 6,
};
const timeline = { ...emptyTimeline(), clips: [clip] };
const sources = new Map([
  [
    'movie',
    {
      words: [{ start: 2.5, end: 3, text: '对白', level: 'token' }],
      captions: [{ start: 2.5, end: 3, text: '对白' }],
      silence: [],
    },
  ],
]);

test('同源原声分离后只出现一次，保留入点、局部时钟、声音效果和视频调色', () => {
  const video = {
    ...clip,
    effects: {
      voice: true,
      mid: -2,
      audioCurve: 'smooth',
      audioIn: 3,
      ramp: 'fastMiddle',
      reverse: true,
      look: 'warm',
    },
  };
  const input = { ...timeline, clips: [video] };
  const before = structuredClone(input);
  const detached = detachAudio(input, 'take', assets);
  assert.deepEqual(input, before);
  assert.equal(detached.clips[0].audioDetached, true);
  const audio = detached.clips[1];
  assert.notEqual(audio.id, video.id);
  assert.equal(audio.detachedFrom, video.id);
  assert.equal(audio.track, 'a1');
  for (const key of ['asset', 'start', 'in', 'duration', 'volume_db', 'fade_in', 'fade_out'])
    assert.equal(audio[key], video[key]);
  assert.deepEqual(audio.effects, {
    voice: true,
    mid: -2,
    audioCurve: 'smooth',
    audioIn: 3,
    ramp: 'fastMiddle',
    reverse: true,
  });
  const map = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 0.7 }] }, 8);
  const rows = timelineRows(detached, assets, map, audio.id);
  assert.deepEqual(
    rows.map((row) => row.badge),
    ['V1', 'A1']
  );
  const [item] = rows[1].items;
  assert.equal(rows[1].linked, undefined);
  assert.equal(item.originalAudio, true);
  assert.equal(item.asset, assets.camera);
  assert.deepEqual([item.start, item.end, item.offset, item.selected], [0.5, 2, 2, true]);
  const reopened = JSON.parse(JSON.stringify(detached));
  assert.deepEqual(relinkAudio(reopened, audio.id, assets), before);
  const changed = reopened.clips[1];
  changed.volume_db = -2;
  changed.audioMuted = true;
  changed.effects = { ...changed.effects, mid: 4, audioOut: 12 };
  delete changed.effects.voice;
  const [restored] = relinkAudio(reopened, 'take', assets).clips;
  assert.deepEqual(restored.effects, {
    mid: 4,
    look: 'warm',
    audioCurve: 'smooth',
    audioIn: 3,
    audioOut: 12,
    ramp: 'fastMiddle',
    reverse: true,
  });
  assert.equal(restored.volume_db, -2);
  assert.equal(restored.audioMuted, true);
});

test('叠化产生的隐式声音淡出随分离保留，锁定、占用和混音不同的音轨不被改写', () => {
  const input = structuredClone(timeline);
  Object.assign(input.tracks[1], { muted: true, solo: true, gainDb: -5 });
  input.clips.push({ ...clip, id: 'next', start: 105, in: 0, fade_in: 15 });
  const next = detachAudio(input, 'take', assets);
  const audio = next.clips.at(-1);
  const track = next.tracks.find((item) => item.id === audio.track);
  assert.deepEqual([track.kind, track.muted, track.solo, track.gainDb], ['audio', true, true, -5]);
  assert.equal(audio.effects?.audioOut ?? audio.fade_out, 15);
  assert.equal(next.clips[0].fade_out, 6);
  assert.deepEqual(next.tracks[0], input.tracks[0]);
  for (const flag of ['locked', 'muted', 'solo']) {
    const other = structuredClone(timeline);
    other.tracks[0][flag] = true;
    assert.notEqual(detachAudio(other, 'take', assets).clips.at(-1).track, 'a1');
  }
  const occupied = { ...timeline, clips: [clip, { ...clip, id: 'bed', asset: 'music', track: 'a1' }] };
  assert.notEqual(detachAudio(occupied, 'take', assets).clips.at(-1).track, 'a1');
});

test('分离保留片段静音、禁用和旁路，独立淡变写回后不改画面淡变', () => {
  for (const patch of [
    { audioMuted: true },
    { disabled: true },
    { effects: { disabled: true, bass: 4, reverse: true } },
  ]) {
    const input = { ...timeline, clips: [{ ...clip, ...patch }] };
    const detached = detachAudio(input, 'take', assets);
    const audio = detached.clips[1];
    for (const key of Object.keys(patch)) assert.deepEqual(audio[key], patch[key]);
    assert.deepEqual(relinkAudio(detached, audio.id, assets), input);
  }
  const detached = detachAudio(timeline, 'take', assets);
  Object.assign(detached.clips[1], { fade_in: 11, fade_out: 7 });
  const [restored] = relinkAudio(detached, 'take', assets).clips;
  assert.deepEqual(restored, { ...clip, effects: { audioIn: 11, audioOut: 7 } });
});

test('轨道、素材、时码、变速和数量边界在写入前复核', () => {
  for (const patch of [
    { missing: true },
    { path: '' },
    { has_audio: false },
    { kind: 'image' },
    { duration: 4 },
  ]) {
    assert.throws(
      () => detachAudio(timeline, 'take', { camera: { ...assets.camera, ...patch } }),
      /素材|原声|音频|时长/
    );
  }
  const tracks = Array.from({ length: 24 }, (_, index) => ({ ...timeline.tracks[1], id: 'v' + (index + 1) }));
  assert.equal(detachAudio({ ...timeline, tracks: tracks.slice(0, -1) }, 'take', assets).tracks.length, 24);
  assert.throws(() => detachAudio({ ...timeline, tracks }, 'take', assets), /24 轨/);
  const clips = Array.from({ length: 1000 }, (_, index) => ({
    ...clip,
    id: index ? 'take_' + index : clip.id,
    start: clip.start + index * clip.duration,
  }));
  assert.equal(detachAudio({ ...timeline, clips: clips.slice(0, -1) }, 'take', assets).clips.length, 1000);
  assert.throws(() => detachAudio({ ...timeline, clips }, 'take', assets), /1000 个片段/);
  const locked = structuredClone(timeline);
  locked.tracks[1].locked = true;
  assert.throws(() => detachAudio(locked, 'take', assets), /锁/);
  const detached = detachAudio(timeline, 'take', assets);
  assert.throws(() => detachAudio(detached, 'take', assets), /分离/);
  for (const track of detached.tracks) {
    const tracks = detached.tracks.map((item) => (item === track ? { ...item, locked: true } : item));
    assert.throws(() => relinkAudio({ ...detached, tracks }, 'take', assets), /锁/);
  }
  const [video, audio] = detached.clips;
  for (const patch of [
    { start: 31 },
    { in: 61 },
    { duration: 89 },
    { asset: 'other' },
    { effects: { ramp: 'slowMiddle' } },
    { effects: { reverse: true } },
  ])
    assert.throws(
      () => relinkAudio({ ...detached, clips: [video, { ...audio, ...patch }] }, audio.id, assets),
      /素材|同步|时码|变速|倒放/
    );
  assert.throws(
    () => relinkAudio({ ...detached, clips: [video, audio, { ...audio, id: 'copy' }] }, 'take', assets),
    /多|唯一/
  );
  assert.throws(() => relinkAudio({ ...detached, clips: [audio] }, audio.id, assets), /视频|画面/);
  assert.deepEqual(relinkAudio({ ...detached, clips: [video] }, 'take', assets), timeline);
});

test('主轨转写沿用实际发声的原声片段，独立移动、删除、静音和独奏均更新来源', () => {
  const detached = detachAudio(timeline, 'take', assets);
  const [video, audio] = detached.clips;
  const original = transcriptSource(timeline, assets);
  assert.equal(transcriptSource(detached, assets), original);
  assert.deepEqual(projectSpeech(detached, assets, sources), projectSpeech(timeline, assets, sources));
  const moved = { ...detached, clips: [video, { ...audio, start: 60 }] };
  assert.notEqual(transcriptSource(moved, assets), original);
  assert.equal(projectSpeech(moved, assets, sources).captions[0].start, 2.5);
  for (const clips of [
    [video],
    [video, { ...audio, audioMuted: true }],
    [video, { ...audio, disabled: true }],
    [{ ...clip, disabled: true }],
    [{ ...clip, audioMuted: true }],
    [{ ...clip, effects: { reverse: true } }],
  ]) {
    const input = { ...detached, clips };
    assert.notEqual(transcriptSource(input, assets), original);
    assert.equal(speechSources(input, assets).size, 0);
    assert.equal(projectSpeech(input, assets, sources).captions.length, 0);
  }
  const solo = {
    ...detached,
    tracks: detached.tracks.map((track) => ({ ...track, solo: track.id === 'v1' })),
  };
  assert.equal(speechSources(solo, assets).size, 0);
  const muted = {
    ...detached,
    tracks: detached.tracks.map((track) => ({ ...track, muted: track.id === 'v1' })),
  };
  assert.equal(speechSources(muted, assets).size, 1);
});

test('只切画面不能把仍在发声的后半段当作已删除的原声', () => {
  const detached = detachAudio(timeline, 'take', assets);
  const split = splitClip(detached, 'take', 75);
  const right = split.clips.find((item) => item.start === 75 && item.track === 'v1');
  assert.throws(() => relinkAudio(split, right.id, assets), /原声|同步|对齐/);
});

test('按文稿联动裁掉一段后，前后原声仍各自引用对应画面，倒放的源入点保持正确', () => {
  const input = { ...timeline, clips: [{ ...clip, effects: { reverse: true } }] };
  const detached = detachAudio(input, 'take', assets);
  detached.clips.reverse();
  const { clips } = cutTimelineRanges(detached, { version: 1, points: [] }, [{ start: 60, end: 75 }]);
  const videos = clips.filter((item) => item.track === 'v1');
  assert.equal(videos.length, 2);
  assert.deepEqual(
    videos.map((item) => [item.start, item.in, item.duration]),
    [
      [30, 120, 30],
      [60, 60, 45],
    ]
  );
  for (const item of videos) {
    const audio = clips.find((sound) => sound.detachedFrom === item.id);
    assert.deepEqual([audio.start, audio.in, audio.duration], [item.start, item.in, item.duration]);
    assert.equal(relinkAudio({ ...detached, clips }, item.id, assets).clips.length, 3);
  }
});

test('分离后的局部变速按实际渲染时钟投影字幕、词与静音区间', () => {
  for (const ramp of ['slowMiddle', 'fastMiddle']) {
    const video = { ...clip, effects: { ramp } };
    const input = { ...timeline, clips: [video] };
    const map = createTimeMap(undefined, 8);
    const clock = clipClock(video, video.effects, map, 30);
    const detached = detachAudio(input, 'take', assets);
    const projected = projectSpeech(
      detached,
      assets,
      new Map([
        [
          'movie',
          {
            ...sources.get('movie'),
            silence: [{ start: 3, end: 3.25 }],
          },
        ],
      ])
    );
    assert.equal(transcriptSource(detached, assets), transcriptSource(input, assets));
    assert.notEqual(transcriptSource(detached, assets), transcriptSource(timeline, assets));
    assert.ok(Math.abs(projected.captions[0].start - (1 + clock.clock(0.5))) < 0.000001);
    assert.equal(projected.words[0].start, projected.captions[0].start);
    assert.ok(Math.abs(projected.silence[0].end - (1 + clock.clock(1.25))) < 0.000001);
  }
});

test('自由曲线随原声分离，重链前逐点核对，拒绝把不同曲线的声音合回画面', () => {
  const speedRamp = [
    { at: 0, speed: 0.5 },
    { at: 0.3, speed: 2 },
    { at: 1, speed: 1 },
  ];
  const original = { ...timeline, clips: [{ ...clip, effects: { speedRamp } }] };
  const separate = detachAudio(original, 'take', assets);
  assert.deepEqual(separate.clips[1].effects.speedRamp, speedRamp);
  assert.equal(transcriptSource(separate, assets), transcriptSource(original, assets));
  const restored = relinkAudio(separate, 'take', assets);
  assert.deepEqual(restored.clips[0].effects.speedRamp, speedRamp);
  const changed = structuredClone(separate);
  changed.clips[1].effects.speedRamp = changed.clips[1].effects.speedRamp.map((p, index) =>
    index === 1 ? { ...p, speed: 3 } : p
  );
  assert.throws(() => relinkAudio(changed, 'take', assets), /变速/);
  assert.throws(() => splitClip(original, 'take', 70), /自由变速/);
});
