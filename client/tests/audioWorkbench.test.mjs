// 用本地合成信号测试工作进程。音轨和总线输出的采样数、声道、声像和电平都可独立核对。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { runAudio, readPeaks, validateRequest, meterRate } from '../../packages/renderer/audio-workbench.cjs';
import { readTimeline } from '../src/domain/timelineBook/index.ts';
import { mainAudioClips } from '../../packages/editor-core/src/multitrack.ts';
import { validateTimeline } from '../../packages/renderer/timeline.cjs';
const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg',
  ffprobe = process.env.LIKEAI_FFPROBE || 'ffprobe';
const tools = {
  skip: [ffmpeg, ffprobe].some((command) => spawnSync(command, ['-version']).status !== 0)
    ? '需要 FFmpeg 与 FFprobe'
    : false,
};
const track = { id: 'a1', kind: 'audio', name: '人声', muted: false, hidden: false };
const clip = {
  id: 'clip',
  track: 'a1',
  asset: 'source',
  start: 0,
  in: 0,
  duration: 90,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const base = {
  version: 1,
  width: 320,
  height: 240,
  fps: 30,
  tracks: [track],
  clips: [clip],
  mediaKinds: { source: 'audio' },
};
const automation = { version: 1, points: [{ at: 0, gain: 1, speed: 1 }] };
const makeDir = (context) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'cc-mix-check-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const signal = () => new AbortController().signal;
function fixture(t, source = 'aevalsrc=0.25*sin(2*PI*480*t)|0.1*sin(2*PI*240*t):s=48000:d=4') {
  const media = join(makeDir(t), '本地 录音.wav');
  execFileSync(ffmpeg, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', source, '-c:a', 'pcm_f32le', media], {
    timeout: 10000,
  });
  const assets = { source: { path: media, asset_id: 'sample' } };
  return (mode, timeline = base, clipIds = [], trackId = null) => {
    const work = makeDir(t);
    return {
      work,
      mode,
      timeline,
      assets,
      automation,
      clipIds,
      trackId,
      ...(mode === 'export' && { output: join(work, '录音.wav') }),
    };
  };
}
function render(request) {
  return runAudio(request, signal());
}
const worker = fileURLToPath(new URL('../../packages/renderer/audio-workbench.cjs', import.meta.url));
function dispatch(request, cancel = false, entry = worker) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 14000 });
    let result = '';
    proc.on('error', reject);
    proc.stderr.resume();
    proc.stdout.on('data', (chunk) => {
      result += chunk;
    });
    proc.once('close', (code) => {
      try {
        assert.equal(code, 0);
        resolve(JSON.parse(result));
      } catch (error) {
        reject(error);
      }
    });
    proc.stdin.write(JSON.stringify(request) + '\n');
    if (cancel) proc.stdin.write('{"cancel":true}\n');
  });
}
test('工程与合成器均拒绝超限或无效的声道参数，主输出和分离关系可完整重开', () => {
  const assets = { source: { duration: 4, kind: 'audio', has_audio: true } };
  const master = {
    pan: 19,
    gainDb: -3,
    compressor: { thresholdDb: -23, ratio: 3 },
    deEss: 26,
    reverb: 22,
    limiterDb: -2,
    bypass: false,
  };
  const timeline = { ...base, master, clips: [{ ...clip, stem: 'voice', stemPair: 'pair' }] };
  assert.deepEqual(readTimeline(JSON.parse(JSON.stringify(timeline))), timeline);
  assert.equal(validateTimeline(timeline, assets), 90);
  for (const bad of [
    { gainDb: 20 },
    { pan: 101 },
    { deEss: -1 },
    { reverb: 101 },
    { compressor: { thresholdDb: -50, ratio: 1 } },
    { compressor: { thresholdDb: 0, ratio: 21 } },
    { limiterDb: 2 },
    { bypass: 1 },
    { muted: 'true' },
  ]) {
    for (const invalid of [
      { ...base, master: bad },
      { ...base, tracks: [{ ...track, ...bad }] },
    ]) {
      assert.throws(() => validateTimeline(invalid, assets));
      assert.throws(() => readTimeline(invalid));
    }
  }
  for (const patch of [{ stem: 'fx' }, { stemPair: 'pair' }, { stem: 'background', stemPair: 14 }]) {
    const invalid = { ...base, clips: [{ ...clip, ...patch }] };
    assert.throws(() => readTimeline(invalid));
    assert.throws(() => validateTimeline(invalid, assets));
  }
});
const eq = { bands: [{ frequencyHz: 480, gainDb: -12, q: 3 }] };
const bus = { id: 'bus_speech', name: '对白', gainDb: -6 };
const routing = { ...base, master: { buses: [bus] }, tracks: [{ ...track, busId: bus.id }] };
async function samples(request) {
  assert.equal(await render(request), true);
  const buffer = execFileSync(ffmpeg, ['-v', 'error', '-i', request.output, '-f', 'f32le', 'pipe:1'], {
    maxBuffer: 4 * 1024 * 1024,
  });
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4);
}
test('专业混音参数只允许有效的频段、路由、顺序和关键帧，旧工程字段可选', () => {
  const assets = { source: { duration: 4, kind: 'audio', has_audio: true } };
  assert.deepEqual(readTimeline(structuredClone(routing)), routing);
  for (const invalid of [
    { tracks: [{ ...track, busId: 'bus_missing' }] },
    { tracks: [{ ...track, busId: bus.id }], master: { buses: [bus, bus] } },
    { master: { buses: [{ ...bus, busId: 'bus_next' }] } },
    { master: { equalizer: { bands: [{ frequencyHz: 25000, gainDb: -6, q: 0 }] } } },
    { master: { noiseReduction: 101 } },
    { master: { dereverb: -1 } },
    { master: { processorOrder: ['reverb', 'reverb'] } },
    { master: { processorOrder: ['volume=5'] } },
    {
      master: {
        mixAutomation: [
          { frame: 2, gainDb: 1, pan: 0 },
          { frame: 2, gainDb: 0, pan: 0 },
        ],
      },
    },
    { master: { mixAutomation: [{ frame: 1, gainDb: 0, pan: 101 }] } },
  ]) {
    assert.throws(() => readTimeline({ ...base, ...invalid }));
    assert.throws(() => validateTimeline({ ...base, ...invalid }, assets));
  }
});
test('专业混音对目标频段衰减，单轨导出不含总线，母带经过总线一次，旁通恢复原始样本', tools, async (t) => {
  const job = fixture(t);
  const master = { buses: [{ ...bus, equalizer: eq }] };
  const source = { ...routing, master };
  const dry = await samples(job('export', source, [], 'a1'));
  const group = await samples(job('export', source, [], bus.id));
  const mix = await samples(job('export', source));
  const bypassed = await samples(
    job('export', { ...routing, master: { buses: [{ ...bus, equalizer: eq, bypass: true }] } })
  );
  const at = 48025 * 2;
  for (const data of [dry, group, mix, bypassed]) assert.equal(data.length, 288000);
  assert.ok(Math.abs(dry[at] - 0.25) < 0.00001);
  assert.ok(Math.abs(group[at] / dry[at] - 10 ** (-18 / 20)) < 0.001);
  assert.ok(Math.abs(mix[at] - group[at]) < 0.00001);
  assert.ok(Math.abs(bypassed[at] / dry[at] - 10 ** (-6 / 20)) < 0.001);
  const { channels, loudness } = await render(job('meters', source));
  assert.deepEqual(
    channels.map((item) => item.id),
    ['a1', bus.id, null]
  );
  assert.ok(Number.isFinite(loudness.integrated) && Number.isFinite(loudness.truePeak));
});
test('专业混音自动化按源帧精确投影，支持线性和保持，两端声像可分辨', tools, async (t) => {
  const job = fixture(t);
  const mixAutomation = [
    { frame: 0, pan: -100, gainDb: -6 },
    { frame: 30, pan: 0, gainDb: 0, curve: 'hold' },
    { frame: 60, pan: 100, gainDb: -6 },
  ];
  const out = await samples(job('export', { ...base, master: { mixAutomation } }));
  assert.ok(Math.abs(out[51]) < 0.0002);
  assert.ok(Math.abs(out[72025 * 2] - 0.25) < 0.0002);
  assert.ok(Math.abs(out[96025 * 2]) < 0.0002);
  assert.ok(Math.abs(out[96050 * 2 + 1] - 0.1 * 10 ** (-6 / 20)) < 0.001);
});
test('专业混音降噪与去混响保持起止采样，滤镜顺序改变实际信号', tools, async (t) => {
  const job = fixture(t, 'aevalsrc=0.8*eq(n\\,4800)+0.7*eq(n\\,143800):s=48000:d=4');
  const active = { ...track, noiseReduction: 50, dereverb: 55 };
  const out = await samples(job('export', { ...base, tracks: [active] }));
  assert.equal(out.length, 288000);
  for (const index of [4800, 143800]) assert.ok(Math.abs(out[index * 2]) > 0.15);
  const tone = fixture(t);
  const processors = { ...track, equalizer: eq, compressor: { thresholdDb: -25, ratio: 8 } };
  const first = await samples(tone('export', { ...base, tracks: [processors] }));
  const last = await samples(
    tone('export', { ...base, tracks: [{ ...processors, processorOrder: ['compressor', 'equalizer'] }] })
  );
  assert.ok(Math.abs(first[96050] - last[96050]) > 0.001);
});

test('嵌套调音台仅合成子序列声音，保留源入点、总线增益和独立实例静音', tools, async (t) => {
  const job = fixture(t);
  const { mediaKinds, ...child } = routing;
  const part = { id: 'intro', sourceId: 'scene', in: 15, start: 0, duration: 30, volumeDb: -3 };
  const source = {
    ...base,
    clips: [],
    nested: [part, { ...part, id: 'end', start: 30, muted: true }],
    sequenceSources: { scene: { timeline: child, editing: { automation }, subtitles: false } },
  };
  const request = job('meters', source);
  const result = await render(request);
  assert.deepEqual(
    result.channels.map((channel) => channel.id),
    [null]
  );
  assert.equal(result.loudness.momentary.at(-1), null);
  assert.ok(Number.isFinite(result.loudness.integrated));
  assert.ok(Math.abs(result.channels[0].peaks[8] - 0.25 * 10 ** (-9 / 20)) < 0.0002);
  const out = await samples(job('export', source));
  assert.equal(out.length, 192000);
  assert.ok(Math.abs(out[50] - 0.25 * 10 ** (-9 / 20)) < 0.0002);
  assert.ok(out.slice(96200).every((value) => value === 0));
  const invalid = structuredClone(source);
  invalid.sequenceSources.scene.timeline.clips[0].asset = 'private';
  await assert.rejects(render(job('meters', invalid)));
});
test('从画面分离出两条声部后对白投影只读取实际播放的人声', () => {
  const main = { ...clip, id: 'picture', track: 'v1', audioDetached: true };
  const voice = { ...clip, id: 'v', detachedFrom: 'picture', stemPair: 'x', stem: 'voice' };
  const bg = { ...voice, id: 'b', track: 'a2', stem: 'background' };
  const timeline = {
    ...base,
    tracks: [{ ...track, id: 'v1', kind: 'video' }, track, { ...track, id: 'a2' }],
    clips: [main, voice, bg],
  };
  const heard = mainAudioClips(timeline);
  assert.equal(heard.length, 1);
  assert.equal(heard[0].stem, 'voice');
  voice.audioMuted = true;
  assert.equal(mainAudioClips(timeline).length, 0);
});
test('电平窗口按整帧上限分配长片内存，空数据、截断和非数字不当作静音', async (t) => {
  assert.equal(meterRate(1200), 20);
  assert.ok(14400 * meterRate(14400 * 30) <= 72000);
  for (const fps of [24, 25, 30, 50, 60]) {
    assert.equal(meterRate(3600 * fps, fps), 20);
    assert.ok(7200 * meterRate(7200 * fps, fps, 25) * 25 * 2 * 10 < 32 * 1024 ** 2);
  }
  const path = join(makeDir(t), 'result.txt');
  for (const contents of [
    '',
    'frame:0\nlavfi.astats.1.Peak_level=-inf\n',
    'frame:0\nlavfi.astats.1.Peak_level=nan\nlavfi.astats.2.Peak_level=0\n',
  ]) {
    writeFileSync(path, contents);
    await assert.rejects(readPeaks(path, 1, signal()));
  }
});
test('工作台按工程帧换算尾窗、48 kHz 导出采样与变速前的响度选段', tools, async (t) => {
  const job = fixture(t, "aevalsrc='if(lt(t,1),0.3*sin(2*PI*500*t),0)':s=48000:d=4");
  for (const fps of [24, 25, 30, 50, 60]) {
    const timeline = { ...base, fps, clips: [{ ...clip, start: 1, duration: fps }] };
    const result = await render(job('meters', timeline));
    assert.equal(result.channels[0].peaks.length, Math.ceil(((fps + 1) * 20) / fps) * 2);
    const wave = job('export', timeline);
    assert.equal(await render(wave), true);
    const pcm = execFileSync(ffmpeg, ['-v', 'error', '-i', wave.output, '-f', 's16le', 'pipe:1']);
    assert.equal(pcm.length, (fps + 1) * (48000 / fps) * 4);
    const selected = { ...base, fps, clips: [{ ...clip, in: fps, duration: fps * 2, sourceDuration: fps }] };
    assert.deepEqual(await render(job('loudness', selected, ['clip'])), [
      { id: 'clip', integrated: null, truePeak: null },
    ]);
  }
});

test('24 轨与主输出可同时测量，接受 1000 个片段并拒绝超限或非整数帧率', tools, async (t) => {
  const job = fixture(t);
  const tracks = Array.from({ length: 24 }, (_, i) => ({ ...track, id: 'a' + i }));
  const clips = tracks.map(({ id }) => ({ ...clip, id, track: id, duration: 25 }));
  const timeline = { ...base, fps: 25, tracks, clips };
  const reply = await dispatch(job('meters', timeline));
  assert.equal(reply.ok, true);
  assert.deepEqual(
    reply.result.channels.map((c) => c.id),
    [...tracks.map((row) => row.id), null]
  );
  assert.ok(reply.result.channels.every((c) => c.peaks.length === 40));
  const parts = Array.from({ length: 1000 }, (_, i) => ({ ...clip, id: 'c' + i, start: i, duration: 1 }));
  const check = (changes) => validateRequest(job('meters', { ...timeline, clips: parts, ...changes }));
  assert.doesNotThrow(() => check({}));
  assert.throws(() => check({ tracks: [...tracks, { ...track, id: 'extra' }] }), /invalid/);
  assert.throws(() => check({ clips: [...parts, clip] }), /invalid/);
  for (const fps of [null, '30', 23.976, 48]) assert.throws(() => check({ fps }), /invalid/);
});
test('电平读取采用推子后真实峰值，保留左右差异、片段前的空隙和最后不足一窗的采样', tools, async (t) => {
  const fixtureJob = fixture(t);
  const timeline = {
    ...base,
    master: { gainDb: -6 },
    clips: [{ ...clip, start: 30, duration: 61 }],
    tracks: [
      { ...track, gainDb: -6 },
      { ...track, id: 'a2', muted: true },
    ],
  };
  const request = fixtureJob('meters', timeline);
  const reply = await dispatch(request);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const { rate, channels } = reply.result;
  assert.equal(rate, 20);
  const lane = channels.find((x) => x.id === 'a1').peaks,
    master = channels.find((x) => x.id === null).peaks;
  assert.equal(lane.length, Math.ceil((91 * rate) / 30) * 2);
  assert.ok(lane.slice(0, 40).every((value) => value === 0));
  assert.ok(Math.abs(lane[66] - 0.25 * 10 ** (-6 / 20)) < 0.0001);
  assert.ok(Math.abs(lane[67] - 0.1 * 10 ** (-6 / 20)) < 0.0001);
  assert.ok(Math.abs(master[66] - 0.25 * 10 ** (-12 / 20)) < 0.0001);
  assert.ok(lane.at(-1) > 0.04);
  assert.doesNotMatch(JSON.stringify(reply), /\.wav|path|本地/);
});
test(
  '导出单轨和主混音共享输出时间、推子和声像，保留 48k 双声道 24 位 WAV，取消和失败不覆盖文件',
  tools,
  async (t) => {
    const job = fixture(t);
    const mix = { ...base, master: { gainDb: -6 }, tracks: [{ ...track, pan: -100 }] };
    const pcm = [];
    for (const id of ['a1', null]) {
      const r = job('export', mix, [], id);
      assert.equal(await render(r), true);
      const out = execFileSync(ffmpeg, ['-v', 'error', '-i', r.output, '-f', 'f32le', 'pipe:1'], {
        maxBuffer: 2 ** 22,
        timeout: 10000,
      });
      assert.equal(out.length, 90 * 1600 * 2 * 4);
      assert.equal(out.readFloatLE(25 * 8 + 4), 0);
      pcm.push(out.readFloatLE(25 * 8));
      assert.throws(() => validateRequest(r), /invalid/);
    }
    assert.ok(Math.abs(pcm[1] / pcm[0] - 10 ** (-6 / 20)) < 0.001);
    const silent = job('export', { ...base, master: { muted: true } });
    await assert.rejects(render(silent), /silent/);
    assert.equal(existsSync(silent.output), false);
    const outside = job('export');
    outside.output = join(outside.work, '..', 'wrong.wav');
    assert.throws(() => validateRequest(outside));
    const cancelled = job('export');
    assert.deepEqual(await dispatch(cancelled, true), { ok: false, error: 'cancelled' });
    assert.equal(existsSync(cancelled.output), false);
  }
);
test('工作进程按选中段顺序返回响度和真峰值，排除未选素材和无效片段', tools, async (t) => {
  const job = fixture(t);
  const clips = [
    { ...clip, duration: 30 },
    { ...clip, id: 'second', start: 60, duration: 30, in: 30 },
  ];
  const r = job('loudness', { ...base, clips }, ['second', 'clip']);
  const { ok, result } = await dispatch(r);
  assert.equal(ok, true);
  assert.deepEqual(
    result.map((item) => item.id),
    ['second', 'clip']
  );
  assert.ok(Math.abs(result[0].truePeak + 12.04) < 0.1 && Number.isFinite(result[1].integrated));
  for (const bad of [
    { clipIds: ['clip'] },
    { clipIds: ['second', 'second'] },
    { assets: { ...r.assets, foreign: r.assets.source } },
    { mode: 'any' },
  ]) {
    assert.throws(() => validateRequest({ ...r, ...bad }), /invalid/);
  }
  const offline = await dispatch({
    ...r,
    assets: { source: { path: join(r.work, 'missing.wav'), asset_id: 'test' } },
  });
  assert.deepEqual(offline, { ok: false, error: 'offline' });
});
test('波形同步按参考与目标的素材入点返回有符号帧差，变速目标不会按原速误匹配', tools, async (t) => {
  const job = fixture(t, 'anoisesrc=color=pink:amplitude=0.6:sample_rate=48000:seed=109:duration=7');
  const timeline = {
    ...base,
    tracks: [track, { ...track, id: 'a2' }],
    clips: [
      { ...clip, duration: 150 },
      { ...clip, id: 'second', track: 'a2', duration: 120, in: 30 },
    ],
  };
  const r = job('sync', timeline, ['clip', 'second']);
  const result = await render(r);
  assert.equal(result.offsetFrames, 30);
  assert.ok(result.confidence > 0.8);
  const backwards = await render(job('sync', timeline, ['second', 'clip']));
  assert.equal(backwards.offsetFrames, -30);
  for (const fps of [24, 25, 50, 60]) {
    const clips = [
      { ...clip, duration: fps * 5 },
      { ...clip, id: 'second', track: 'a2', duration: fps * 2, in: fps },
    ];
    const match = await render(job('sync', { ...timeline, fps, clips }, ['clip', 'second']));
    assert.equal(match.offsetFrames, fps);
    assert.equal(match.matchedFrames, fps * 2);
  }
  timeline.clips[1].sourceDuration = 100;
  await assert.rejects(render(r), /unsupported/);
});
test('镜头导航单独缓存更清晰的等比预览图，普通时间线缩略图保留原尺寸', tools, async (t) => {
  const cache = makeDir(t);
  const path = join(cache, '竖版.mov');
  execFileSync(
    ffmpeg,
    ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=30:d=1', '-c:v', 'mpeg4', path],
    { timeout: 10000 }
  );
  const entry = fileURLToPath(new URL('../../packages/renderer/media-visuals.cjs', import.meta.url));
  const source = {
    cache,
    path,
    hash: 'a'.repeat(64),
    kind: 'video',
    mode: 'thumbnails',
    start: 0,
    end: 0.5,
    count: 1,
  };
  const dimensions = async (poster) => {
    const result = await dispatch({ ...source, poster }, false, entry);
    const bytes = Buffer.from(result.images[0].split(',').at(-1), 'base64');
    return execFileSync(
      ffprobe,
      ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', '-i', 'pipe:0'],
      { input: bytes, encoding: 'utf8', timeout: 6000 }
    ).trim();
  };
  assert.equal(await dimensions(false), '144x80');
  const [width, height] = (await dimensions(true)).split('x').map(Number);
  assert.equal(height, 252);
  assert.ok(Math.abs(width / height - 9 / 16) < 0.01);
});
test('分离后的峰值和波形分别测量左右声道，缓存不会交叉复用或把反相信号误判成静音', tools, async (t) => {
  const job = fixture(t, 'aevalsrc=0.25*sin(2*PI*440*t)|-0.25*sin(2*PI*440*t):s=48000:d=3')('meters');
  const cache = makeDir(t);
  const entry = fileURLToPath(new URL('../../packages/renderer/media-visuals.cjs', import.meta.url));
  const source = {
    cache,
    path: job.assets.source.path,
    hash: 'b'.repeat(64),
    kind: 'audio',
    start: 0,
    end: 2,
  };
  for (const mode of ['peak', 'waveform']) {
    const measure = async (stem) => {
      const result = await dispatch({ ...source, mode, count: mode === 'peak' ? 1 : 50, stem }, false, entry);
      return Math.max(...result.peaks);
    };
    const voice = await measure('voice'),
      background = await measure('background');
    assert.ok(background > 0.23);
    assert.ok(voice < 0.01);
  }
});
