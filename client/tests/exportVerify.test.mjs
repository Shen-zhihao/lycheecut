// 用本机生成的短片与音频验证独立导出规格、完整解码及失败清理。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyEncodedFile } from '../../packages/renderer/exportVerify.cjs';

const video = { kind: 'video', codec: 'h264', container: 'mp4', fps: 24, audio: 'aac', encoder: 'cpu' };
const options = { profile: video, width: 96, height: 64, frames: 1, sourceFrames: 1 };
const picture = (fps, frames) => [
  '-f',
  'lavfi',
  '-i',
  'testsrc2=s=96x64:r=' + fps + ',trim=end_frame=' + frames,
];
const sound = (samples, rate = 48000) => [
  '-f',
  'lavfi',
  '-i',
  'sine=r=' + rate + ',atrim=end_sample=' + samples,
];
const h264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
const aac = ['-c:a', 'aac', '-ac', '2', '-b:a', '192k'];

async function fixture(run) {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'lychee-verify-样本 '));
  try {
    const encode = (name, args) => {
      const file = join(work, name);
      execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args, file], {
        cwd: work,
        stdio: 'pipe',
        timeout: 15000,
      });
      return file;
    };
    await run(encode, work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test('单帧选区独立核对 24 fps 视频与原始 1600 个 AAC 采样，报告探测和完整解码', () =>
  fixture(async (encode) => {
    const file = encode('短片.mp4', [...picture(24, 1), ...sound(1600), ...h264, ...aac]);
    const events = [];
    assert.deepEqual(await verifyEncodedFile(file, { ...options, report: (event) => events.push(event) }), {
      verifiedFrames: 1,
      audioSamples: 1600,
    });
    assert.deepEqual([...new Set(events.map((event) => event.stage))], ['verify-probe', 'verify-decode']);
    assert.ok(events.some((event) => event.stage === 'verify-decode' && event.percent > 0));
    for (const change of [
      { width: 98 },
      { height: 66 },
      { frames: 2 },
      { sourceFrames: 2 },
      ...[{ fps: 25 }, { codec: 'hevc' }, { container: 'mov' }, { audio: 'none' }, { audioKbps: 64 }].map(
        (patch) => ({ profile: { ...video, ...patch } })
      ),
    ]) {
      await assert.rejects(verifyEncodedFile(file, { ...options, ...change }));
    }
  }));

test('H.264 和 AAC 并行解码时两路统计各自连续，不混写或丢计', () =>
  fixture(async (encode) => {
    const file = encode('dual.mp4', [...picture(24, 240), ...sound(480000), ...h264, ...aac]);
    assert.deepEqual(await verifyEncodedFile(file, { ...options, frames: 240, sourceFrames: 300 }), {
      verifiedFrames: 240,
      audioSamples: 480000,
    });
  }));

test('HEVC 必须为 hvc1 且无声导出不能出现音轨，422 母版须为 HQ 10 位与所选 24 位 PCM', () =>
  fixture(async (encode) => {
    const hevc = { ...video, codec: 'hevc', fps: 60, audio: 'none' };
    const hevcOptions = { ...options, profile: hevc, frames: 2 };
    const videoArgs = [
      ...picture(60, 2),
      '-c:v',
      'libx265',
      '-x265-params',
      'pools=none:frame-threads=1:log-level=error',
    ];
    const file = encode('hevc.mp4', [...videoArgs, '-tag:v', 'hvc1']);
    assert.deepEqual(await verifyEncodedFile(file, hevcOptions), { verifiedFrames: 2, audioSamples: null });
    await assert.rejects(
      verifyEncodedFile(encode('hev1.mp4', [...videoArgs, '-tag:v', 'hev1']), hevcOptions)
    );
    await assert.rejects(verifyEncodedFile(file, { ...hevcOptions, profile: { ...hevc, audio: 'aac' } }));
    const prores = { ...video, container: 'mov', codec: 'prores', fps: 25, audio: 'pcm' };
    const proresOptions = { ...options, profile: prores, frames: 2, sourceFrames: 2 };
    const mov = (name, level, codec) =>
      encode(name, [
        ...picture(25, 2),
        ...sound(3200),
        '-c:v',
        'prores_ks',
        '-profile:v',
        level,
        '-pix_fmt',
        'yuv422p10le',
        '-ac',
        '2',
        '-c:a',
        codec,
      ]);
    assert.deepEqual(await verifyEncodedFile(mov('hq.mov', '3', 'pcm_s24le'), proresOptions), {
      verifiedFrames: 2,
      audioSamples: 3200,
    });
    await assert.rejects(verifyEncodedFile(mov('standard.mov', '2', 'pcm_s24le'), proresOptions));
    await assert.rejects(verifyEncodedFile(mov('16bit.mov', '3', 'pcm_s16le'), proresOptions));
  }));

test('4444 核验要求真实 Alpha 平面，拒绝同标签无 Alpha、XQ、422 HQ 和中途丢失 Alpha', () =>
  fixture(async (encode, work) => {
    const profile = { ...video, container: 'mov', codec: 'prores4444', fps: 30, audio: 'none' };
    const spec = { ...options, profile, frames: 2, sourceFrames: 2 };
    const mov = (name, level, alpha) =>
      encode(name, [
        '-f',
        'lavfi',
        '-i',
        'color=red@0.5:s=96x64:r=30,format=rgba,trim=end_frame=2',
        '-c:v',
        'prores_ks',
        '-profile:v',
        level,
        '-pix_fmt',
        level === '3' ? 'yuv422p10le' : 'yuva444p10le',
        '-alpha_bits',
        alpha,
      ]);
    const file = mov('alpha.mov', '4', '16');
    const noAlpha = mov('no-alpha.mov', '4', '0');
    assert.deepEqual(await verifyEncodedFile(file, spec), { verifiedFrames: 2, audioSamples: null });
    await assert.rejects(verifyEncodedFile(file, { ...spec, profile: { ...profile, codec: 'prores' } }));
    for (const invalid of [noAlpha, mov('hq.mov', '3', '0'), mov('xq.mov', '5', '16')]) {
      await assert.rejects(verifyEncodedFile(invalid, spec), /编码、色深或画幅/);
    }
    writeFileSync(join(work, 'files.txt'), 'file alpha.mov\nfile no-alpha.mov\n');
    const mixed = encode('mixed.mov', ['-f', 'concat', '-i', 'files.txt', '-c', 'copy']);
    for (const collectQuality of [true, false]) {
      const stages = [];
      await assert.rejects(
        verifyEncodedFile(mixed, {
          ...spec,
          frames: 4,
          sourceFrames: 4,
          collectQuality,
          report: ({ stage }) => stages.push(stage),
        })
      );
      assert.ok(stages.includes('verify-decode'));
    }
  }));

test('4444 允许全不透明画面，真实黑场仍进入质检报告', () =>
  fixture(async (encode) => {
    const file = encode('black.mov', [
      '-f',
      'lavfi',
      '-i',
      'color=black:s=96x64:r=30:d=1,format=rgba',
      '-c:v',
      'prores_ks',
      '-profile:v',
      '4',
      '-pix_fmt',
      'yuva444p10le',
    ]);
    const result = await verifyEncodedFile(file, {
      ...options,
      frames: 30,
      sourceFrames: 30,
      collectQuality: true,
      profile: { ...video, container: 'mov', codec: 'prores4444', fps: 30, audio: 'none' },
    });
    assert.equal(result.verifiedFrames, 30);
    assert.ok(result.signals.issues.some((issue) => issue.kind === 'black_frames'));
  }));

test('独立 WAV、MP3、M4A 核对极短片与非整音频包长度，不把编码延迟算进选区', () =>
  fixture(async (encode) => {
    for (const [codec, ext, encoder] of [
      ['wav', 'wav', 'pcm_s24le'],
      ['mp3', 'mp3', 'libmp3lame'],
      ['aac', 'm4a', 'aac'],
    ]) {
      for (const sourceFrames of [1, 17]) {
        const samples = sourceFrames * 1600;
        const file = encode(sourceFrames + '.' + ext, [
          ...sound(samples),
          '-ac',
          '2',
          '-c:a',
          encoder,
          ...(codec === 'wav' ? [] : ['-b:a', '192k']),
        ]);
        const spec = { profile: { kind: 'audio', codec }, sourceFrames };
        assert.deepEqual(await verifyEncodedFile(file, spec), { verifiedFrames: 0, audioSamples: samples });
        await assert.rejects(verifyEncodedFile(file, { ...spec, sourceFrames: sourceFrames + 1 }));
      }
    }
  }));

test('拒绝错误采样、声道、容器伪装、额外轨道及错误像素格式', () =>
  fixture(async (encode) => {
    const spec = { profile: { kind: 'audio', codec: 'wav' }, sourceFrames: 1 };
    for (const [name, samples, rate, channels] of [
      ['short', 1599, 48000, 2],
      ['mono', 1600, 48000, 1],
      ['rate', 1470, 44100, 2],
    ]) {
      const file = encode(name + '.wav', [
        ...sound(samples, rate),
        '-ac',
        String(channels),
        '-c:a',
        'pcm_s24le',
      ]);
      await assert.rejects(verifyEncodedFile(file, spec));
    }
    const renamed = encode('fake.mp4', [...picture(24, 1), ...sound(1600), ...h264, ...aac, '-f', 'mov']);
    const extra = encode('extra.mp4', [
      ...picture(24, 1),
      ...sound(1600),
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '1:a',
      ...h264,
      ...aac,
    ]);
    const wrong = encode('444.mp4', [
      ...picture(24, 1),
      ...sound(1600),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv444p',
      ...aac,
    ]);
    for (const file of [renamed, extra, wrong]) await assert.rejects(verifyEncodedFile(file, options));
    await assert.rejects(
      verifyEncodedFile(extra, { profile: { kind: 'subtitles', format: 'ass' }, sourceFrames: 1 })
    );
  }));

test('探测取消或文件损坏时保留原文件，错误不携带素材路径', () =>
  fixture(async (_, work) => {
    const file = join(work, 'invalid.mp4');
    writeFileSync(file, 'invalid');
    const controller = new AbortController();
    await assert.rejects(
      verifyEncodedFile(file, { ...options, signal: controller.signal, report: () => controller.abort() }),
      { code: 'MEDIA_ABORTED' }
    );
    await assert.rejects(
      verifyEncodedFile(file, options),
      (error) => error.code === 'MEDIA_TOOL_FAILED' && !JSON.stringify(error).includes(file)
    );
    assert.equal(readFileSync(file, 'utf8'), 'invalid');
  }));

test('解码中止或中段画面被破坏时不返回成功，不改动文件和工作目录', () =>
  fixture(async (encode, work) => {
    const file = encode('data.mp4', [...picture(50, 50), ...h264, '-g', '10', '-movflags', '+faststart']);
    const spec = { ...options, profile: { ...video, fps: 50, audio: 'none' }, frames: 50, sourceFrames: 30 };
    const controller = new AbortController();
    await assert.rejects(
      verifyEncodedFile(file, {
        ...spec,
        signal: controller.signal,
        report: ({ stage, percent }) => {
          if (stage === 'verify-decode' && percent > 0) controller.abort();
        },
      }),
      { code: 'MEDIA_ABORTED' }
    );
    const data = readFileSync(file);
    const middle = Math.floor((data.indexOf('mdat') + data.length) / 2);
    data.fill(0, middle, middle + 1000);
    writeFileSync(file, data);
    const events = [];
    await assert.rejects(verifyEncodedFile(file, { ...spec, report: ({ stage }) => events.push(stage) }));
    assert.ok(events.includes('verify-decode'));
    assert.deepEqual(readFileSync(file), data);
    assert.deepEqual(readdirSync(work), ['data.mp4']);
  }));
