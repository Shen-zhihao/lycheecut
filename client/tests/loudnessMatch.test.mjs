// 只使用本次生成的合成信号，检验素材响度、真峰值和调整建议。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { measureClip } from '../../packages/renderer/loudnessMatch.cjs';

const ffmpeg = process.env.LIKEAI_FFMPEG ?? 'ffmpeg';

function syntheticWave(context, expression, rate = 48000) {
  const directory = mkdtempSync(join(tmpdir(), 'cc-loudness-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, '合成 信号.wav');
  execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='" + expression + "':s=" + rate + ':d=3',
      '-c:a',
      'pcm_f32le',
      path,
    ],
    { timeout: 10000 }
  );
  return path;
}

test('反相双声道不抵消，读取综合响度和真峰值而非归一化后的结果', async (context) => {
  const path = syntheticWave(context, '0.25*sin(2*PI*1000*t)|-0.25*sin(2*PI*1000*t)');
  const result = await measureClip(ffmpeg, { path, in: 0, duration: 60 }, context.signal);
  assert.ok(Math.abs(result.integrated + 12.05) < 0.15, JSON.stringify(result));
  assert.ok(Math.abs(result.truePeak + 12.04) < 0.15, JSON.stringify(result));
});

test('非整秒入点的静音区间不混入相邻采样，短片段仍可提供独立真峰值', async (context) => {
  const path = syntheticWave(context, 'if(between(n,1600,49599),0,0.8)*sin(2*PI*1000*t)');
  const silent = await measureClip(ffmpeg, { path, in: 1, duration: 30 }, context.signal);
  assert.deepEqual(silent, { integrated: null, truePeak: null });
  const short = await measureClip(ffmpeg, { path, in: 31, duration: 3 }, context.signal);
  assert.equal(short.integrated, null);
  assert.ok(Number.isFinite(short.truePeak) && short.truePeak > -7);
});

test('按工程帧率取非整秒静音段，拒绝越过单素材一小时上限的组合', async (context) => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const samples = 48000 / fps;
    const path = syntheticWave(
      context,
      `if(between(n,${samples},${48000 + samples - 1}),0,0.5)*cos(2*PI*500*t)`
    );
    const source = { path, in: 1, duration: fps };
    assert.deepEqual(await measureClip(ffmpeg, source, context.signal, fps), {
      integrated: null,
      truePeak: null,
    });
    await assert.rejects(
      measureClip(ffmpeg, { ...source, in: fps * 3599 + 1 }, context.signal, fps),
      /选段范围/
    );
  }
});

test('四分之一采样率的错相信号能检出高于采样峰值的真峰值', async (context) => {
  const wave = '0.5*sin(2*PI*12000*t+PI/4)';
  const path = syntheticWave(context, wave + '|' + wave);
  const result = await measureClip(ffmpeg, { path, in: 7, duration: 45 }, context.signal);
  // 各样点绝对值均约为 0.35355（−9.03 dBFS），波峰在样点之间。
  assert.ok(result.truePeak > -7 && result.truePeak < -4, JSON.stringify(result));
});

test('44.1 kHz 转换前按素材帧截断，只有选段外的信号不进入测量', async (context) => {
  const path = syntheticWave(context, 'if(between(n,10290,54389),0,0.7)*cos(2*PI*1000*t)', 44100);
  assert.deepEqual(await measureClip(ffmpeg, { path, in: 7, duration: 30 }, context.signal), {
    integrated: null,
    truePeak: null,
  });
});

test('拒绝非法参数和不存在的取用区间，区分取消与静音', async (context) => {
  const path = syntheticWave(context, '0');
  const source = { path, in: 0, duration: 30 };
  for (const change of [
    { path: '' },
    { in: -1 },
    { in: 0.5 },
    { duration: 0 },
    { duration: 1.5 },
    { duration: 108001 },
    { stem: 'other' },
  ]) {
    await assert.rejects(measureClip(ffmpeg, { ...source, ...change }, context.signal), /选段范围/);
  }
  await assert.rejects(measureClip(ffmpeg, { ...source, in: 90 }, context.signal), {
    code: 'MEDIA_TOOL_FAILED',
  });
  await assert.rejects(measureClip(ffmpeg, source, AbortSignal.abort()), { code: 'MEDIA_ABORTED' });
  const cancel = new AbortController();
  const pending = measureClip(ffmpeg, source, cancel.signal);
  cancel.abort();
  await assert.rejects(pending, { code: 'MEDIA_ABORTED' });
});

test('同一素材分别测量中置声部与背景声部，保留反相信号的背景能量', async (context) => {
  const path = syntheticWave(context, '0.2*sin(2*PI*1000*t)|-0.2*sin(2*PI*1000*t)');
  const source = { path, in: 15, duration: 60 };
  const voice = await measureClip(ffmpeg, { ...source, stem: 'voice' }, context.signal);
  const background = await measureClip(ffmpeg, { ...source, stem: 'background' }, context.signal);
  assert.ok(voice.integrated === null || voice.integrated < -40, JSON.stringify(voice));
  assert.ok(Math.abs(background.integrated + 14) < 0.2, JSON.stringify(background));
  assert.ok(Math.abs(background.truePeak + 14) < 0.2, JSON.stringify(background));
});

test('44.1、48 和 96 kHz 的非整秒出点都不包含出点处的强信号', async (context) => {
  for (const rate of [44100, 48000, 96000]) {
    const frame = rate / 30;
    const expression = 'if(between(n,' + 7 * frame + ',' + (24 * frame - 1) + '),0,0.75)*cos(2*PI*500*t)';
    const path = syntheticWave(context, expression, rate);
    const result = await measureClip(ffmpeg, { path, in: 7, duration: 17 }, context.signal);
    assert.deepEqual(result, { integrated: null, truePeak: null }, '采样率 ' + rate);
    const fromOut = await measureClip(ffmpeg, { path, in: 24, duration: 30 }, context.signal);
    assert.ok(Number.isFinite(fromOut.integrated) && fromOut.truePeak > -7);
  }
});
