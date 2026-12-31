// 在内存时间线里验证波纹修剪、音画联动和精剪，所有操作都应只返回候选。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const root = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL(name.slice(2) + (name.endsWith('.ts') ? '' : '/index.ts'), root).href,
    };
  },
});
after(() => hooks.deregister());
const { emptyTimeline } = await import('@/domain/timeline');
const { transcriptSource } = await import('@/domain/multitrack');
const { planRipple } = await import('@/pages/smartEdit/lib/timelineInteraction');
const { detachAudio, expandAudio, alignAudio, relinkAudio } =
  await import('@/pages/smartEdit/lib/audioLinks');
const { trimPair } = await import('./index.ts');
const { moveSelection } = await import('@/pages/smartEdit/lib/clipCollections');

function clip(id, start, changes = {}) {
  return {
    id,
    start,
    track: 'v1',
    asset: 'video',
    in: 90,
    duration: 60,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
    ...changes,
  };
}

function project(...items) {
  const timeline = emptyTimeline();
  timeline.tracks.push({ ...timeline.tracks[1], id: 'v2', name: '副轨' });
  timeline.clips = items.length ? items : [clip('left', 0), clip('middle', 60), clip('right', 120)];
  const assets = {
    video: { name: '合成', kind: 'video', path: '/video', asset_id: 'v', duration: 10, has_audio: true },
    music: { name: '配乐', kind: 'audio', path: '/music', asset_id: 'a', duration: 10 },
  };
  const editing = { captions: [], automation: { version: 1, points: [{ at: 0, speed: 1, gain: 1 }] } };
  return { timeline, assets, editing };
}

const ripple = (app, mode, frame, id = 'middle') =>
  planRipple(app.timeline, app.editing, app.assets, id, mode, frame);

function caption(id, start) {
  const end = start + 1;
  return {
    id,
    start,
    end,
    text: '保留',
    word_timing: {
      start,
      end,
      words: [
        { text: '保', level: 'token', start, end: start + 0.25 },
        { text: '留', level: 'token', start: start + 0.5, end },
      ],
    },
  };
}

test('Q/W 沿用原片段标识，收拢同一段源帧内的逐词字幕、全局曲线、标记和出入点', () => {
  for (const mode of ['trimHead', 'trimTail']) {
    const app = project();
    const { timeline, editing } = app;
    const head = mode === 'trimHead';
    const removed = head ? 2 : 3;
    timeline.markers = [{ id: 'mark', frame: 150, label: '留', color: '#ffffff' }];
    timeline.inFrame = 60;
    timeline.outFrame = 144;
    timeline.transcriptSource = transcriptSource(timeline, app.assets);
    editing.captions = [caption('a', 0), caption('remove', removed), caption('b', 4)];
    editing.automation.points.push({ at: 5, speed: 1.5, gain: 0.5 });
    const original = structuredClone(app);
    const plan = ripple(app, mode, 90);
    assert.deepEqual([plan.start, plan.end], [removed * 30, removed * 30 + 30]);
    assert.deepEqual(
      plan.timeline.clips.map((item) => [item.id, item.start, item.in, item.duration]),
      [
        ['left', 0, 90, 60],
        ['middle', 60, head ? 120 : 90, 30],
        ['right', 90, 90, 60],
      ]
    );
    assert.deepEqual(plan.editing.captions, [caption('a', 0), caption('b', 3)]);
    assert.deepEqual([plan.shifted, plan.removed], [1, 1]);
    assert.equal(plan.editing.automation.points.at(-1).at, 4);
    assert.equal(plan.timeline.markers[0].frame, 120);
    assert.deepEqual([plan.timeline.inFrame, plan.timeline.outFrame], [60, 114]);
    assert.equal(plan.timeline.transcriptSource, transcriptSource(plan.timeline, app.assets));
    assert.deepEqual(app, original);
  }
});

test('Q/W 保留跨越删除区的配乐和锁定轨，辅助轨修剪不动主轨、字幕和标记', () => {
  const app = project();
  const music = clip('music', 10, { track: 'a1', asset: 'music', duration: 150 });
  const overlay = clip('overlay', 125, { track: 'v2' });
  app.timeline.clips.push(music, overlay);
  app.timeline.tracks[2].locked = true;
  assert.throws(() => ripple(app, 'trimHead', 130, 'overlay'), /解锁/);
  const head = ripple(app, 'trimHead', 80);
  assert.deepEqual(head.movedTracks, ['视频 1']);
  assert.deepEqual(head.stationaryTracks, ['音频 1', '副轨']);
  assert.equal(head.timeline.clips[3], music);
  assert.equal(head.timeline.clips[4], overlay);
  app.editing.captions = [caption('main', 1)];
  const aux = ripple(app, 'trimTail', 90, 'music');
  assert.equal(aux.primary, false);
  assert.equal(aux.editing, app.editing);
  assert.equal(aux.timeline.clips[1], app.timeline.clips[1]);
  assert.equal(aux.timeline.clips[3].duration, 80);
  assert.equal(aux.timeline.clips[3].id, 'music');
});

test('Q/W 拒绝越界播放头、跨剪点字幕、淡变及穿过相邻转场的删除区', () => {
  const app = project();
  for (const frame of [undefined, NaN, 60, 60.5, 120, 121])
    assert.throws(() => ripple(app, 'trimHead', frame));
  app.editing.captions = [caption('cross', 2.5)];
  assert.throws(() => ripple(app, 'trimHead', 90), /字幕/);
  app.editing.captions = [];
  app.timeline.clips[1].effects = { audioOut: 35 };
  assert.throws(() => ripple(app, 'trimHead', 90), /淡变/);
  delete app.timeline.clips[1].effects;
  Object.assign(app.timeline.clips[1], { start: 50, duration: 70, fade_in: 10 });
  assert.throws(() => ripple(app, 'trimHead', 90), /转场|叠化/);
  Object.assign(app.timeline.clips[2], { start: 115, fade_in: 5 });
  assert.throws(() => ripple(app, 'trimTail', 90), /转场|叠化/);
});

test('满 1000 段也能执行不增加片段的修剪，保留原选择和片尾素材对齐', () => {
  const app = project();
  for (let i = 0; i < 997; i++) app.timeline.clips.push(clip('extra' + i, i * 60, { track: 'v2' }));
  const result = ripple(app, 'trimHead', 80).timeline;
  assert.equal(result.clips.length, 1000);
  assert.deepEqual(result.clips[1], clip('middle', 60, { in: 110, duration: 40 }));
});

test('编组、复合及已展开音画不能被 Q/W 单独修剪，后方关联成员只能等量移动', () => {
  for (const key of ['groupId', 'compoundId']) {
    const app = project();
    app.timeline.clips[1][key] = 'group';
    assert.throws(() => ripple(app, 'trimHead', 90), /组|复合/);
    delete app.timeline.clips[1][key];
    app.timeline.clips[0][key] = app.timeline.clips[2][key] = 'group';
    assert.throws(() => ripple(app, 'trimTail', 90), /组|复合/);
  }
  const app = project();
  const sound = clip('sound', 60, { track: 'a1', detachedFrom: 'middle', splitLinked: true });
  app.timeline.clips[1].audioDetached = true;
  app.timeline.clips.push(sound);
  for (const id of ['middle', 'sound']) assert.throws(() => ripple(app, 'trimTail', 90, id), /联动|链接/);
  delete app.timeline.clips[1].audioDetached;
  app.timeline.clips[2].audioDetached = true;
  Object.assign(sound, { start: 128, detachedFrom: 'right' });
  assert.deepEqual(
    ripple(app, 'trimHead', 90)
      .timeline.clips.slice(-2)
      .map((item) => item.start),
    [90, 98]
  );
  app.timeline.tracks[0].locked = true;
  assert.throws(() => ripple(app, 'trimHead', 90), /联动|链接/);
});

test('Q/W 对倒放和常速变速按实际耗帧切分，关键帧按轨道帧续接', () => {
  for (const reverse of [false, true]) {
    const app = project(
      clip('middle', 30, {
        sourceDuration: 120,
        keepPitch: false,
        effects: { reverse, keyframes: { x: [{ frame: 3, value: -20 }] }, keyframeOffset: 3 },
      })
    );
    const [head] = ripple(app, 'trimHead', 45).timeline.clips;
    assert.deepEqual(
      [
        head.id,
        head.start,
        head.in,
        head.duration,
        head.sourceDuration,
        head.effects.keyframeOffset,
        head.keepPitch,
      ],
      ['middle', 30, reverse ? 90 : 120, 45, 90, 18, false]
    );
    const [tail] = ripple(app, 'trimTail', 45).timeline.clips;
    assert.deepEqual(
      [tail.id, tail.start, tail.in, tail.duration, tail.sourceDuration, tail.effects.keyframeOffset],
      ['middle', 30, reverse ? 180 : 90, 15, 30, 3]
    );
  }
});

test('分离和展开只向声音传递音量关键帧，独立编辑及重链不覆盖画面通道和缓动', () => {
  const volume = [
    { frame: 6, value: -12, curve: 'bezier', ease: [0.1, 0.3, 0.6, 1] },
    { frame: 30, value: 0 },
  ];
  const x = [{ frame: 20, value: 5 }];
  for (const split of [false, true]) {
    const app = project(
      clip('video', 30, {
        sourceDuration: 120,
        keepPitch: false,
        effects: { keyframeOffset: 4, keyframes: { x, volume }, rotation: 15, bass: 2 },
      })
    );
    const before = structuredClone(app.timeline);
    const detached = (split ? expandAudio : detachAudio)(app.timeline, 'video', app.assets);
    const [video, audio] = detached.clips;
    assert.equal(video.audioDetached, true);
    assert.equal(audio.detachedFrom, 'video');
    assert.equal(audio.splitLinked, split ? true : undefined);
    assert.deepEqual([audio.sourceDuration, audio.keepPitch], [120, false]);
    assert.deepEqual(audio.effects, { bass: 2, keyframeOffset: 4, keyframes: { volume } });
    assert.deepEqual(relinkAudio(detached, audio.id, app.assets), before);
    audio.effects.keyframes.volume[0].ease[1] = 0.7;
    audio.effects.keyframes.volume[0].value = -8;
    const [joined] = relinkAudio(detached, video.id, app.assets).clips;
    assert.equal(joined.effects.keyframes.volume[0].value, -8);
    assert.equal(joined.effects.keyframes.volume[0].ease[1], 0.7);
    assert.deepEqual(joined.effects.keyframes.x, x);
    assert.equal(joined.effects.rotation, 15);
    assert.deepEqual(app.timeline, before);
    delete audio.effects.keyframes.volume;
    assert.deepEqual(relinkAudio(detached, video.id, app.assets).clips[0].effects.keyframes, { x });
  }
});

test('音画剪点不同时拒绝重链，对齐只修正独立原声并保留新音量、首尾与关键帧', () => {
  const app = project(
    clip('video', 30, {
      sourceDuration: 120,
      keepPitch: false,
      effects: {
        keyframeOffset: 4,
        keyframes: { volume: [{ frame: 13, value: -5 }], opacity: [{ frame: 4, value: 50 }] },
      },
    })
  );
  const detached = expandAudio(app.timeline, 'video', app.assets);
  const [video, audio] = detached.clips;
  Object.assign(audio, { start: 35, in: 100, duration: 50, sourceDuration: 100, volume_db: -8, fade_out: 4 });
  audio.effects.keyframeOffset = 9;
  const before = structuredClone(detached);
  assert.throws(() => relinkAudio(detached, audio.id, app.assets), /先对齐/);
  for (const id of [audio.id, video.id]) {
    const aligned = alignAudio(detached, id, app.assets);
    const [picture, sound] = aligned.clips;
    assert.equal(picture, video);
    assert.deepEqual(
      [
        sound.id,
        sound.start,
        sound.in,
        sound.duration,
        sound.sourceDuration,
        sound.keepPitch,
        sound.splitLinked,
      ],
      [audio.id, 30, 90, 60, 120, false, true]
    );
    assert.deepEqual([sound.volume_db, sound.fade_out, sound.effects.keyframeOffset], [-8, 4, 4]);
    const [merged] = relinkAudio(aligned, id, app.assets).clips;
    assert.equal(merged.effects.audioOut, 4);
    assert.equal(merged.volume_db, -8);
    assert.deepEqual(merged.effects.keyframes, app.timeline.clips[0].effects.keyframes);
  }
  assert.deepEqual(detached, before);
});

test('时码已齐但音量与画面坐标不同，合拢后按原来的片内时刻播放两条曲线', () => {
  const app = project(
    clip('video', 0, {
      effects: {
        keyframeOffset: 20,
        keyframes: { opacity: [{ frame: 25, value: 60 }] },
      },
    })
  );
  const detached = detachAudio(app.timeline, 'video', app.assets);
  detached.clips[1].effects = {
    keyframeOffset: 5,
    keyframes: { volume: [{ frame: 14, value: -2, curve: 'hold' }] },
  };
  const [merged] = relinkAudio(detached, 'video', app.assets).clips;
  assert.deepEqual(merged.effects.keyframes.volume, [{ frame: 29, value: -2, curve: 'hold' }]);
  assert.deepEqual(merged.effects.keyframes.opacity, [{ frame: 25, value: 60 }]);
});

test('分离按素材消耗量而非轨道占时校验，重链核对倍率与默认保持音调', () => {
  const app = project(clip('v', 0, { in: 260, sourceDuration: 30 }));
  const detached = detachAudio(app.timeline, 'v', app.assets);
  const audio = detached.clips[1];
  audio.sourceDuration = 31;
  assert.throws(() => relinkAudio(detached, 'v', app.assets), /变速|速率|对齐/);
  audio.sourceDuration = 30;
  audio.keepPitch = false;
  assert.throws(() => relinkAudio(detached, 'v', app.assets), /音调|对齐/);
  audio.keepPitch = true;
  assert.deepEqual(relinkAudio(detached, 'v', app.assets), app.timeline);
  for (const sourceDuration of [0, 5, 20.5, 61, NaN]) {
    app.timeline.clips[0].sourceDuration = sourceDuration;
    assert.throws(() => detachAudio(app.timeline, 'v', app.assets));
  }
});

test('对齐不能穿过锁轨、其他声音、错误引用、过长淡变或多段分离原声', () => {
  const app = project(clip('v', 30));
  const expanded = expandAudio(app.timeline, 'v', app.assets);
  for (const change of [
    (t) => {
      t.tracks[0].locked = true;
    },
    (t) => {
      t.tracks[1].locked = true;
    },
    (t) => {
      t.clips[1].asset = 'other';
    },
    (t) => {
      t.clips[1].fade_out = 70;
    },
    (t) => {
      t.clips.push(clip('music', 30, { track: 'a1', asset: 'music' }));
    },
    (t) => {
      t.clips.push({ ...t.clips[1], id: 'copy' });
    },
  ]) {
    const example = structuredClone(expanded);
    example.clips[1].start = 120;
    change(example);
    const snapshot = structuredClone(example);
    assert.throws(() => alignAudio(example, 'v', app.assets));
    assert.deepEqual(example, snapshot);
  }
});

test('Q/W 只接回核心返回的调整层，主轨收拢一次，辅助轨保留原绝对区间', () => {
  const app = project();
  app.timeline.adjustments = [
    { id: 'cross', name: '调色', start: 30, duration: 90, effects: { look: 'warm' } },
    { id: 'cut', name: '移除', start: 65, duration: 20, effects: {} },
    { id: 'tail', name: '颗粒', start: 125, duration: 20, effects: { grain: 2 }, disabled: true },
  ];
  assert.deepEqual(
    ripple(app, 'trimHead', 90).timeline.adjustments.map((layer) => [layer.id, layer.start, layer.duration]),
    [
      ['cross', 30, 60],
      ['tail', 95, 20],
    ]
  );
  app.timeline.clips.push(clip('overlay', 60, { track: 'v2' }));
  assert.equal(ripple(app, 'trimHead', 90, 'overlay').timeline.adjustments, app.timeline.adjustments);
});

const timing = (timeline) =>
  [...timeline.clips]
    .sort((a, b) => a.start - b.start)
    .map((item) => [item.id, item.start, item.in, item.duration]);

test('滚动片头与滚动上段片尾等价，双向修剪保持外侧边界和其他片段不变', () => {
  const app = project();
  app.timeline.clips.reverse();
  const before = structuredClone(app);
  const head = trimPair(app, 'middle', 'rollIn', 10);
  assert.deepEqual(head, trimPair(app, 'left', 'rollOut', 10));
  assert.deepEqual(timing(head), [
    ['left', 0, 90, 70],
    ['middle', 70, 100, 50],
    ['right', 120, 90, 60],
  ]);
  assert.equal(head.clips[0], app.timeline.clips[0]);
  assert.deepEqual(timing(trimPair(app, 'middle', 'rollOut', -5)), [
    ['left', 0, 90, 60],
    ['middle', 60, 90, 55],
    ['right', 115, 85, 65],
  ]);
  assert.deepEqual(app, before);
});

test('滑移只改素材取用范围，滑动只移动中段并等量调整前后镜头', () => {
  const app = project();
  const before = structuredClone(app);
  const slip = trimPair(app, 'middle', 'slip', -15);
  assert.deepEqual(slip.clips[1], { ...app.timeline.clips[1], in: 75 });
  assert.equal(slip.clips[0], app.timeline.clips[0]);
  assert.equal(slip.clips[2], app.timeline.clips[2]);
  assert.deepEqual(timing(trimPair(app, 'middle', 'slide', 8)), [
    ['left', 0, 90, 68],
    ['middle', 68, 90, 60],
    ['right', 128, 98, 52],
  ]);
  assert.deepEqual(timing(trimPair(app, 'middle', 'slide', -4)), [
    ['left', 0, 90, 56],
    ['middle', 56, 90, 60],
    ['right', 116, 86, 64],
  ]);
  assert.deepEqual(app, before);
});

test('滚动按相邻各自速率更改实际用量，倒放保持正确的素材端点，音量和画面关键帧沿用轨道时钟', () => {
  const app = project();
  const [left, middle] = app.timeline.clips;
  Object.assign(left, { sourceDuration: 120, keepPitch: false, effects: { reverse: true } });
  Object.assign(middle, {
    sourceDuration: 30,
    effects: { keyframeOffset: 2, keyframes: { volume: [{ frame: 14, value: -2 }] } },
  });
  const result = trimPair(app, 'middle', 'rollIn', 6);
  assert.deepEqual(result.clips[0], { ...left, in: 78, duration: 66, sourceDuration: 132 });
  assert.deepEqual(result.clips[1], {
    ...middle,
    in: 93,
    start: 66,
    duration: 54,
    sourceDuration: 27,
    effects: { ...middle.effects, keyframeOffset: 8 },
  });
  assert.equal(trimPair(app, 'middle', 'slip', 6).clips[1].in, 93);
  middle.effects.reverse = true;
  assert.equal(trimPair(app, 'middle', 'rollIn', 6).clips[1].in, 90);
});

test('精剪不越过间隙、转场、首尾、片段与素材边界，不修改锁定、离线和关联片段', () => {
  const app = project();
  for (const delta of [0, 0.3, NaN, Infinity, -60, 60])
    assert.throws(() => trimPair(app, 'middle', 'slide', delta));
  for (const delta of [-91, 151]) assert.throws(() => trimPair(app, 'middle', 'slip', delta));
  assert.throws(() => trimPair(app, 'left', 'rollIn', 1), /相邻|前/);
  assert.throws(() => trimPair(app, 'right', 'slide', 1), /相邻|后/);
  for (const change of [
    (t) => {
      t.timeline.tracks[1].locked = true;
    },
    (t) => {
      t.assets.video.missing = true;
    },
    (t) => {
      t.timeline.clips[0].duration = 50;
    },
    (t) => {
      t.timeline.clips[0].duration = 65;
      t.timeline.clips[1].fade_in = 5;
    },
    (t) => {
      t.timeline.clips[2].effects = { audioOut: 59 };
    },
    (t) => {
      t.timeline.clips[0].in = 240;
    },
    (t) => {
      t.timeline.clips[1].groupId = 'g';
    },
    (t) => {
      t.timeline.clips[0].compoundId = 'c';
    },
    (t) => {
      t.timeline.clips[1].effects = { ramp: 'slowMiddle' };
    },
    (t) => {
      t.timeline = expandAudio(t.timeline, 'middle', t.assets);
    },
  ]) {
    const data = project();
    change(data);
    const original = structuredClone(data);
    assert.throws(() => trimPair(data, 'middle', 'slide', 5));
    assert.deepEqual(data, original);
  }
});

test('滚动只保护切点扫过的字幕，滑移和滑动保护受影响的主轨台词，独立副画面不被误拦', () => {
  const app = project();
  app.editing.captions = [caption('line', 2.5)];
  const before = structuredClone(app);
  assert.equal(trimPair(app, 'middle', 'rollIn', 15).clips[1].start, 75);
  assert.throws(() => trimPair(app, 'middle', 'rollIn', 16), /字幕/);
  assert.throws(() => trimPair(app, 'middle', 'rollOut', -16), /字幕/);
  for (const mode of ['slip', 'slide']) assert.throws(() => trimPair(app, 'middle', mode, 5), /字幕/);
  assert.deepEqual(app, before);
  app.timeline.clips.push(clip('overlay', 60, { track: 'v2' }));
  assert.equal(trimPair(app, 'overlay', 'slip', 5).clips[3].in, 95);
});

test('慢放时按轨道帧还原 J/L 裁头的关键帧偏移，不被素材帧舍入影响', () => {
  const app = project(
    clip('v', 30, {
      sourceDuration: 30,
      effects: {
        keyframes: { volume: [{ frame: 10, value: -5 }] },
      },
    })
  );
  const expanded = expandAudio(app.timeline, 'v', app.assets);
  const audio = expanded.clips[1];
  audio.start++;
  audio.duration--;
  audio.effects.keyframeOffset = 1;
  const aligned = alignAudio(expanded, audio.id, app.assets);
  assert.equal(aligned.clips[1].effects.keyframeOffset ?? 0, 0);
  assert.deepEqual(relinkAudio(aligned, audio.id, app.assets), app.timeline);
});

test('合拢音画保留片头外的缓动起点，换用共同偏移时两边的片内关键帧时刻均不变', () => {
  const app = project(clip('v', 0, { effects: { keyframes: { x: [{ frame: 10, value: 12 }] } } }));
  const detached = detachAudio(app.timeline, 'v', app.assets);
  const volume = [
    { frame: 0, value: -12, curve: 'bezier', ease: [0.1, 0.2, 0.5, 1] },
    { frame: 20, value: 0 },
  ];
  detached.clips[1].effects = { keyframeOffset: 5, keyframes: { volume } };
  const before = structuredClone(detached);
  const effects = relinkAudio(detached, 'v', app.assets).clips[0].effects;
  const offset = effects.keyframeOffset ?? 0;
  assert.deepEqual(
    effects.keyframes.volume.map((point) => point.frame - offset),
    [-5, 15]
  );
  assert.equal(effects.keyframes.x[0].frame - offset, 10);
  assert.deepEqual(effects.keyframes.volume[0].ease, volume[0].ease);
  assert.deepEqual(detached, before);
});

test('Q/W 拒绝重新起算的变速曲线与被裁掉的定格，不生成越界关键帧偏移', () => {
  const app = project();
  for (const effects of [
    { ramp: 'fastMiddle' },
    { freeze: 5 },
    { keyframes: { x: [{ frame: 20, value: 5 }] }, keyframeOffset: 7200 * app.timeline.fps - 10 },
  ]) {
    app.timeline.clips[1].effects = effects;
    assert.throws(() => ripple(app, 'trimHead', 90), /变速|定格|关键帧/);
  }
});

test('展开的声画分别修边后一起移动，普通分离则仅移动声音', () => {
  const app = project(clip('v', 60));
  for (const expanded of [true, false]) {
    const timeline = (expanded ? expandAudio : detachAudio)(app.timeline, 'v', app.assets);
    const [video, audio] = timeline.clips;
    Object.assign(audio, { start: 50, in: 80, duration: 75 });
    for (const id of [audio.id, video.id]) {
      const moved = moveSelection({ timeline, assets: app.assets }, [id], id, 7);
      assert.deepEqual(
        moved.clips.map((item) => item.start),
        [expanded || id === video.id ? 67 : 60, expanded || id === audio.id ? 57 : 50]
      );
      assert.deepEqual(
        moved.clips.map((item) => [item.in, item.duration]),
        [
          [90, 60],
          [80, 75],
        ]
      );
    }
  }
});

test('音画仅素材耗帧或保持音调不同时，对齐可恢复默认速率，重链保持素材入点', () => {
  const app = project(clip('v', 10));
  const timeline = expandAudio(app.timeline, 'v', app.assets);
  Object.assign(timeline.clips[1], { sourceDuration: 90, keepPitch: false });
  assert.throws(() => relinkAudio(timeline, 'v', app.assets), /对齐/);
  const result = alignAudio(timeline, 'v', app.assets);
  assert.equal(result.clips[1].sourceDuration, undefined);
  assert.equal(result.clips[1].keepPitch, undefined);
  assert.deepEqual(relinkAudio(result, 'v', app.assets), app.timeline);
});

test('片尾有更长的保留轨时，Q/W 不得悄悄截短其覆盖的调整层', () => {
  const app = project();
  app.timeline.tracks[2].locked = true;
  app.timeline.clips.push(clip('locked', 180, { track: 'v2' }));
  app.timeline.adjustments = [{ id: 'tail', name: '保留', start: 190, duration: 30, effects: { grain: 3 } }];
  const before = structuredClone(app);
  assert.throws(() => ripple(app, 'trimHead', 90), /调整层/);
  assert.deepEqual(app, before);
});

function animatedBlur() {
  const points = (x) => [
    { x, y: 10 },
    { x: x + 10, y: 10 },
    { x: x + 10, y: 30 },
    { x, y: 30 },
  ];
  return {
    mode: 'blur',
    feather: 0,
    inverted: false,
    blur: 15,
    points: points(10),
    keyframes: [
      { frame: 0, points: points(10) },
      { frame: 59, points: points(69) },
    ],
  };
}

test('精确修剪动态模糊框时保留原画面上的位置，不能把旧关键帧留在片尾之外', async () => {
  const { sampleMask } = await import('@/domain/timeline');
  const { validateTimeline } = await import('../../../../../../packages/renderer/timeline.cjs');
  const app = project();
  app.timeline.clips[1].effects = { regionMask: animatedBlur() };
  const snapshot = structuredClone(app);
  for (const [mode, delta, first, last] of [
    ['rollIn', 10, 20, 69],
    ['rollOut', -10, 10, 59],
  ]) {
    const next = trimPair(app, 'middle', mode, delta);
    const mask = next.clips[1].effects.regionMask;
    assert.equal(sampleMask(mask, 0)[0].x, first);
    assert.equal(sampleMask(mask, 49)[0].x, last);
    assert.ok(mask.keyframes.every((p) => p.frame < 50));
    assert.equal(validateTimeline(next, app.assets), 180);
  }
  assert.deepEqual(app, snapshot);
});

test('滑移或扩展到动态模糊框未跟踪的画面不会悄悄沿用错位轨迹，整段滑动仍可用', () => {
  const app = project();
  app.timeline.clips[1].effects = { regionMask: animatedBlur() };
  for (const [mode, delta] of [
    ['slip', 1],
    ['rollIn', -1],
    ['rollOut', 1],
  ])
    assert.throws(() => trimPair(app, 'middle', mode, delta), /蒙版|跟踪/);
  const slide = trimPair(app, 'middle', 'slide', 5);
  assert.deepEqual(slide.clips[1].effects.regionMask, app.timeline.clips[1].effects.regionMask);
});

test('只存在外语字幕时精确修剪也不能改变台词对应的源画面，未触及的切点仍可调整', () => {
  const app = project();
  app.editing.caption_tracks = [
    {
      id: 'en',
      language: 'en',
      label: 'EN',
      enabled: true,
      captions: [{ id: 'other', start: 2.5, end: 3, text: 'Hello' }],
    },
  ];
  assert.equal(trimPair(app, 'middle', 'rollIn', 15).clips[1].start, 75);
  assert.throws(() => trimPair(app, 'middle', 'rollIn', 16), /字幕/);
  assert.throws(() => trimPair(app, 'middle', 'slip', 1), /字幕/);
});
