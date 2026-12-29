// 使用合成灰阶画面和单频信号核对素材帧、轨道帧、输出时钟与音调。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const renderer = new URL(import.meta.url.split('/client/tests/')[0] + '/packages/renderer/');
const require = createRequire(new URL('package.json', renderer));
const { clipClock, retimeAudio } = require('./clipClock.cjs');
const { reverseMedia } = require('./reverseMedia.cjs');
const { createTimeMap } = require('./runtime/automation.js');
const { timelineProjection, validateTimeline, timelineXML } = require('./timeline.cjs');

const clip = {
  id: 'take',
  asset: 'source',
  track: 'main',
  in: 15,
  start: 0,
  duration: 60,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
const video = { kind: 'video', duration: 5, has_audio: true };
function project(changes, kind = 'video') {
  return {
    version: 1,
    width: 64,
    height: 48,
    fps: 30,
    tracks: [{ id: 'main', name: '原片', kind, muted: false, hidden: false }],
    clips: [{ ...clip, ...changes }],
  };
}

test('素材检查按消耗的源帧，输出和轨道上限按占时，独立音频同样支持两端倍率', () => {
  for (const kind of ['video', 'audio']) {
    const assets = { source: { ...video, kind } };
    for (const [sourceDuration, duration] of [
      [135, 1350],
      [100, 1],
      [135, 90],
      [1, 10],
    ]) {
      const timeline = project({ sourceDuration, duration }, kind);
      assert.equal(validateTimeline(timeline, assets), duration);
      assert.equal(timelineProjection(timeline, assets).total, duration);
      assert.throws(() => timelineXML(timeline, assets), /逐片段/);
    }
    for (const changes of [
      { sourceDuration: 136 },
      { sourceDuration: 101, duration: 1 },
      { sourceDuration: 1, duration: 11 },
      { sourceDuration: 0 },
      { sourceDuration: 12.5 },
      { sourceDuration: null },
      { sourceDuration: '60' },
      { keepPitch: 0 },
      { keepPitch: null },
    ])
      assert.throws(() => validateTimeline(project(changes, kind), assets), /素材|变速|时长|音调|时间/);
    for (const fps of [24, 25, 30, 50, 60]) {
      const limit = 7200 * fps;
      const timeline = { ...project({ sourceDuration: 12, duration: 120, start: limit - 120 }, kind), fps };
      assert.equal(validateTimeline(timeline, assets), limit);
      timeline.clips[0].start++;
      assert.throws(() => validateTimeline(timeline, assets), /时间/);
    }
    assert.equal(validateTimeline(project({ keepPitch: true }, kind), assets), 60);
  }
  assert.throws(
    () => validateTimeline(project({ sourceDuration: 120 }), { source: { kind: 'image' } }),
    /图片/
  );
});

test('素材时钟覆盖完整入出点，淡变时钟始终使用轨道秒，曲线和全局变速叠加后对齐', () => {
  const map = createTimeMap(
    {
      version: 1,
      points: [
        { at: 0, speed: 0.75, gain: 1 },
        { at: 1.2, speed: 1.6, gain: 0.4 },
        { at: 3, speed: 1, gain: 0.7 },
      ],
    },
    4
  );
  for (const fps of [15, 30]) {
    for (const ramp of ['normal', 'slowMiddle', 'fastMiddle']) {
      const normal = clipClock({ ...clip, start: 30 }, { ramp }, map, fps);
      for (const sourceDuration of [6, 120, 6000]) {
        const clock = clipClock({ ...clip, start: 30, sourceDuration }, { ramp }, map, fps);
        assert.equal(clock.first, Math.round(map.toOutput(1) * fps));
        assert.equal(clock.first + clock.frames, Math.round(map.toOutput(3) * fps));
        assert.equal(clock.points.at(-1).at, sourceDuration / 30);
        assert.equal(clock.points.at(-1).out, clock.duration);
        for (const time of [0, 0.3, 1, 1.7, 2]) assert.equal(clock.clock(time), normal.clock(time));
        for (let i = 1; i < clock.points.length; i++) {
          const point = clock.points[i];
          assert.ok(point.at > clock.points[i - 1].at);
          assert.ok(point.out > clock.points[i - 1].out);
          assert.ok(Math.abs(point.out - clock.clock((point.at * 60) / sourceDuration)) < 1e-8);
        }
      }
    }
  }
});

const ffmpeg = (args) =>
  execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', ...args], {
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
  });

const speedRamp = [
  { at: 0, speed: 0.5 },
  { at: 0.25, speed: 0.5 },
  { at: 0.75, speed: 2 },
  { at: 1, speed: 2 },
];

// 用全局曲线单独积分作参照。拉长采样区间，避免把全局表的亚帧插值误差当作局部误差。
const reference = createTimeMap(
  { version: 1, points: speedRamp.map(({ at, speed }) => ({ at: at * 120, speed, gain: 1 })) },
  120,
  60
);
const expectedTime = (at) => reference.toOutput(at * 120) / reference.duration;

test('自由曲线按素材相对速度积分，前后等长素材占时之比为 4，片长和端点不变', () => {
  const clock = clipClock(clip, { speedRamp }, createTimeMap(undefined, 2), 30);
  assert.ok(Math.abs(clock.clock(0.5) / (2 - clock.clock(1.5)) - 4) < 1e-9);
  assert.equal(clock.frames, 60);
  assert.equal(clock.clock(0), 0);
  assert.equal(clock.clock(2), 2);
  for (const at of [0.125, 0.25, 0.4, 0.5, 0.75, 0.9]) {
    assert.ok(Math.abs(clock.clock(at * 2) - expectedTime(at) * 2) < 1e-9);
  }
});

test('全部节点倍率相同时与匀速等价，不在中间节点重新启动保音调处理', () => {
  const map = createTimeMap(undefined, 2);
  const flat = speedRamp.map(({ at }) => ({ at, speed: 3 }));
  function render(effects) {
    const clock = clipClock({ ...clip, sourceDuration: 90 }, effects, map, 30);
    const graph = [];
    const [input, filters] = retimeAudio(graph, '[0:a]', clock, 0);
    graph.push(input + [...filters, 'apad', 'atrim=end_sample=96000'].join(',') + '[out]');
    return ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=f=330:r=48000:d=3',
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[out]',
      '-f',
      's16le',
      'pipe:1',
    ]);
  }
  assert.ok(render({ speedRamp: flat }).equals(render({ ramp: 'normal' })));
});

test('自由曲线严格检查端点、顺序、数量、相对倍率和稀疏数组，禁用时不改变时钟', () => {
  const { validateSpeedRamp } = require('./runtime/speedRamp.js');
  const start = { at: 0, speed: 0.25 };
  const end = { at: 1, speed: 4 };
  const valid = validateSpeedRamp([start, end]);
  assert.deepEqual(valid, [start, end]);
  assert.notEqual(valid[0], start);
  for (const value of [
    null,
    undefined,
    {},
    [],
    [start],
    [end, start],
    [start, start, end],
    [start, { at: 0.8, speed: 1 }, { at: 0.6, speed: 1 }, end],
    [start, null, end],
    [start, , end],
    speedRamp.slice(1),
    speedRamp.slice(0, -1),
    ...[-0.1, 1.1, NaN, Infinity, '0.5'].map((at) => [start, { at, speed: 1 }, end]),
    ...[0, 0.249, 4.01, NaN, Infinity, '1'].map((speed) => [start, { at: 0.5, speed }, end]),
    Array.from({ length: 33 }, (_, i) => ({ at: i / 32, speed: 1 })),
  ])
    assert.throws(() => validateSpeedRamp(value), /曲线|速度|节点/);
  const map = createTimeMap(undefined, 2);
  assert.throws(() => clipClock(clip, { speedRamp: [] }, map, 30), /曲线|节点/);
  assert.equal(clipClock(clip, { speedRamp, disabled: true }, map, 30).clock(1), 1);
});

test('素材和轨道进度精确互逆，整体缩放节点倍率不改节奏，密集节点不丢失', () => {
  const { rampTime, rampSource } = require('./runtime/speedRamp.js');
  const scaled = speedRamp.map(({ at, speed }) => ({ at, speed: speed * 2 }));
  const dense = [
    { at: 0, speed: 4 },
    { at: 0.12345, speed: 4 },
    { at: 0.12346, speed: 0.25 },
    { at: 0.12347, speed: 4 },
    { at: 1, speed: 4 },
  ];
  for (const points of [
    speedRamp,
    dense,
    [
      { at: 0, speed: 3 },
      { at: 1, speed: 3 },
    ],
  ]) {
    for (const endpoint of [0, 1]) {
      assert.equal(rampTime(points, endpoint), endpoint);
      assert.equal(rampSource(points, endpoint), endpoint);
    }
    for (const t of [0.01, 0.12345, 0.123455, 0.12346, 0.5, 0.99]) {
      assert.ok(Math.abs(rampTime(scaled, t) - rampTime(speedRamp, t)) < 1e-11);
      assert.ok(Math.abs(rampSource(points, rampTime(points, t)) - t) < 1e-10);
      assert.ok(Math.abs(rampTime(points, rampSource(points, t)) - t) < 1e-10);
    }
  }
  assert.ok(rampTime(dense, 0.12347) - rampTime(dense, 0.12345) > 0.00004);
});

const automation = {
  version: 1,
  points: [
    { at: 0, speed: 1.2, gain: 1 },
    { at: 1.7, speed: 0.65, gain: 0.3 },
    { at: 3.2, speed: 1.5, gain: 0.9 },
  ],
};

test('自由曲线与全局曲线共用采样边界，增益跟随映射后的轨道时间', () => {
  for (const projectFps of [24, 25, 30, 50, 60]) {
    const map = createTimeMap(automation, 4, projectFps);
    const input = { ...clip, start: projectFps, duration: projectFps * 2, sourceDuration: projectFps * 3 };
    for (const fps of [projectFps, 15]) {
      const clock = clipClock(input, { speedRamp }, map, fps, projectFps);
      const base = map.toOutput(1);
      const end = map.toOutput(3);
      assert.equal(clock.first, Math.round(base * fps));
      assert.equal(clock.first + clock.frames, Math.round(end * fps));
      assert.equal(clock.points.at(-1).at, 3);
      assert.equal(clock.points.at(-1).out, clock.duration);
      assert.ok(clock.points.some((point) => Math.abs(point.gain - 0.3) < 1e-10));
      for (const node of speedRamp) {
        assert.ok(clock.points.some((point) => Math.abs(point.at - 3 * node.at) < 1e-10));
      }
      for (const [i, point] of clock.points.entries()) {
        const time = 1 + 2 * expectedTime(point.at / 3);
        assert.ok(Math.abs(point.out - ((map.toOutput(time) - base) * clock.duration) / (end - base)) < 1e-7);
        assert.ok(Math.abs(point.gain - map.at(time).gain) < 1e-7);
        if (i) {
          assert.ok(Math.round(point.at * 48000) > Math.round(clock.points[i - 1].at * 48000));
          assert.ok(Math.round(point.out * 48000) > Math.round(clock.points[i - 1].out * 48000));
        }
      }
    }
  }
});

test('长片自由曲线按实际时间误差细分，音频段中点贴合画面时钟', () => {
  const curve = [
    { at: 0, speed: 0.25 },
    { at: 1, speed: 4 },
  ];
  const clock = clipClock(
    { ...clip, duration: 7200 * 60, sourceDuration: 3600 * 60 },
    { speedRamp: curve },
    createTimeMap(undefined, 7200, 60),
    60
  );
  let error = 0;
  for (let i = 1; i < clock.points.length; i++) {
    const a = clock.points[i - 1],
      b = clock.points[i];
    const midpoint = ((a.at + b.at) / 2) * 2;
    error = Math.max(error, Math.abs(clock.clock(midpoint) - (a.out + b.out) / 2));
  }
  assert.ok(error <= 0.002, `最大时差 ${error * 1000} ms`);
});

function grayFrames(clock, sourceDuration) {
  return ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'nullsrc=s=16x16:r=' + clock.projectFps + ',format=gray,geq=lum=N',
    '-vf',
    `fps=${clock.projectFps},trim=end_frame=${sourceDuration},settb=AVTB,setpts='(${clock.videoPTS})/TB',fps=${clock.fps},tpad=stop_mode=clone:stop=${clock.frames},trim=end_frame=${clock.frames}`,
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
}

test('单帧素材和末尾独立变速段均输出最后一帧，不用前一帧填补', () => {
  const curve = [4, 0.25, 4, 0.25, 4].map((speed, i) => ({ at: i / 4, speed }));
  for (const sourceDuration of [1, 12]) {
    const duration = sourceDuration * 10;
    const clock = clipClock(
      { ...clip, duration, sourceDuration },
      { speedRamp: curve },
      createTimeMap(undefined, duration / 30),
      30
    );
    const pixels = grayFrames(clock, sourceDuration);
    assert.equal(pixels.length, duration * 256);
    assert.equal(pixels.at(-1), sourceDuration - 1);
  }
});

test('自由变速真实逐帧取样与全局曲线叠加后仍遵守左闭右开，原速和变速素材都保留入点', () => {
  for (const projectFps of [24, 25, 30, 50, 60]) {
    const map = createTimeMap(automation, 4, projectFps);
    for (const [fps, sourceDuration] of [
      [projectFps, projectFps * 2],
      [15, projectFps * 3],
    ]) {
      const input = { ...clip, start: projectFps, duration: projectFps * 2, sourceDuration };
      const clock = clipClock(input, { speedRamp }, map, fps, projectFps);
      const pixels = grayFrames(clock, sourceDuration);
      assert.equal(pixels.length, clock.frames * 256);
      for (let i = 0; i < clock.frames; i++) {
        const time = map.toOutput(1) + ((map.toOutput(3) - map.toOutput(1)) * i) / clock.frames;
        const progress = (map.toSource(time) - 1) / 2;
        const source = reference.toSource(progress * reference.duration) / 120;
        assert.equal(
          pixels[i * 256],
          Math.floor(source * sourceDuration + 1e-7),
          `${projectFps} → ${fps} fps，第 ${i} 帧`
        );
      }
    }
  }
});

test('自由曲线两处声标与画面共用时码，保持和随速变调均精确剪到目标样本数', () => {
  for (const keepPitch of [true, false]) {
    const map = createTimeMap(automation, 4);
    const clock = clipClock({ ...clip, start: 30, sourceDuration: 90, keepPitch }, { speedRamp }, map, 30);
    const graph = [];
    const [input, filters] = retimeAudio(graph, '[0:a]', clock, 0);
    graph.push(input + filters.join(',') + '[out]');
    const data = ffmpeg([
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='sin(2*PI*440*t)*(between(t,0.75,0.86)+between(t,2.25,2.36))':s=48000:d=3",
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[out]',
      '-f',
      's16le',
      'pipe:1',
    ]);
    assert.equal(data.length / 2, Math.round(clock.duration * 48000));
    for (const at of [0.25, 0.75]) {
      const time =
        (map.toOutput(1 + 2 * expectedTime(at)) - map.toOutput(1)) / (map.toOutput(3) - map.toOutput(1));
      const sample = Math.round(time * clock.duration * 48000);
      let onset = sample - 2400;
      while (onset < sample + 2400 && Math.abs(data.readInt16LE(onset * 2)) < 500) onset++;
      assert.ok(Math.abs(onset - sample) <= 480, `声标 ${at} 偏移 ${onset - sample} 个采样`);
    }
  }
});

test('保音调时位于节点之间的 25 毫秒短音不会因分析窗口提前或消失', () => {
  const fps = 25;
  const map = createTimeMap(automation, 4, fps);
  const input = { ...clip, start: fps, duration: 3 * fps, sourceDuration: 4 * fps };
  const clock = clipClock(input, { speedRamp }, map, fps);
  const graph = [];
  const [audio, filters] = retimeAudio(graph, '[0:a]', clock, 0);
  graph.push(audio + filters.join(',') + '[out]');
  const data = ffmpeg([
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.5*sin(2*PI*440*t)*(between(t,0.56,0.585)+between(t,2.56,2.585))':s=48000:d=4:c=stereo",
    '-filter_complex',
    graph.join(';'),
    '-map',
    '[out]',
    '-f',
    'f32le',
    'pipe:1',
  ]);
  assert.equal(data.length / 8, clock.frames * (48000 / fps));
  for (const t of [0.56, 2.56]) {
    const fraction =
      (map.toOutput(1 + 3 * expectedTime(t / 4)) - map.toOutput(1)) / (map.toOutput(4) - map.toOutput(1));
    const target = Math.round(fraction * clock.duration * 48000);
    let onset = target - 4800;
    while (onset < target + 4800 && Math.abs(data.readFloatLE(onset * 8)) < 0.015) onset++;
    assert.ok(Math.abs(onset - target) <= 480, `${t} 秒短音偏移 ${(onset - target) / 48} ms`);
  }
});

test('自由曲线的快慢两侧保持低音与中音音高', () => {
  const clock = clipClock({ ...clip, duration: 240 }, { speedRamp }, createTimeMap(undefined, 8), 30);
  const graph = [];
  const [input, filters] = retimeAudio(graph, '[0:a]', clock, 0);
  graph.push(input + filters.join(',') + '[out]');
  for (const frequency of [110, 440]) {
    const data = ffmpeg([
      '-f',
      'lavfi',
      '-i',
      `sine=f=${frequency}:r=48000:d=8`,
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[out]',
      '-f',
      's16le',
      'pipe:1',
    ]);
    for (const [from, to] of [
      [0.1, 3.1],
      [7.25, 7.95],
    ]) {
      let crossings = 0;
      for (let i = from * 48000; i < to * 48000; i++)
        if (data.readInt16LE(i * 2) <= 0 && data.readInt16LE(i * 2 + 2) > 0) crossings++;
      const measured = crossings / (to - from);
      assert.ok(Math.abs(measured - frequency) <= 3, `实测 ${measured} Hz，预期 ${frequency} Hz`);
    }
  }
});

test('快慢放都从素材入点取帧，整倍速按照左闭右开区间采样', () => {
  for (const [sourceDuration, duration] of [
    [30, 60],
    [120, 60],
    [100, 1],
    [240, 3],
    [30, 10],
    [60, 90],
  ]) {
    const clock = clipClock(
      { ...clip, duration, sourceDuration },
      {},
      createTimeMap(undefined, duration / 30),
      30
    );
    const pixels = ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'nullsrc=s=16x16:r=30,format=gray,geq=lum=N',
      '-vf',
      'fps=30,trim=end_frame=' +
        sourceDuration +
        ",setpts='(" +
        clock.videoPTS +
        ")/TB',fps=30,tpad=stop_mode=clone:stop=" +
        duration +
        ',trim=end_frame=' +
        duration,
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    assert.equal(pixels.length, duration * 256);
    for (let index = 0; index < duration; index++)
      assert.equal(pixels[index * 256], Math.floor((index * sourceDuration) / duration));
  }
});

test('真实音频滤镜默认保持 440 Hz，关闭保持音调后音高随倍率改变', () => {
  for (const sourceDuration of [30, 120]) {
    for (const keepPitch of [undefined, true, false]) {
      const clock = clipClock({ ...clip, sourceDuration, keepPitch }, {}, createTimeMap(undefined, 2), 30);
      const graph = [];
      const [input, filters] = retimeAudio(graph, '[0:a]', clock, 0);
      graph.push(input + [...filters, 'apad', 'atrim=end_sample=96000'].join(',') + '[out]');
      const samples = ffmpeg([
        '-f',
        'lavfi',
        '-i',
        'sine=f=440:r=48000:d=' + sourceDuration / 30,
        '-filter_complex',
        graph.join(';'),
        '-map',
        '[out]',
        '-f',
        's16le',
        'pipe:1',
      ]);
      assert.equal(samples.length, 192000);
      let crossings = 0;
      for (let i = 24000; i < 72000; i++)
        if (samples.readInt16LE(i * 2) <= 0 && samples.readInt16LE(i * 2 + 2) > 0) crossings++;
      const expected = keepPitch === false ? (440 * sourceDuration) / 60 : 440;
      assert.ok(Math.abs(crossings - expected) <= 2, '实测 ' + crossings + ' Hz，预期 ' + expected + ' Hz');
    }
  }
});

test('十分之一倍速叠加片内曲线时不会在短分段和结尾补出长静音', () => {
  for (const ramp of ['normal', 'fastMiddle', 'slowMiddle']) {
    const clock = clipClock({ ...clip, sourceDuration: 6 }, { ramp }, createTimeMap(undefined, 2), 30);
    const graph = [];
    const [input, filters] = retimeAudio(graph, '[0:a]', clock, 0);
    graph.push(
      input + [...filters, 'apad', 'atrim=end_sample=96000', 'asetpts=PTS-STARTPTS'].join(',') + '[out]'
    );
    const data = ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=f=440:r=48000:d=0.2',
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[out]',
      '-f',
      's16le',
      'pipe:1',
    ]);
    assert.equal(data.length, 192000);
    for (let offset = 0; offset < data.length; offset += 1920) {
      assert.ok(
        data.subarray(offset, offset + 1920).some((value) => value !== 0),
        ramp + ' 在 ' + offset / 96 + 'ms 意外静音'
      );
    }
  }
});

test('倒放按实际素材区间分块，只有源入点和用量都相同的分离音频可复用', async (context) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'cc-clipspeed-reverse-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'source.mkv');
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=32x32:r=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:r=48000:d=2',
    '-c:v',
    'ffv1',
    '-c:a',
    'pcm_s16le',
    path,
  ]);
  const timeline = project({
    sourceDuration: 20,
    duration: 5,
    effects: { reverse: true },
    audioDetached: true,
  });
  const sound = { ...timeline.clips[0], track: 'audio', detachedFrom: 'take', audioDetached: false };
  timeline.clips.push({ ...sound, id: 'same', duration: 10 }, { ...sound, id: 'trim', sourceDuration: 10 });
  const probes = new Map([
    ['source', [{ codec_type: 'video', width: 3840, height: 2160 }, { codec_type: 'audio' }]],
  ]);
  const prepared = await reverseMedia(
    { timeline, assets: { source: { ...video, path } } },
    probes,
    dir,
    AbortSignal.timeout(15000)
  );
  assert.ok(prepared.has('take'));
  assert.equal(prepared.get('same'), prepared.get('take'));
  assert.equal(prepared.has('trim'), false);
  const manifest = readFileSync(prepared.get('take'), 'utf8');
  assert.deepEqual(
    [...manifest.matchAll(/file rev-0-(\d+)\.mkv/g)].map((match) => Number(match[1])),
    [12, 4, 0]
  );
});
