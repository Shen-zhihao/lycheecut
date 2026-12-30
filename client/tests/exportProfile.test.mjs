// 验证桌面导出预设的精确字段、后缀和编码参数，不启动工程或媒体任务。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/packages/')) return next(name, context);
    return next(new URL('../../' + name.slice(2), import.meta.url).href, context);
  },
});
const { validateProfile, videoCodecArgs, audioCodecArgs } =
  await import('@/packages/renderer/exportProfile.cjs').finally(() => hooks.deregister());

const video = Object.freeze({
  kind: 'video',
  codec: 'h264',
  container: 'mp4',
  fps: 30,
  audio: 'aac',
  encoder: 'auto',
});
const prores = { ...video, codec: 'prores', container: 'mov', encoder: 'cpu', audio: 'pcm' };
const transparent = { ...prores, codec: 'prores4444' };
const dimensions = { width: 1920, height: 1080, threads: 3 };
const audio = { kind: 'audio', codec: 'aac' };
const subtitles = { kind: 'subtitles', format: 'srt' };
const chineseError = /[\u4e00-\u9fff]/;

// 同一选项出现多次会导致后面的参数覆盖前面的选择。
function options(args) {
  assert.ok(args.every((arg) => typeof arg === 'string'));
  const result = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    assert.ok(key.startsWith('-') && index + 1 < args.length, key);
    assert.ok(!result.has(key), key);
    result.set(key, args[index + 1]);
  }
  return result;
}

test('返回不带点的后缀，覆盖帧率、视频码率边界和音频档位', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    for (const bitrateKbps of [128, 200000]) {
      assert.equal(validateProfile({ ...video, fps, bitrateKbps }), 'mp4');
      assert.equal(validateProfile({ ...video, fps, bitrateKbps, codec: 'hevc', container: 'mov' }), 'mov');
    }
  }
  for (const audioKbps of [128, 192, 256, 320]) {
    assert.equal(validateProfile({ ...video, audioKbps }), 'mp4');
    assert.equal(validateProfile({ ...audio, bitrateKbps: audioKbps }), 'm4a');
    assert.equal(validateProfile({ ...audio, codec: 'mp3', bitrateKbps: audioKbps }), 'mp3');
  }
  assert.equal(validateProfile(prores), 'mov');
  assert.equal(validateProfile({ ...audio, codec: 'wav' }), 'wav');
  for (const format of ['srt', 'ass']) assert.equal(validateProfile({ ...subtitles, format }), format);
});

test('未知字段、缺失字段、跨类型选项和非法数值均以中文拒绝', () => {
  for (const field of Object.keys(video)) {
    const partial = { ...video };
    delete partial[field];
    assert.throws(() => validateProfile(partial), chineseError, field);
  }
  for (const invalid of [
    undefined,
    null,
    false,
    1,
    'mp4',
    [],
    {},
    Object.create(video),
    { ...video, kind: 'movie' },
    { ...video, codec: 'h265' },
    { ...video, container: 'mkv' },
    { ...video, audio: 'mp3' },
    { ...video, encoder: 'gpu' },
    { ...video, fps: '30' },
    { ...video, fps: 29.97 },
    { ...video, fps: 48 },
    { ...video, unknown: undefined },
    { ...video, targetSize: 10 },
    { ...video, audio: 'pcm' },
    { ...video, audio: 'none', audioKbps: 192 },
    { ...prores, audioKbps: 192 },
    { ...prores, container: 'mp4', audio: 'aac' },
    { ...prores, encoder: 'auto' },
    { ...prores, bitrateKbps: 1000 },
    { ...audio, codec: 'pcm' },
    { ...audio, codec: 'wav', bitrateKbps: 128 },
    { ...audio, audioKbps: 192 },
    { ...subtitles, format: 'vtt' },
    { ...subtitles, fps: 30 },
    { ...subtitles, codec: 'aac' },
  ])
    assert.throws(() => validateProfile(invalid), chineseError, JSON.stringify(invalid));
  for (const bitrateKbps of [null, undefined, false, '128', 127, 200001, 256.5, NaN, Infinity]) {
    assert.throws(() => validateProfile({ ...video, bitrateKbps }), chineseError);
  }
  for (const rate of [null, undefined, '192', 160, 192.5, 321]) {
    assert.throws(() => validateProfile({ ...video, audioKbps: rate }), chineseError);
    assert.throws(() => validateProfile({ ...audio, bitrateKbps: rate }), chineseError);
  }
});

const encoders = [
  ['h264', 'cpu', 'libx264'],
  ['h264', 'nvenc', 'h264_nvenc'],
  ['h264', 'qsv', 'h264_qsv'],
  ['h264', 'amf', 'h264_amf'],
  ['h264', 'videotoolbox', 'h264_videotoolbox'],
  ['hevc', 'cpu', 'libx265'],
  ['hevc', 'videotoolbox', 'hevc_videotoolbox'],
];

test('显式码率在所有受支持后端均生效，不夹带固定质量、容器、帧率或滤镜参数', () => {
  for (const [codec, backend, encoder] of encoders) {
    const profile = { ...video, codec, bitrateKbps: 8193, fps: 60 };
    const args = options(videoCodecArgs(profile, backend, dimensions));
    assert.equal(args.get('-c:v'), encoder);
    assert.equal(args.get('-pix_fmt'), 'yuv420p');
    assert.equal(args.get('-b:v'), '8193k');
    assert.equal(args.get('-threads'), '3');
    for (const flag of [
      '-crf',
      '-cq',
      '-global_quality',
      '-qp_i',
      '-qp_p',
      '-qp_b',
      '-r',
      '-vf',
      '-filter:v',
      '-f',
      '-movflags',
      '-c:a',
    ]) {
      assert.ok(!args.has(flag), backend + ' ' + flag);
    }
    assert.notEqual(args.get('-rc'), 'cqp');
    if (backend === 'videotoolbox') assert.equal(args.get('-allow_sw'), '0');
    if (codec === 'hevc') assert.equal(args.get('-tag:v'), 'hvc1');
  }
});

test('默认 H.264 保持原质量策略，硬件默认码率使用导出帧率，HEVC 限制线程池和帧线程', () => {
  for (const [backend, flag, value] of [
    ['cpu', '-crf', '18'],
    ['nvenc', '-cq', '19'],
    ['qsv', '-global_quality', '20'],
    ['amf', '-rc', 'cqp'],
  ])
    assert.equal(options(videoCodecArgs(video, backend, dimensions)).get(flag), value);
  for (const codec of ['h264', 'hevc']) {
    const args = options(videoCodecArgs({ ...video, codec, fps: 60 }, 'videotoolbox', dimensions));
    assert.equal(args.get('-allow_sw'), '0');
    assert.equal(args.get('-b:v'), '19907k');
  }
  const profile = { ...video, codec: 'hevc', encoder: 'cpu' };
  const args = options(videoCodecArgs(profile, 'cpu', dimensions));
  assert.equal(args.get('-tag:v'), 'hvc1');
  assert.match(args.get('-x265-params'), /(?:^|:)pools=[1-3](?:$|:)/);
  assert.match(args.get('-x265-params'), /(?:^|:)frame-threads=[1-3](?:$|:)/);
});

test('ProRes 422 HQ 固定为 10 位 profile 3，无码率控制', () => {
  const args = options(videoCodecArgs(prores, 'cpu', dimensions));
  assert.equal(args.get('-c:v'), 'prores_ks');
  assert.equal(args.get('-profile:v'), '3');
  assert.equal(args.get('-pix_fmt'), 'yuv422p10le');
  assert.equal(args.get('-threads'), '3');
  assert.ok(!args.has('-b:v') && !args.has('-crf'));
});

test('透明母版仅走 MOV 软件编码，保留 4:4:4 和 16 位 Alpha 编码选项', () => {
  assert.equal(validateProfile(transparent), 'mov');
  const args = options(videoCodecArgs(transparent, 'cpu', dimensions));
  assert.equal(args.get('-c:v'), 'prores_ks');
  assert.equal(args.get('-profile:v'), '4');
  assert.equal(args.get('-pix_fmt'), 'yuva444p10le');
  assert.equal(args.get('-alpha_bits'), '16');
  assert.equal(args.get('-threads'), '3');
  assert.ok(!args.has('-b:v') && !args.has('-crf'));
  assert.throws(() => videoCodecArgs(transparent, 'videotoolbox', dimensions), chineseError);
  for (const change of [
    { container: 'mp4', audio: 'none' },
    { encoder: 'auto' },
    { bitrateKbps: 8000 },
    { audioKbps: 192 },
    { alpha: true },
  ])
    assert.throws(() => validateProfile({ ...transparent, ...change }), chineseError);
});

test('拒绝不兼容后端和错误类型，编码工具不静默替换选择', () => {
  for (const [profile, backend] of [
    [video, 'unknown'],
    [video, 'constructor'],
    [prores, 'videotoolbox'],
    [{ ...video, encoder: 'cpu' }, 'qsv'],
    ...['nvenc', 'qsv', 'amf'].map((backend) => [{ ...video, codec: 'hevc' }, backend]),
    [audio, 'cpu'],
    [subtitles, 'cpu'],
    [{ ...video, bitrateKbps: 0 }, 'cpu'],
  ])
    assert.throws(() => videoCodecArgs(profile, backend, dimensions), chineseError);
  assert.throws(() => audioCodecArgs(subtitles), chineseError);
  assert.throws(() => audioCodecArgs({ ...audio, bitrateKbps: 333 }), chineseError);
});

test('独立音频和视频音轨使用 48kHz 双声道，PCM 为 24 位，禁用音轨只返回 -an', () => {
  assert.deepEqual(audioCodecArgs({ ...video, audio: 'none' }), ['-an']);
  for (const [profile, codec, rate] of [
    [video, 'aac', '192k'],
    [{ ...video, audioKbps: 256, bitrateKbps: 4000 }, 'aac', '256k'],
    [prores, 'pcm_s24le'],
    [transparent, 'pcm_s24le'],
    [{ ...audio, codec: 'wav' }, 'pcm_s24le'],
    [audio, 'aac', '192k'],
    [{ ...audio, bitrateKbps: 128 }, 'aac', '128k'],
    [{ ...audio, codec: 'mp3', bitrateKbps: 320 }, 'libmp3lame', '320k'],
  ]) {
    const args = options(audioCodecArgs(profile));
    assert.equal(args.get('-c:a'), codec);
    assert.equal(args.get('-ar'), '48000');
    assert.equal(args.get('-ac'), '2');
    assert.equal(args.get('-b:a'), rate);
    assert.ok(!args.has('-f') && !args.has('-c:v'));
  }
});
