// 只用内存合成的双声道脉冲、正弦测试信号和噪声验证真实 FFmpeg 分离图。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';

const { voiceInput } = createRequire(import.meta.url)(
  join(dirname(dirname(import.meta.dirname)), 'packages/renderer/voiceIsolation.cjs')
);
const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
const media = { skip: !!spawnSync(ffmpeg, ['-version']).error };
const rate = 48000;

function stereo(samples, sample) {
  const signal = new Float32Array(samples * 2);
  for (let i = 0; i < samples; i++) signal.set(sample(i), i * 2);
  return signal;
}

function render(signal, graph, output) {
  const result = spawnSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'f32le',
      '-ar',
      String(rate),
      '-ac',
      '2',
      '-i',
      'pipe:0',
      '-filter_complex_threads',
      '1',
      '-filter_complex',
      graph.join(';'),
      '-map',
      output,
      '-f',
      'f32le',
      'pipe:1',
    ],
    { input: Buffer.from(signal.buffer), timeout: 10000, maxBuffer: 4 * 1024 * 1024 }
  );
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.stdout.length, signal.byteLength);
  return new Float32Array(result.stdout.buffer, result.stdout.byteOffset, signal.length);
}

function stems(signal) {
  const run = (part) => {
    const graph = [];
    const output = voiceInput(graph, '[0:a:0]', 7, part);
    return render(signal, graph, output);
  };
  const voice = run('voice');
  const background = run('background');
  let error = 0;
  for (let i = 0; i < signal.length; i++) {
    error = Math.max(error, Math.abs(voice[i] + background[i] - signal[i]));
  }
  assert.ok(error < 2e-6, '重混误差 ' + error);
  return { voice, background, error };
}

const rms = (signal) => Math.sqrt(signal.reduce((sum, value) => sum + value * value, 0) / signal.length);
const probe = (i, frequency) => 0.3 * Math.sin((2 * Math.PI * i * frequency) / rate);

test('同一频段的居中、单边、反相信号被分到不同声部，居中低频保留在背景', media, () => {
  for (const right of [1, 0, -1]) {
    const signal = stereo(24013, (i) => [probe(i, 513), right * probe(i, 513)]);
    const { voice, background } = stems(signal);
    if (right === 1) {
      assert.ok(rms(voice) > 0.8 * rms(signal));
      assert.ok(rms(background) < 0.2 * rms(signal));
    } else {
      assert.ok(rms(voice) < 0.02 * rms(signal));
      assert.ok(rms(background) > 0.95 * rms(signal));
    }
  }
  for (const frequency of [25, 15000]) {
    const signal = stereo(24013, (i) => [probe(i, frequency), probe(i, frequency)]);
    assert.ok(rms(stems(signal).voice) < 0.1 * rms(signal));
  }
});

test('首尾和非整块脉冲不漏采样，滤镜延迟补偿到输入位置，两声道等长', media, () => {
  for (const [length, at] of [
    [1, 0],
    [1600, 0],
    [1600, 1599],
    [12800, 6384],
    [48763, 48762],
  ]) {
    const { voice } = stems(stereo(length, (i) => (i === at ? [1, 1] : [0, 0])));
    let peak = 0;
    for (let i = 0; i < length; i++) {
      if (Math.abs(voice[2 * i]) > Math.abs(voice[2 * peak])) peak = i;
      assert.equal(voice[2 * i], voice[2 * i + 1]);
    }
    assert.equal(peak, at);
    assert.ok(Math.abs(voice[2 * peak]) > 0.1);
  }
});

test('同一选段中居中分量和侧向分量同时存在时，提取居中分量并保留背景立体声', media, () => {
  const mid = stereo(48000, (i) => [probe(i, 513), probe(i, 513)]);
  const side = stereo(48000, (i) => [probe(i, 1379), -probe(i, 1379)]);
  const mixed = mid.map((value, index) => value + side[index]);
  const { voice, background } = stems(mixed);
  const voiceError = rms(voice.map((value, index) => value - mid[index])) / rms(mid);
  const backgroundError = rms(background.map((value, index) => value - side[index])) / rms(side);
  assert.ok(voiceError < 0.25, '居中分量误差 ' + voiceError);
  assert.ok(backgroundError < 0.25, '侧向分量误差 ' + backgroundError);
});

test('双声道随机信号和静音可重混，两张子图使用相同编号也不会重名', media, (t) => {
  let state = 12345;
  function noise() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296 - 0.5;
  }
  const sample = stereo(48003, () => [noise(), noise()]);
  const { error } = stems(sample);
  t.diagnostic('双声道重混最大采样误差 ' + error);
  const silent = stems(stereo(4097, () => [0, 0]));
  assert.equal(rms(silent.voice), 0);
  assert.equal(rms(silent.background), 0);
  const graph = ['[0:a:0]asplit=2[one][two]'];
  const voice = voiceInput(graph, '[one]', 3, 'voice');
  const background = voiceInput(graph, '[two]', 3, 'background');
  graph.push(voice + background + 'amix=inputs=2:normalize=0:duration=longest[combined]');
  const both = render(sample, graph, '[combined]');
  assert.ok(both.every((value, index) => Math.abs(value - sample[index]) < 2e-6));
});

test('无效声部、标签和索引不会写入图', () => {
  const graph = [];
  for (const args of [
    ['[raw]', 0, 'unknown'],
    ['raw', 0, 'voice'],
    ['[raw]', -1, 'background'],
  ])
    assert.throws(() => voiceInput(graph, ...args));
  assert.deepEqual(graph, []);
});
