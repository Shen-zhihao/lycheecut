// 用本地合成的不同频率正弦波核对原声、轨道增益和指定轨触发的压低。
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyTimeline } from '../../packages/editor-core/src/timeline.ts';
import { detachAudio, relinkAudio } from '../src/pages/smartEdit/lib/audioLinks/index.ts';
import { requiresEffects, makeRender } from '../../packages/renderer/clipRender.cjs';
import {
  validateTimeline,
  sequenceLayout,
  timelineProjection,
  timelineXML,
} from '../../packages/renderer/timeline.cjs';
import { runTimeline } from '../../packages/renderer/timeline-run.cjs';
import { reverseMedia } from '../../packages/renderer/reverseMedia.cjs';
import { clipClock } from '../../packages/renderer/clipClock.cjs';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';

const video = {
  id: 'take',
  asset: 'camera',
  track: 'v1',
  in: 0,
  start: 0,
  duration: 90,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
const base = { ...emptyTimeline(), width: 96, height: 64, clips: [video] };
const camera = { kind: 'video', duration: 4, has_audio: true };

test('音频控制点恰好与切口重合时不产生零长度变速段', () => {
  const clip = { ...video, start: 31, duration: 30 };
  const map = createTimeMap(
    {
      version: 1,
      points: [
        { at: 0, speed: 1, gain: 1 },
        { at: 61 / 30, speed: 1.5, gain: 0.75 },
      ],
    },
    4
  );
  const { points } = clipClock(clip, { ramp: 'fastMiddle' }, map, 30);
  for (let index = 1; index < points.length; index++) {
    assert.ok(points[index].at > points[index - 1].at);
    assert.ok(points[index].out > points[index - 1].out);
  }
});

test('所有新混音标志绕过旧合成和顺序导出，音轨只能显式复用有声视频', () => {
  for (const change of [{ disabled: true }, { audioMuted: true }, { audioDetached: true }]) {
    const timeline = { ...base, clips: [{ ...video, ...change }] };
    assert.ok(requiresEffects(timeline));
    assert.equal(sequenceLayout(timeline, {}, new Map()), null);
    assert.throws(() => timelineXML(timeline, { camera }), /逐片段合成/);
  }
  for (const change of [{ gainDb: -60 }, { gainDb: 12 }, { duckUnder: 'a1', duckDb: 24 }]) {
    const timeline = { ...base, tracks: [base.tracks[0], { ...base.tracks[1], ...change }] };
    assert.ok(requiresEffects(timeline));
    assert.equal(validateTimeline(timeline, { camera }), 90);
  }
  const audio = { ...video, id: 'orphan', track: 'a1', detachedFrom: 'removed' };
  assert.throws(
    () => validateTimeline({ ...base, clips: [video, { ...audio, detachedFrom: video.id }] }, { camera }),
    /关联/
  );
  assert.equal(validateTimeline({ ...base, clips: [audio] }, { camera }), 90);
  assert.ok(requiresEffects({ ...base, clips: [audio] }));
  for (const detachedFrom of [undefined, '', 'bad id', 'orphan', 123]) {
    assert.throws(() => validateTimeline({ ...base, clips: [{ ...audio, detachedFrom }] }, { camera }));
  }
  for (const patch of [{ has_audio: false }, { kind: 'image' }, { kind: 'audio' }])
    assert.throws(() => validateTimeline({ ...base, clips: [audio] }, { camera: { ...camera, ...patch } }));
  for (const change of [
    { audioMuted: 1 },
    { audioDetached: 'true' },
    { disabled: null },
    { detachedFrom: 'another' },
  ])
    assert.throws(() => validateTimeline({ ...base, clips: [{ ...video, ...change }] }, { camera }));
  for (const change of [
    { gainDb: 13 },
    { gainDb: -61 },
    { gainDb: '5' },
    { duckDb: -1 },
    { duckDb: 25 },
    { duckUnder: 'v1' },
    { duckUnder: 'missing' },
  ]) {
    const tracks = [base.tracks[0], { ...base.tracks[1], ...change }];
    assert.throws(() => validateTimeline({ ...base, tracks }, { camera }));
  }
});

function ffmpeg(args) {
  return execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args], {
    timeout: 20000,
    maxBuffer: 4 * 1024 * 1024,
  });
}
function fixture(context) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'cc-tone-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const previousCache = process.env.LIKEAI_MEDIA_CACHE_DIR;
  context.after(() => {
    if (previousCache === undefined) delete process.env.LIKEAI_MEDIA_CACHE_DIR;
    else process.env.LIKEAI_MEDIA_CACHE_DIR = previousCache;
  });
  process.env.LIKEAI_MEDIA_CACHE_DIR = join(dir, 'media-cache');
  const source = join(dir, 'camera.mkv');
  const tone = (frequency) => [
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=' + frequency + ':sample_rate=48000:duration=4',
  ];
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=white:size=96x64:r=30:d=4',
    ...tone(440),
    '-af',
    "volume=0:enable='between(t,2.2,3.4)'",
    '-c:v',
    'ffv1',
    '-c:a',
    'pcm_s16le',
    source,
  ]);
  const assets = { camera: { ...camera, path: source } };
  for (const frequency of [880, 1320]) {
    const path = join(dir, frequency + '.wav');
    ffmpeg([...tone(frequency), path]);
    assets[frequency] = { kind: 'audio', duration: 4, path };
  }
  let count = 0;
  async function render(timeline, editing = {}, options = {}) {
    const path = join(dir, ++count + '.mp4');
    const job = {
      timeline,
      editing,
      assets: structuredClone(assets),
      output: { path },
      verifyMovie: options.verify,
    };
    if (options.preview) {
      const { total, map } = timelineProjection(timeline, assets, editing);
      const probes = new Map(Object.keys(assets).map((slot) => [slot, [{ codec_type: 'audio' }]]));
      ffmpeg(makeRender(job, probes, map, total, { work: dir, preview: true })(0, path));
    } else {
      const events = [];
      await runTimeline(job, {
        preview: false,
        analysis: options.analysis,
        cacheBase: Boolean(options.verify),
        workDir: dir,
        signal: AbortSignal.timeout(20000),
        emit(name, data) {
          if (name === 'result') events.push(data);
        },
      });
      assert.deepEqual(
        events.map((event) => event.path),
        ['ffmpeg-effects']
      );
      if (options.verify) {
        assert.equal(events[0].verifiedFrames, 90);
        assert.ok(Math.abs(events[0].audioSamples - 144000) < 1920);
      }
    }
    const pcm = ffmpeg(['-i', path, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1']);
    const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
    const gray = ffmpeg([
      '-i',
      path,
      '-map',
      '0:v:0',
      '-vf',
      'scale=2:2,format=gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    return { samples, gray };
  }
  return { dir, assets, render };
}
function level(samples, frequency, start, length = 0.2) {
  let real = 0,
    imaginary = 0;
  const first = Math.round(start * 48000),
    count = Math.round(length * 48000);
  assert.ok(first + count <= samples.length);
  for (let i = first; i < first + count; i++) {
    const angle = (2 * Math.PI * frequency * i) / 48000;
    real += Math.cos(angle) * samples[i];
    imaginary += Math.sin(angle) * samples[i];
  }
  return 20 * Math.log10((2 * Math.hypot(real, imaginary)) / count);
}

test('分离、重开、重链的实际音画与同源片段一致，保留倒放、变速、音量曲线和淡变', async (context) => {
  const { assets, render } = fixture(context);
  const input = structuredClone(base);
  input.tracks[1].gainDb = -4;
  Object.assign(input.clips[0], {
    in: 15,
    start: 15,
    duration: 75,
    volume_db: -3,
    fade_in: 4,
    fade_out: 8,
    effects: { reverse: true, ramp: 'slowMiddle', voice: true, bass: 3, audioIn: 8, audioCurve: 'smooth' },
  });
  const editing = {
    automation: {
      version: 1,
      points: [
        { at: 0, speed: 1.25, gain: 0.4 },
        { at: 2.25, speed: 1, gain: 0.85 },
      ],
    },
  };
  const expected = await render(input, editing);
  assert.ok(level(expected.samples, 440, 1) > -52);
  const detached = JSON.parse(JSON.stringify(detachAudio(input, 'take', assets)));
  for (const timeline of [detached, relinkAudio(detached, 'take', assets)]) {
    const output = await render(timeline, editing);
    assert.deepEqual(output.gray, expected.gray);
    assert.ok(output.samples.every((sample, index) => Math.abs(sample - expected.samples[index]) < 0.0001));
    assert.equal(output.samples.length, expected.samples.length);
  }
  const orphan = { ...detached, clips: [detached.clips[1]] };
  const sound = await render(orphan, editing);
  assert.equal(Math.max(...sound.gray), 0);
  assert.ok(sound.samples.every((sample, index) => Math.abs(sample - expected.samples[index]) < 0.0001));
});

test('静音只停声，禁用同时停画，预览和分析复用同一规则', async (context) => {
  const { render } = fixture(context);
  for (const [patch, options] of [
    [{ audioMuted: true }, {}],
    [{ disabled: true }, { preview: true }],
    [{ audioDetached: true }, { analysis: true }],
  ]) {
    const output = await render({ ...base, clips: [{ ...video, ...patch }] }, {}, options);
    assert.equal(Math.max(...output.gray) > 220, !patch.disabled);
    assert.ok(output.samples.every((sample) => Math.abs(sample) < 0.00001));
  }
});

test('轨道增益及指定轨闪避按实际音频生效，其他轨、静音、独奏和片尾不误触发', async (context) => {
  const { render } = fixture(context);
  const tracks = [
    { ...base.tracks[0], gainDb: -6, duckUnder: 'v1', duckDb: 12 },
    base.tracks[1],
    { ...base.tracks[0], id: 'room' },
  ];
  const clips = [
    { ...video, start: 30, duration: 30 },
    { ...video, id: 'bed', track: 'a1', asset: '880' },
    { ...video, id: 'noise', track: 'room', asset: '1320' },
  ];
  const input = { ...base, tracks, clips };
  const mixed = await render(input);
  const before = level(mixed.samples, 880, 0.4);
  const during = level(mixed.samples, 880, 1.4);
  const after = level(mixed.samples, 880, 2.75);
  context.diagnostic(
    '轨道增益 ' +
      (before - level(mixed.samples, 1320, 0.4)).toFixed(2) +
      ' dB，压低 ' +
      (before - during).toFixed(2) +
      ' dB，恢复后差值 ' +
      (after - before).toFixed(2) +
      ' dB'
  );
  assert.ok(Math.abs(before - level(mixed.samples, 1320, 0.4) + 6) < 0.4, '轨道增益 ' + before);
  assert.ok(Math.abs(before - during - 12) < 0.5, '指定衰减 ' + (before - during));
  assert.ok(Math.abs(before - after) < 0.5, '片尾恢复 ' + after);
  assert.ok(Math.abs(level(mixed.samples, 1320, 1.4) - level(mixed.samples, 1320, 0.4)) < 0.5);
  for (const changes of [
    [{ muted: true }, {}],
    [{}, { solo: true }],
    [{}, { duckDb: 0 }],
  ]) {
    const [trigger, bed] = changes;
    const output = await render({
      ...input,
      tracks: [{ ...tracks[0], ...bed }, { ...tracks[1], ...trigger }, tracks[2]],
    });
    assert.ok(Math.abs(level(output.samples, 880, 1.4) - before) < 0.5);
  }
});

test('同一触发轨的两个片段可以同时压低两轨，实际静音区间恢复电平，正式导出可完整解码', async (context) => {
  const { render } = fixture(context);
  const tracks = [
    { ...base.tracks[0], duckUnder: 'v1', duckDb: 24 },
    base.tracks[1],
    { ...base.tracks[0], id: 'bed2', duckUnder: 'v1', duckDb: 6 },
  ];
  const clips = [
    { ...video, duration: 45 },
    { ...video, id: 'second', start: 45, in: 45, duration: 45 },
    { ...video, id: 'music', track: 'a1', asset: '880', effects: { duck: 15 } },
    { ...video, id: 'room', track: 'bed2', asset: '1320' },
  ];
  const { samples } = await render({ ...base, tracks, clips }, {}, { verify: true });
  for (const [frequency, reduction] of [
    [880, 24],
    [1320, 6],
  ]) {
    const restored = level(samples, frequency, 2.8, 0.15);
    const first = restored - level(samples, frequency, 0.5);
    const second = restored - level(samples, frequency, 1.8);
    context.diagnostic(
      frequency + ' Hz 两段实际压低 ' + first.toFixed(2) + ' / ' + second.toFixed(2) + ' dB'
    );
    assert.ok(Math.abs(first - reduction) < 0.6 && Math.abs(second - reduction) < 0.6);
  }
});

test('高分辨率倒放复用同一份分块，禁用和独立音频不生成额外画面', async (context) => {
  const { dir, assets } = fixture(context);
  const input = { ...base, clips: [{ ...video, duration: 20, effects: { reverse: true } }] };
  const timeline = detachAudio(input, video.id, assets);
  timeline.clips.push({ ...input.clips[0], id: 'off', disabled: true, start: 30 });
  const probes = new Map([
    ['camera', [{ codec_type: 'video', width: 3840, height: 2160 }, { codec_type: 'audio' }]],
  ]);
  const prepared = await reverseMedia({ timeline, assets }, probes, dir, AbortSignal.timeout(20000));
  assert.equal(prepared.size, 2);
  assert.equal(prepared.get(video.id), prepared.get(timeline.clips[1].id));
  assert.ok(prepared.get(video.id));
});

test('正式读取视频时确认确有音频流，不以旧工程的素材标记代替探测', async (context) => {
  const { dir, assets, render } = fixture(context);
  const silent = join(dir, 'silent.mkv');
  ffmpeg(['-i', assets.camera.path, '-an', '-c:v', 'copy', silent]);
  assets.camera.path = silent;
  const timeline = detachAudio(base, video.id, assets);
  await assert.rejects(render(timeline), /分离音频/);
});
