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
