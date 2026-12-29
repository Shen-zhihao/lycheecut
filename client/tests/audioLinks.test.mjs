// 核对分离、重链及多机位剪辑的原视频引用、帧时码和独立音轨。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === './uploadState') return next('./uploadState.ts', context);
    if (name === '@/native') return next(new URL('../src/native.ts', import.meta.url).href, context);
    if (name.startsWith('@/packages/'))
      return next(new URL('../../' + name.slice(2), import.meta.url).href, context);
    if (!name.startsWith('@/')) return next(name, context);
    const suffix = name.endsWith('.ts') ? '' : '/index.ts';
    return next(new URL('../src/' + name.slice(2) + suffix, import.meta.url).href, context);
  },
});
after(() => hooks.deregister());
const { emptyTimeline, splitClip } = await import('@/domain/timeline');
const { cutTimelineRanges, mainAudioClips, transcriptSource, subtitleReview } =
  await import('@/domain/multitrack');
const { planSemanticEdits, semanticWords } = await import('@/domain/semanticEdit');
const { projectSpeech, speechSources } = await import('@/domain/timelineSpeech');
const { readTimeline } = await import('@/domain/timelineBook');
const { createTimeMap } = await import('@/packages/renderer/runtime/automation.js');
const { clipClock } = await import('@/packages/renderer/clipClock.cjs');
const { validateTimeline } = await import('@/packages/renderer/timeline.cjs');
const { detachAudio, relinkAudio } = await import('@/pages/smartEdit/lib/audioLinks');
const { timelineRows } = await import('@/pages/smartEdit/lib/timelineRows');
const { syncWindow, planMulticam, matchCameras } = await import('@/pages/smartEdit/lib/multicam');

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

function camera(slot, offsetFrames, duration = 8, has_audio = true) {
  return {
    slot,
    asset: { ...assets.camera, path: '/' + slot, asset_id: 'media_' + slot, duration, has_audio },
    offsetFrames,
  };
}

const settings = { fps: 25, width: 1920, height: 1080 };
const cameras = [camera('left', -35), camera('main', -10, 7), camera('right', 15, 6, false)];

test('多机位按最晚起点和最早出点取交集，重复机位合并，画面可再切且固定原声独立', () => {
  const cuts = [
    { frame: 0, slot: 'right' },
    { frame: 12, slot: 'right' },
    { frame: 30, slot: 'left' },
    { frame: 149, slot: 'right' },
  ];
  const before = structuredClone({ cameras, cuts });
  const { angles, duration } = syncWindow(cameras, 'main', 25);
  assert.equal(duration, 150);
  assert.deepEqual(
    angles.map(({ slot, inFrame }) => [slot, inFrame]),
    [
      ['left', 50],
      ['main', 25],
      ['right', 0],
    ]
  );
  angles.forEach(({ asset }, index) => assert.equal(asset, cameras[index].asset));
  const plan = planMulticam(cameras, 'main', cuts, settings);
  assert.deepEqual({ cameras, cuts }, before);
  assert.deepEqual([plan.fps, plan.width, plan.height], [25, 1920, 1080]);
  const bound = Object.fromEntries(cameras.map(({ slot, asset }) => [slot, asset]));
  assert.deepEqual(readTimeline(JSON.parse(JSON.stringify(plan))), plan);
  assert.equal(validateTimeline(plan, bound), 150);
  const video = plan.clips.filter((item) => item.track === 'v1');
  assert.deepEqual(
    video.map((item) => [item.asset, item.start, item.in, item.duration, item.audioMuted]),
    [
      ['right', 0, 0, 30, true],
      ['left', 30, 80, 119, true],
      ['right', 149, 149, 1, true],
    ]
  );
  const [audio] = plan.clips.filter((item) => item.track === 'a1');
  assert.equal(plan.clips.length, 4);
  assert.deepEqual([audio.asset, audio.start, audio.in, audio.duration], ['main', 0, 25, 150]);
  assert.ok(audio.detachedFrom && !audio.splitLinked && !audio.audioMuted);
  assert.ok(!plan.clips.some((item) => item.id === audio.detachedFrom));
  const edited = splitClip(plan, video[1].id, 60);
  assert.equal(validateTimeline(edited, bound), 150);
  assert.deepEqual(
    edited.clips.filter((item) => item.track === 'a1'),
    [audio]
  );
});

test('多机位主声独立于画面切点，重开、拆分和语义删词后仍能按真实源帧转写', () => {
  const plan = planMulticam(
    cameras,
    'main',
    [
      { frame: 0, slot: 'left' },
      { frame: 30, slot: 'right' },
    ],
    settings
  );
  const reopened = readTimeline(JSON.parse(JSON.stringify(plan)));
  const bound = Object.fromEntries(cameras.map(({ slot, asset }) => [slot, asset]));
  const audio = reopened.clips.find((item) => item.track === 'a1');
  assert.deepEqual(mainAudioClips(reopened), [audio]);
  assert.deepEqual([...speechSources(reopened, bound).keys()], ['media_main']);
  const source = transcriptSource(reopened, bound);
  assert.deepEqual(JSON.parse(source), { fps: 25, ranges: [['media_main', 0, 25, 150]] });
  assert.equal(transcriptSource(splitClip(reopened, audio.id, 50), bound), source);
  const switched = planMulticam(cameras, 'main', [{ frame: 0, slot: 'main' }], settings);
  assert.equal(transcriptSource(switched, bound), source);
  const evidence = new Map([
    [
      'media_main',
      {
        captions: [{ start: 1.2, end: 3, text: '先说嗯再说' }],
        words: [
          { start: 1.2, end: 1.8, text: '先说', level: 'token' },
          { start: 2, end: 2.4, text: '嗯', level: 'token' },
          { start: 2.6, end: 3, text: '再说', level: 'token' },
        ],
        silence: [],
      },
    ],
  ]);
  const speech = projectSpeech(reopened, bound, evidence);
  assert.deepEqual(speech.unverified, []);
  const words = semanticWords(speech, speech.captions, 25);
  assert.deepEqual(
    words.map((word) => [word.text, word.startFrame, word.endFrame]),
    [
      ['先说', 5, 20],
      ['嗯', 25, 35],
      ['再说', 40, 50],
    ]
  );
  const edit = planSemanticEdits(
    reopened,
    { captions: speech.captions, automation: { version: 1, points: [] } },
    words,
    [{ reason: 'filler', wordIds: ['w2'] }]
  );
  assert.equal(validateTimeline(edit.timeline, bound), 140);
  assert.deepEqual(
    mainAudioClips(edit.timeline).map((item) => [item.start, item.in, item.duration]),
    [
      [0, 25, 25],
      [25, 60, 115],
    ]
  );
  assert.deepEqual(
    projectSpeech(edit.timeline, bound, evidence).words.map((word) => word.text),
    ['先说', '再说']
  );
  assert.ok(subtitleReview({ ...edit.timeline, transcriptSource: source }, bound, speech.captions));
});

test('普通孤立原声不参与主轨转写，多机位标记只在独立音轨生效，真实关联优先', () => {
  const plan = planMulticam(cameras, 'main', [{ frame: 0, slot: 'left' }], settings);
  const [picture, audio] = plan.clips;
  const heard = (sound, video = picture, tracks = plan.tracks) =>
    mainAudioClips({ ...plan, tracks, clips: [video, sound] });
  assert.deepEqual(heard(audio), [audio]);
  const old = { ...audio, detachedFrom: crypto.randomUUID() };
  assert.equal(transcriptSource({ ...timeline, clips: [clip, old] }, assets), '[["movie",30,60,90]]');
  for (const patch of [
    { detachedFrom: old.detachedFrom },
    { detachedFrom: 'old_picture' },
    { detachedFrom: audio.detachedFrom + 'x' },
    { splitLinked: true },
    { audioMuted: true },
    { disabled: true },
    { stem: 'background' },
  ])
    assert.deepEqual(heard({ ...audio, ...patch }), []);
  assert.deepEqual(
    heard(
      audio,
      picture,
      plan.tracks.map((track) => ({ ...track, muted: track.id === 'a1' }))
    ),
    []
  );
  assert.deepEqual(
    heard(
      audio,
      picture,
      plan.tracks.map((track) => ({ ...track, solo: track.id === 'v1' }))
    ),
    []
  );
  const real = { ...picture, id: audio.detachedFrom, audioDetached: true };
  assert.deepEqual(heard(audio, real), []);
  const linked = { ...real, asset: audio.asset };
  assert.deepEqual(heard(audio, { ...linked, audioDetached: false }), []);
  assert.deepEqual(heard(audio, linked), [{ ...audio, id: linked.id }]);
  const upper = { ...plan.tracks.find((track) => track.kind === 'video'), id: 'v2' };
  assert.deepEqual(heard({ ...audio, track: 'v2' }, picture, [...plan.tracks, upper]), []);
  assert.deepEqual(heard(audio, { ...linked, track: 'v2' }, [...plan.tracks, upper]), []);
});

test('无声主机位不借用其他机位原声，全静音仍能重开，各帧率精确接受一秒', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const input = [camera('a', -2 * fps, 3, false), camera('b', -fps, 2, fps === 25)];
    const plan = planMulticam(input, 'a', [{ frame: 0, slot: 'b' }], { ...settings, fps });
    assert.equal(validateTimeline(readTimeline(plan), { b: input[1].asset }), 2 * fps);
    assert.equal(plan.clips.length, 1);
    assert.equal(plan.clips[0].audioMuted, true);
    assert.deepEqual(mainAudioClips(plan), []);
    input[1].offsetFrames = 0;
    assert.equal(syncWindow(input, 'a', fps).duration, fps);
    input[1].offsetFrames = 1;
    assert.throws(() => syncWindow(input, 'a', fps), /共同|重叠/);
  }
});

test('多机位拒绝无效绑定和切点，按合并后的画面与固定原声合计检查片段上限', () => {
  const first = { frame: 0, slot: 'left' };
  const second = { frame: 1, slot: 'right' };
  for (const cuts of [
    [],
    [second],
    [first, first],
    [first, second, first],
    [first, { ...first, frame: 0.5 }],
    [first, { ...first, frame: 150 }],
    [{ ...first, slot: 'other' }],
  ])
    assert.throws(() => planMulticam(cameras, 'main', cuts, settings), /切|机位/);
  for (const patch of [{ fps: 29.97 }, { width: 1921 }, { height: 4098 }])
    assert.throws(() => planMulticam(cameras, 'main', [first], { ...settings, ...patch }));
  assert.throws(() => syncWindow(cameras, 'unknown', 25));
  const [left, main] = cameras;
  for (const slot of ['', 'bad/slot', 'a'.repeat(33)])
    assert.throws(() => syncWindow([main, { ...left, slot }], 'main', 25), /机位|素材/);
  for (const input of [
    [main],
    [...cameras, camera('d', 0), camera('e', 0)],
    [main, main],
    [main, { ...main, slot: 'other' }],
    [main, camera('b', 0.5)],
  ])
    assert.throws(() => syncWindow(input, 'main', 25));
  for (const patch of [
    { missing: true },
    { path: '' },
    { asset_id: '' },
    { kind: 'audio' },
    { duration: NaN },
    { duration: 3600.001 },
  ])
    assert.throws(() => syncWindow([main, { ...left, asset: { ...left.asset, ...patch } }], 'main', 25));
  const long = [camera('left', 0, 3600), camera('right', 0, 3600)];
  const many = Array.from({ length: 1000 }, (_, frame) => ({ frame, slot: frame % 2 ? 'right' : 'left' }));
  assert.throws(() => planMulticam(long, 'left', many, settings), /1000/);
  many[1].slot = 'left';
  assert.equal(planMulticam(long, 'left', many, settings).clips.length, 999);
});

function cameraProject(context, invoke) {
  const previous = globalThis.window;
  context.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  globalThis.window = { __TAURI__: { core: { invoke } } };
  const input = [camera('left', 800, 6), camera('main', -10), camera('right', -20, 7)];
  const app = {
    timeline: { ...emptyTimeline(25), clips: [clip] },
    timelineActive: false,
    editing: { automation: { version: 1, points: [{ at: 0, speed: 2, gain: 0 }] } },
    editorProject: { workspaceId: 'session', generation: 2 },
    assets: { ...assets, ...Object.fromEntries(input.map(({ slot, asset }) => [slot, asset])) },
  };
  return { app, input };
}

test('自动同步逐台只送主机位和目标的原速视频，以主机位手动偏移为锚，不写回工程', async (context) => {
  const calls = [];
  const { app, input } = cameraProject(context, async (command, { request }) => {
    calls.push([command, request]);
    await Promise.resolve();
    return { offsetFrames: calls.length === 1 ? -12 : 18, matchedFrames: 100, confidence: 0.95 };
  });
  const before = structuredClone({ app, input });
  const events = [];
  const result = await matchCameras(app, input, 'main', context.signal, (slot, done) =>
    events.push([slot, done, calls.length])
  );
  assert.deepEqual(events, [
    ['left', 1, 1],
    ['right', 2, 2],
  ]);
  assert.deepEqual(
    result.map((item) => item.offsetFrames),
    [-22, -10, 8]
  );
  assert.deepEqual({ app, input }, before);
  assert.equal(calls.length, 2);
  for (const [index, [command, request]] of calls.entries()) {
    const target = index ? 'right' : 'left';
    assert.deepEqual(
      [command, request.mode, request.workspaceId, request.timeline.fps],
      ['audio_workbench', 'sync', 'session', 25]
    );
    assert.deepEqual(request.assets, { main: 'media_main', [target]: 'media_' + target });
    assert.ok(!request.automation.points.some((point) => point.speed !== 1 || point.gain !== 1));
    assert.equal(request.timeline.clips.length, 2);
    assert.deepEqual(
      request.clipIds,
      request.timeline.clips.map((part) => part.id)
    );
    assert.deepEqual(
      request.timeline.clips.map((part) => [part.asset, part.start, part.in, part.duration]),
      [
        ['main', 0, 0, 200],
        [target, 0, 0, index ? 175 : 150],
      ]
    );
    assert.equal(validateTimeline(request.timeline, app.assets), 200);
  }
});

test('不可靠、各自有交集却没有共同一秒或中途取消时不返回部分偏移', async (context) => {
  const valid = { offsetFrames: 0, confidence: 0.8, matchedFrames: 80 };
  const answers = [];
  const { app, input } = cameraProject(context, async () => {
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const before = structuredClone(input);
  for (const bad of [
    { ...valid, confidence: 0.49 },
    { ...valid, matchedFrames: 12 },
    { ...valid, matchedFrames: 176 },
    new Error('ambiguous'),
  ]) {
    answers.push(valid, bad);
    await assert.rejects(
      matchCameras(app, input, 'main', context.signal, () => {}),
      /手动|人工/
    );
    assert.equal(answers.length, 0);
    assert.deepEqual(input, before);
  }
  answers.push({ ...valid, offsetFrames: -60 }, { ...valid, offsetFrames: 100 });
  await assert.rejects(
    matchCameras(app, input, 'main', context.signal, () => {}),
    /共同|重叠/
  );
  const abort = new AbortController();
  answers.push(valid, valid);
  await assert.rejects(
    matchCameras(app, input, 'main', abort.signal, () => abort.abort()),
    { name: 'AbortError' }
  );
  assert.equal(answers.length, 1);
  assert.deepEqual(input, before);
  app.assets.left = { ...app.assets.left, asset_id: 'replaced' };
  await assert.rejects(
    matchCameras(app, input, 'main', context.signal, () => {}),
    /素材|机位/
  );
  app.assets.left = input[0].asset;
  input[2].asset.has_audio = false;
  await assert.rejects(
    matchCameras(app, input, 'main', context.signal, () => {}),
    /手动|人工/
  );
  assert.equal(answers.length, 1);
});

test('同步期间切换工程、帧率或重新绑定机位后，不再读取下一个素材或返回旧结果', async (context) => {
  const calls = [];
  const { app, input } = cameraProject(context, async (command, { request }) => {
    calls.push(request.assets);
    return { offsetFrames: 0, matchedFrames: 75, confidence: 0.98 };
  });
  for (const change of [
    (current) => {
      current.editorProject.generation++;
    },
    (current) => {
      current.timeline.fps = 30;
    },
    (current) => {
      current.assets.right = { ...current.assets.right, asset_id: 'another' };
    },
  ]) {
    calls.length = 0;
    const current = structuredClone(app);
    await assert.rejects(
      matchCameras(current, input, 'main', context.signal, () => change(current)),
      /变化|重新/
    );
    assert.deepEqual(calls, [{ main: 'media_main', left: 'media_left' }]);
  }
});

test('波形分析中取消只停止当前任务，忽略晚到的成功回执', async (context) => {
  const controller = new AbortController();
  const calls = [];
  const { app, input } = cameraProject(context, async (command, args) => {
    calls.push([command, args.request?.id ?? args.id]);
    if (command === 'audio_workbench') controller.abort();
    return { offsetFrames: 0, matchedFrames: 100, confidence: 0.99 };
  });
  await assert.rejects(matchCameras(app, input, 'main', controller.signal, assert.fail), {
    name: 'AbortError',
  });
  assert.ok(calls[0][1]);
  assert.deepEqual(calls, [
    ['audio_workbench', calls[0][1]],
    ['cancel_audio_workbench', calls[0][1]],
  ]);
});
