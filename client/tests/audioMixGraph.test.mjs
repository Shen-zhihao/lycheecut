// 仅用本地生成的双声道正弦、脉冲和静音验证分轨、电平与成片的同一混音图。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildAudioGraph, makeRender, requiresEffects } from '../../packages/renderer/clipRender.cjs';
import { reverseMedia } from '../../packages/renderer/reverseMedia.cjs';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';

const track = { id: 'main', kind: 'video', muted: false, hidden: false };
const clip = {
  id: 'one',
  track: 'main',
  asset: 'fixture',
  start: 0,
  in: 0,
  duration: 60,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
const base = { version: 1, width: 64, height: 48, fps: 30, tracks: [track], clips: [clip] };
const stereo = '0.4*sin(2*PI*440*t)|0.2*sin(2*PI*750*t)';
const processor = { compressor: { thresholdDb: -30, ratio: 8 }, deEss: 65, reverb: 35, limiterDb: -15 };

function fixture(context, signal = stereo) {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'cc-strip-'));
  context.after(() => rmSync(work, { recursive: true, force: true }));
  function ffmpeg(args) {
    const result = spawnSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', args, {
      cwd: work,
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr.toString().slice(-1500));
  }
  const path = join(work, 'stereo.mkv');
  ffmpeg([
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=s=64x48:r=30:d=3',
    '-f',
    'lavfi',
    '-i',
    `aevalsrc='${signal}':s=48000:d=3`,
    '-c:v',
    'ffv1',
    '-c:a',
    'pcm_f32le',
    path,
  ]);
  const assets = { fixture: { kind: 'video', path, duration: 3 } };
  const probes = new Map([['fixture', [{ codec_type: 'video' }, { codec_type: 'audio' }]]]);
  let sequence = 0;
  function render(timeline, options = {}) {
    const duration = Math.max(...timeline.clips.map((item) => item.start + item.duration)) / 30;
    const map = createTimeMap(options.automation, duration);
    const total = Math.round(map.duration * 30);
    const job = { timeline, assets };
    const { inputs, graph, outputs } = buildAudioGraph(job, probes, map, total, { work, ...options });
    assert.ok(Array.isArray(graph) && graph.every((item) => typeof item === 'string'));
    assert.ok(outputs.every((output) => /^\[[\w]+\]$/.test(output.label)));
    assert.deepEqual(inputs.slice(0, 6), [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-filter_complex_threads',
      '2',
    ]);
    if (!options.meters)
      assert.deepEqual(
        outputs.map(({ id }) => id),
        [options.trackId ?? null]
      );
    const prefix = 'mix-' + ++sequence;
    const files = outputs.map((_, index) => join(work, prefix + '-' + index + '.raw'));
    const targets = outputs.flatMap(({ label }, index) => {
      if (options.peaks) {
        graph.push(
          label +
            'asetnsamples=n=2400:p=1,astats=metadata=1:reset=1:measure_perchannel=Peak_level:measure_overall=none,' +
            'ametadata=mode=print:file=' +
            prefix +
            '-' +
            index +
            '.txt,atrim=end_sample=' +
            total * 1600 +
            '[meter' +
            index +
            ']'
        );
        label = '[meter' + index + ']';
      }
      return ['-map', label, '-f', 'f32le', files[index]];
    });
    if (options.movie) {
      const args = makeRender(job, probes, map, total, { work, prepared: options.prepared })(
        0,
        join(work, 'movie.mp4')
      );
      // 在有损编码前比较逐个采样，仍执行完整的音画滤镜图。
      ffmpeg([...args.slice(0, args.indexOf('-map')), '-map', '[video]', '-f', 'null', '-', ...targets]);
    } else if (options.wave) {
      const output = join(work, prefix + '.wav');
      ffmpeg([
        ...inputs,
        '-filter_complex',
        graph.join(';'),
        '-map',
        outputs[0].label,
        '-c:a',
        'pcm_s24le',
        '-rf64',
        'auto',
        '-f',
        'wav',
        output,
      ]);
      const probe = spawnSync(
        process.env.LIKEAI_FFPROBE || 'ffprobe',
        [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_name,duration_ts,time_base,sample_rate,channels',
          '-of',
          'json',
          output,
        ],
        { cwd: work, timeout: 5000, encoding: 'utf8' }
      );
      assert.equal(probe.status, 0, probe.stderr);
      const { streams } = JSON.parse(probe.stdout);
      assert.deepEqual(streams, [
        {
          codec_name: 'pcm_s24le',
          sample_rate: '48000',
          channels: 2,
          time_base: '1/48000',
          duration_ts: total * 1600,
        },
      ]);
      ffmpeg(['-nostdin', '-v', 'error', '-i', output, '-f', 'f32le', files[0]]);
    } else ffmpeg([...inputs, '-filter_complex', graph.join(';'), ...targets]);
    return new Map(
      outputs.map(({ id }, index) => {
        const buffer = readFileSync(files[index]);
        const samples = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4);
        assert.equal(samples.length, 2 * total * 1600);
        assert.ok(samples.every(Number.isFinite));
        if (options.peaks) {
          const text = readFileSync(join(work, prefix + '-' + index + '.txt'), 'utf8');
          const peaks = [...text.matchAll(/Peak_level=([^\s]+)/g)].map(([, db]) =>
            db === '-inf' ? 0 : 10 ** (Number(db) / 20)
          );
          assert.equal(peaks.length, Math.ceil((total * 20) / 30) * 2);
          for (const [position, measured] of peaks.entries()) {
            const start = Math.floor(position / 2) / 20;
            const actual = peak(samples, position % 2, start, Math.min(start + 0.05, total / 30));
            assert.ok(Math.abs(measured - actual) < 0.00001);
          }
        }
        return [id, samples];
      })
    );
  }
  // 使用较大的探测尺寸降低分块帧数，以小画面通过正式倒放预处理路径。
  render.prepare = (timeline) =>
    reverseMedia(
      { timeline, assets },
      new Map([['fixture', [{ codec_type: 'video', width: 1920, height: 1080 }, { codec_type: 'audio' }]]]),
      work,
      AbortSignal.timeout(15000)
    );
  return render;
}

function peak(samples, channel = 0, start = 0, end = samples.length / 96000) {
  let maximum = 0;
  for (let i = Math.round(48000 * start); i < Math.round(48000 * end); i++) {
    maximum = Math.max(maximum, Math.abs(samples[2 * i + channel]));
  }
  return maximum;
}

function compare(actual, expected, tolerance = 1e-6) {
  assert.equal(actual.length, expected.length);
  let difference = 0;
  for (let i = 0; i < actual.length; i++)
    difference = Math.max(difference, Math.abs(actual[i] - expected[i]));
  assert.ok(difference <= tolerance, '最大采样误差 ' + difference);
}

test('主总线独立于轨道增益触发 FFmpeg，控制范围在滤镜插值前检查', (context) => {
  const render = fixture(context);
  assert.equal(requiresEffects(base), false);
  for (const change of [
    { pan: -100 },
    { compressor: processor.compressor },
    { limiterDb: 0 },
    { deEss: 1 },
    { reverb: 50 },
    { bypass: true },
  ]) {
    assert.ok(requiresEffects({ ...base, tracks: [{ ...track, ...change }] }));
    assert.ok(requiresEffects({ ...base, tracks: [{ ...track, gainDb: 0 }], master: change }));
  }
  assert.ok(requiresEffects({ ...base, master: { muted: true } }));
  assert.ok(requiresEffects({ ...base, clips: [{ ...clip, stem: 'voice' }] }));
  for (const change of [
    { pan: 101 },
    { gainDb: '5' },
    { deEss: NaN },
    { reverb: -1 },
    { limiterDb: -19 },
    { compressor: { ratio: 22, thresholdDb: -30 } },
    { compressor: { ratio: 3, thresholdDb: -49 } },
  ]) {
    assert.throws(() => render({ ...base, master: change }), /混音/);
    assert.throws(() => render({ ...base, tracks: [{ ...track, ...change }] }), /混音/);
  }
});

test('合成立体声在声像两端保留对应声道，推子后电平与分轨完全一致，主输出另计', (context) => {
  const render = fixture(context);
  const timeline = { ...base, tracks: [{ ...track, gainDb: -6, pan: -50 }], master: { pan: 100, gainDb: 6 } };
  const meters = render(timeline, { meters: true, peaks: true });
  assert.deepEqual([...meters.keys()], ['main', null]);
  const main = meters.get('main'),
    master = meters.get(null);
  assert.ok(Math.abs(peak(main) - 0.4 * 10 ** (-6 / 20)) < 0.00001);
  assert.ok(Math.abs(peak(main, 1) - 0.1 * 10 ** (-6 / 20)) < 0.00001);
  assert.equal(peak(master), 0);
  assert.ok(Math.abs(peak(master, 1) - 0.1) < 0.00001);
  compare(render(timeline, { trackId: 'main' }).get('main'), main);
  compare(render(timeline).get(null), master);
  compare(render(timeline, { movie: true }).get(null), master);
  const left = render({ ...base, tracks: [{ ...track, pan: -100 }] }, { trackId: 'main' }).get('main');
  assert.equal(peak(left, 1), 0);
  assert.ok(Math.abs(peak(left) - 0.4) < 0.00001);
  context.diagnostic(
    '轨道左右峰值 ' +
      peak(main).toFixed(6) +
      ' / ' +
      peak(main, 1).toFixed(6) +
      '，主输出 ' +
      peak(master).toFixed(6) +
      ' / ' +
      peak(master, 1).toFixed(6)
  );
});

test('每个声道条都能压缩、限幅，旁路保留推子和声像，主防削波始终生效', (context) => {
  const render = fixture(context);
  for (const master of [false, true]) {
    const output = (settings) =>
      master
        ? render({ ...base, master: settings }).get(null)
        : render({ ...base, tracks: [{ ...track, ...settings }] }, { trackId: 'main' }).get('main');
    const compressed = output({ compressor: processor.compressor });
    assert.ok(peak(compressed, 0, 0.3, 0.7) < 0.1);
    const limited = peak(output({ limiterDb: -18 }));
    assert.ok(Math.abs(limited - 10 ** (-18 / 20)) < 0.0001, '限幅峰值 ' + limited);
    const fader = { gainDb: -3, pan: 60 };
    compare(output({ ...processor, ...fader, bypass: true }), output(fader));
  }
  const hot = render(
    { ...base, tracks: [{ ...track, gainDb: 12 }], master: { bypass: true, limiterDb: -18 } },
    { meters: true, peaks: true }
  );
  assert.ok(peak(hot.get('main')) > 1.5);
  assert.ok(Math.abs(peak(hot.get(null)) - 0.98) < 0.0001);
});

test('齿音处理衰减高频，混响跨越片段尾部且不改变直达声的位置和工程总时长', (context) => {
  const bands = fixture(context, '0.2*sin(2*PI*300*t)|0.2*sin(2*PI*8500*t)');
  const pulse = fixture(context, '0.5*eq(n,1200)|0.25*eq(n,1200)');
  for (const master of [false, true]) {
    const timeline = (settings) =>
      master ? { ...base, master: settings } : { ...base, tracks: [{ ...track, ...settings }] };
    const result = bands(timeline({ deEss: 90 })).get(null);
    assert.ok(peak(result, 0, 0.4, 0.8) > 0.19);
    assert.ok(peak(result, 1, 0.4, 0.8) < 0.1);
    const input = {
      ...timeline({ reverb: 100 }),
      clips: [
        { ...clip, duration: 1 },
        { ...clip, id: 'off', start: 1, duration: 59, disabled: true },
      ],
    };
    const wet = pulse(input, { meters: true });
    const mixed = wet.get(null);
    assert.ok(Math.abs(mixed[2 * 1200] - 0.5) < 0.00001);
    assert.ok(peak(mixed, 0, 0.04, 0.08) > 0.08);
    assert.ok(peak(mixed, 0, 0.2, 0.4) > 0.0001);
    assert.ok(peak(mixed, 0, 1, 2) < 0.00001);
    compare(pulse(input).get(null), mixed);
    compare(pulse(input, { movie: true }).get(null), mixed);
    if (master) assert.equal(peak(wet.get('main'), 0, 0.04, 0.1), 0);
  }
});

test('指定轨导出仍受其他轨闪避且不混入触发声，兼容旧片段压低和互相指定', (context) => {
  const render = fixture(context);
  const bed = { ...track, id: 'bed', kind: 'audio', duckUnder: 'main', duckDb: 12 };
  const input = {
    ...base,
    tracks: [track, bed],
    master: { muted: true },
    clips: [
      { ...clip, start: 15, duration: 25 },
      { ...clip, id: 'music', track: bed.id, detachedFrom: 'gone', effects: { duck: 9 } },
    ],
  };
  for (const tracks of [
    input.tracks,
    [track, { ...bed, duckUnder: undefined, duckDb: undefined }],
    [{ ...track, duckUnder: 'bed', duckDb: 6 }, bed],
  ]) {
    const timeline = { ...input, tracks };
    const result = render(timeline, { meters: true });
    const sound = render(timeline, { trackId: 'bed' }).get('bed');
    compare(sound, result.get('bed'));
    assert.equal(peak(result.get(null)), 0);
    const change = 20 * Math.log10(peak(sound, 0, 0.1, 0.4) / peak(sound, 0, 0.8, 1.1));
    assert.ok(tracks[1].duckUnder ? Math.abs(change - 12) < 0.05 : change > 3, '实际压低 ' + change + ' dB');
    assert.ok(peak(sound, 0, 1.95, 2) > 0.38);
  }
});

test('实际 24 位 WAV 分轨、主输出与每秒 20 个窗口电平共用混音，尾窗不延长导出', (context) => {
  const render = fixture(context);
  const timeline = {
    ...base,
    tracks: [
      { ...track, gainDb: -6, pan: -60, reverb: 33 },
      { ...track, id: 'bed', kind: 'audio', duckUnder: 'main', duckDb: 18, limiterDb: -8 },
    ],
    master: { gainDb: -1, compressor: { thresholdDb: -24, ratio: 3 }, limiterDb: -6 },
    clips: [
      { ...clip, start: 15, duration: 20 },
      { ...clip, id: 'two', track: 'bed', duration: 61, detachedFrom: 'removed' },
    ],
  };
  // 窗口补齐只限电平测量，24 位文件和原始 PCM 保留最后的 1600 个采样。
  const meters = render(timeline, { meters: true, peaks: true });
  assert.deepEqual([...meters.keys()], ['main', 'bed', null]);
  for (const id of meters.keys())
    compare(render(timeline, { wave: true, trackId: id }).get(id), meters.get(id));
  compare(render(timeline, { movie: true }).get(null), meters.get(null));
});

test('禁用、静音、独奏排除与空轨不生成分轨，主静音保留各有声轨电平', (context) => {
  const render = fixture(context);
  for (const timeline of [
    { ...base, clips: [{ ...clip, audioMuted: true }] },
    { ...base, clips: [{ ...clip, disabled: true }] },
    { ...base, clips: [{ ...clip, audioDetached: true }] },
    { ...base, tracks: [{ ...track, muted: true }] },
    { ...base, tracks: [track, { ...track, id: 'empty', solo: true }] },
  ]) {
    const result = render(timeline, { meters: true });
    assert.deepEqual([...result.keys()], [null]);
    assert.equal(peak(result.get(null)), 0);
    assert.throws(() => render(timeline, { trackId: 'main' }), { code: 'silent' });
  }
  const withEmpty = { ...base, tracks: [track, { ...track, id: 'empty' }] };
  assert.throws(() => render(withEmpty, { trackId: 'empty' }), { code: 'silent' });
  const muted = render({ ...base, master: { muted: true, bypass: true } }, { meters: true });
  assert.equal(peak(muted.get(null)), 0);
  assert.ok(peak(muted.get('main')) > 0.3);
});

test('八轨共用触发信号，九路电平保持轨道顺序和相同采样数', (context) => {
  const render = fixture(context);
  const tracks = Array.from({ length: 8 }, (_, index) => ({
    ...track,
    id: 'lane_' + index,
    kind: index ? 'audio' : 'video',
    gainDb: -index,
    pan: index === 0 ? -100 : index === 7 ? 100 : 0,
    ...(index > 0 && index < 7 && { duckUnder: 'lane_0', duckDb: 6 + index }),
    ...(index % 2 && { reverb: 25, limiterDb: -6 }),
  }));
  const clips = tracks.map(({ id }, index) => ({
    ...clip,
    id: 'take_' + index,
    track: id,
    start: index,
    duration: 60 - index,
    ...(index && { detachedFrom: 'removed_' + index }),
    ...(index === 7 && { effects: { duck: 6 } }),
  }));
  const timeline = { ...base, tracks, clips, master: { gainDb: -3, limiterDb: -4 } };
  const channels = render(timeline, { meters: true, peaks: true });
  assert.deepEqual([...channels.keys()], [...tracks.map((item) => item.id), null]);
  assert.equal(peak(channels.get('lane_0'), 1), 0);
  assert.equal(peak(channels.get('lane_7'), 0), 0);
  compare(render(timeline, { trackId: 'lane_5' }).get('lane_5'), channels.get('lane_5'));
  compare(render(timeline, { movie: true }).get(null), channels.get(null));
});

test('音频导出、电平与成片共用素材入点、变速、关键帧、淡变及整轨处理', (context) => {
  const render = fixture(context);
  const timeline = {
    ...base,
    tracks: [{ ...track, ...processor, gainDb: 3, pan: 30 }],
    master: { ...processor, gainDb: -3 },
    clips: [
      {
        ...clip,
        sourceDuration: 48,
        in: 9,
        start: 6,
        duration: 54,
        fade_in: 3,
        fade_out: 8,
        effects: {
          ramp: 'slowMiddle',
          reverse: true,
          voice: true,
          bass: 2,
          keyframeOffset: 5,
          keyframes: {
            volume: [
              { frame: 5, value: -20, curve: 'bezier' },
              { frame: 46, value: 0 },
            ],
          },
        },
      },
    ],
  };
  const options = {
    automation: {
      version: 1,
      points: [
        { at: 0, gain: 0.8, speed: 0.9 },
        { at: 1, gain: 1.1, speed: 1.4 },
      ],
    },
  };
  const meters = render(timeline, { ...options, meters: true });
  compare(render(timeline, { ...options, trackId: 'main' }).get('main'), meters.get('main'));
  compare(render(timeline, options).get(null), meters.get(null));
  compare(render(timeline, { ...options, movie: true }).get(null), meters.get(null));
  assert.ok(peak(meters.get('main'), 0, 0, 0.15) < 0.00001);
  assert.ok(peak(meters.get('main'), 0, 0.7, 1) > 0.01);
});

test('原素材正序裁出后先分离再倒放，两个声部可重混且分轨不互相泄漏', (context) => {
  const render = fixture(
    context,
    '0.2*sin(2*PI*550*t)+0.1*sin(2*PI*740*t)|0.2*sin(2*PI*550*t)-0.1*sin(2*PI*740*t)'
  );
  const voice = {
    ...clip,
    in: 6,
    sourceDuration: 60,
    duration: 40,
    keepPitch: false,
    effects: { reverse: true },
  };
  const original = render({ ...base, clips: [voice] }).get(null);
  const pair = {
    ...base,
    tracks: [track, { ...track, id: 'side', kind: 'audio' }],
    clips: [
      { ...voice, stem: 'voice', stemPair: 'pair' },
      { ...voice, id: 'other', track: 'side', detachedFrom: 'removed', stem: 'background', stemPair: 'pair' },
    ],
  };
  const meters = render(pair, { meters: true });
  assert.ok(peak(meters.get('main')) > 0.06);
  assert.ok(peak(meters.get('side')) > 0.05);
  compare(meters.get(null), original, 0.00001);
  compare(render(pair, { movie: true }).get(null), meters.get(null));
  compare(render(pair, { trackId: 'side' }).get('side'), meters.get('side'));
});

test('分离经过窗口延迟补偿后才倒放，同一裁剪区的左右采样逐个反向对齐', (context) => {
  const render = fixture(context, '0.35*t*sin(2*PI*480*t)|0.3*t*sin(2*PI*480*t)');
  const source = { ...clip, stem: 'voice', in: 7, duration: 31 };
  const forward = render({ ...base, clips: [source] }, { trackId: 'main' }).get('main');
  const backward = render(
    { ...base, clips: [{ ...source, effects: { reverse: true } }] },
    { trackId: 'main' }
  ).get('main');
  const reversed = new Float32Array(forward.length);
  for (let n = 0; n < forward.length; n += 2) {
    reversed[n] = forward[forward.length - n - 2];
    reversed[n + 1] = forward[forward.length - n - 1];
  }
  compare(backward, reversed);
});

test('长倒放分块可共用，声部只从正序输入分离，后续音轨的输入编号不漂移', async (context) => {
  const render = fixture(context, '0.3*t*sin(2*PI*530*t)|0.2*t*sin(2*PI*530*t)');
  const timeline = {
    ...base,
    tracks: [track, { ...track, id: 'layer' }],
    clips: [
      { ...clip, in: 11, effects: { reverse: true } },
      { ...clip, id: 'next', track: 'layer', volume_db: -18 },
    ],
  };
  const prepared = await render.prepare(timeline);
  assert.ok(prepared.has(clip.id));
  compare(render(timeline, { movie: true, prepared }).get(null), render(timeline, { prepared }).get(null));
  const stem = { ...timeline, clips: [{ ...timeline.clips[0], stem: 'voice' }, timeline.clips[1]] };
  compare(render(stem, { movie: true, prepared }).get(null), render(stem).get(null));
});
