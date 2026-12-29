// 仅用本地合成的非周期噪声、脉冲与静音核对 PCM 同步，不读工程或录音设备。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { syncAudio } = await import(
  new URL(import.meta.url.split('/client/tests/')[0] + '/packages/renderer/syncAudio.cjs')
);
const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
const rate = 12000;
const frame = rate / 30;

function noise(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
}

function signal(frames, seed = 57) {
  const random = noise(seed);
  return Float32Array.from(
    { length: frames * frame },
    (_, i) => random() * (0.36 + 0.24 * Math.sin(i / 961) + 0.15 * Math.cos(i / 1753))
  );
}

function fixture(context) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'cc-audiosync-wav-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  let index = 0;
  return (samples, input = 0, duration = Math.floor(samples.length / frame) - input) => {
    const file = join(dir, '合成 信号 ' + index++ + '.wav');
    const wave = Buffer.alloc(44 + samples.length * 2);
    wave.write('RIFF', 0);
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.write('WAVEfmt ', 8);
    wave.writeUInt32LE(16, 16);
    wave.writeUInt16LE(1, 20);
    wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(rate, 24);
    wave.writeUInt32LE(rate * 2, 28);
    wave.writeUInt16LE(2, 32);
    wave.writeUInt16LE(16, 34);
    wave.write('data', 36);
    wave.writeUInt32LE(wave.length - 44, 40);
    for (let i = 0; i < samples.length; i++) wave.writeInt16LE(Math.round(samples[i] * 32000), 44 + i * 2);
    writeFileSync(file, wave);
    return Object.freeze({ path: file, in: input, duration });
  };
}

test('两个剪入点分别计入，正负偏移都能直接加到参考片段的轨道起点', async (context) => {
  const file = fixture(context);
  const base = signal(240);
  const input = file(base, 15, 180);
  const target = file(base, 72, 90);
  const result = await syncAudio(ffmpeg, input, target, context.signal);
  assert.equal(result.offsetFrames, 57);
  assert.ok(result.confidence > 0.98 && result.confidence <= 1);
  assert.equal(result.matchedFrames, 90);
  const reversed = await syncAudio(ffmpeg, target, input, context.signal);
  assert.equal(reversed.offsetFrames, -57);
  assert.equal(reversed.matchedFrames, 90);
});

test('反相、音量变化、底噪、两端长静音和亚帧延迟不改变同步方向', async (context) => {
  const file = fixture(context);
  const base = signal(150);
  const input = new Float32Array(240 * frame);
  const target = new Float32Array(210 * frame);
  input.set(base, 62 * frame + 125);
  target.set(base, 20 * frame);
  const random = noise(2048);
  const noisy = target.map((value) => -0.19 * value + random() * 0.027);
  const result = await syncAudio(ffmpeg, file(input), file(noisy), context.signal);
  assert.equal(result.offsetFrames, 42);
  assert.ok(result.confidence >= 0.7 && result.confidence <= 1);
  assert.ok(result.matchedFrames >= 120 && result.matchedFrames <= 152);
});

test('只在选段内部找重叠，起止时间不同的两次录制可以部分匹配', async (context) => {
  const file = fixture(context);
  const base = signal(330);
  const reference = file(base.slice(0, 180 * frame));
  const target = file(base.slice(90 * frame));
  const result = await syncAudio(ffmpeg, reference, target, context.signal);
  assert.equal(result.offsetFrames, 90);
  assert.equal(result.matchedFrames, 90);
  const aligned = await syncAudio(ffmpeg, reference, reference, context.signal);
  assert.equal(aligned.offsetFrames, 0);
  assert.equal(aligned.matchedFrames, 180);
});

test('阻止重复内容的多个同等峰值，包括全程周期信号', async (context) => {
  const file = fixture(context);
  const piece = signal(60);
  const repeated = new Float32Array(180 * frame);
  repeated.set(piece, 10 * frame);
  repeated.set(piece, 97 * frame);
  await assert.rejects(syncAudio(ffmpeg, file(repeated), file(piece), context.signal), /^Error: ambiguous$/);
  const tone = Float32Array.from(
    { length: rate * 4 },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * 300 * i) / rate)
  );
  await assert.rejects(syncAudio(ffmpeg, file(tone), file(tone), context.signal), /^Error: ambiguous$/);
});

test('相差一帧的等强回声也是两个不同的落点，不可并成同一个峰', async (context) => {
  const file = fixture(context);
  const input = signal(150);
  const echo = input.map((value, i) => (value + (input[i - frame] ?? 0)) / 2);
  await assert.rejects(syncAudio(ffmpeg, file(input), file(echo), context.signal), /^Error: ambiguous$/);
});

test('静音、无关信号、短暂撞峰和分段错时都不能生成可应用的偏移', async (context) => {
  const file = fixture(context);
  const reference = signal(180);
  const discontinuous = new Float32Array(reference.length);
  discontinuous.set(reference.subarray(0, 110 * frame));
  discontinuous.set(reference.subarray(110 * frame, 172 * frame), 118 * frame);
  const transient = new Float32Array(reference.length);
  transient.set(signal(3), 72 * frame);
  for (const [left, right] of [
    [reference, new Float32Array(reference.length)],
    [reference, signal(180, 999)],
    [transient, transient],
    [reference, discontinuous],
  ])
    await assert.rejects(
      syncAudio(ffmpeg, file(left), file(right), context.signal),
      /^Error: (mismatch|ambiguous|short)$/
    );
});

test('拒绝非法源帧、过短或截断素材，取消分析不返回结果', async (context) => {
  const file = fixture(context);
  const reference = file(signal(120));
  for (const patch of [
    { in: -1 },
    { duration: 60.25 },
    { path: 'https://invalid.example/audio' },
    { duration: 108001 },
    { in: 108000, duration: 30 },
  ])
    await assert.rejects(
      syncAudio(ffmpeg, { ...reference, ...patch }, reference, context.signal),
      /^Error: invalid$/
    );
  await assert.rejects(
    syncAudio(ffmpeg, { ...reference, duration: 10 }, reference, context.signal),
    /^Error: short$/
  );
  await assert.rejects(
    syncAudio(ffmpeg, { ...reference, duration: 240 }, reference, context.signal),
    /^Error: short$/
  );
  const abort = new AbortController();
  const pending = syncAudio(ffmpeg, reference, reference, abort.signal);
  abort.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(syncAudio(ffmpeg, reference, reference, abort.signal), { name: 'AbortError' });
});

test('各工程帧率下恰好一秒仍完整匹配，正负整帧及单素材上限均按原帧率', async (context) => {
  const { path } = fixture(context)(signal(150));
  for (const fps of [24, 25, 30, 50, 60]) {
    const input = { path, in: 0, duration: 3 * fps };
    const target = { path, in: fps + 1, duration: fps };
    const match = await syncAudio(ffmpeg, input, target, context.signal, fps);
    assert.equal(match.offsetFrames, fps + 1);
    assert.equal(match.matchedFrames, fps);
    const backwards = await syncAudio(ffmpeg, target, input, context.signal, fps);
    assert.equal(backwards.offsetFrames, -fps - 1);
    await assert.rejects(
      syncAudio(ffmpeg, input, { ...target, duration: fps - 1 }, context.signal, fps),
      /^Error: short$/
    );
    await assert.rejects(
      syncAudio(ffmpeg, input, { ...target, in: 3599 * fps + 1 }, context.signal, fps),
      /^Error: invalid$/
    );
  }
});

test('真实容器解码以素材入点为基准，声音流缺失返回约定错误码', async (context) => {
  const file = fixture(context);
  const input = file(signal(210));
  const movie = input.path + '.mp4';
  const silent = input.path + '.mkv';
  execFileSync(
    ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=s=32x32:r=30:d=7',
      '-i',
      input.path,
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-c:v',
      'mpeg4',
      '-c:a',
      'aac',
      movie,
    ],
    { timeout: 10000 }
  );
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-i', movie, '-map', '0:v', '-c:v', 'copy', silent], {
    timeout: 10000,
  });
  const reference = { path: movie, in: 15, duration: 180 };
  const target = { ...input, in: 52, duration: 120 };
  const result = await syncAudio(ffmpeg, reference, target, context.signal);
  assert.equal(result.offsetFrames, 37);
  assert.ok(result.confidence > 0.85);
  await assert.rejects(
    syncAudio(ffmpeg, { ...reference, path: silent }, target, context.signal),
    /^Error: unsupported$/
  );
});

test('尾段切换到另一时差时不采用前面占优势的相关峰', async (context) => {
  const file = fixture(context);
  const left = signal(300);
  const right = left.slice();
  right.set(left.subarray(250 * frame, 290 * frame), 260 * frame);
  await assert.rejects(
    syncAudio(ffmpeg, file(left), file(right), context.signal),
    /^Error: (mismatch|ambiguous)$/
  );
});
