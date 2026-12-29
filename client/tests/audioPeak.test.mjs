// 用实际音频检查母片选段的采样峰值，静音和非法范围不能产生无效增益。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const { samplePeak, validate } = createRequire(import.meta.url)('../../packages/renderer/media-visuals.cjs');
const ffmpeg = process.env.LIKEAI_FFMPEG ?? 'ffmpeg';
test('峰值请求只接受有音频的单个区间', () => {
  const args = { kind: 'video', hash: 'a'.repeat(64), mode: 'peak', count: 1, start: 1, end: 3 };
  assert.equal(validate(args), args);
  for (const values of [{ count: 2 }, { kind: 'image' }, { start: 3 }, { end: 3603 }]) {
    assert.throws(() => validate({ ...args, ...values }));
  }
});
test(
  '不把双声道相消误判为静音，不越过片段边界',
  { skip: !!spawnSync(ffmpeg, ['-version']).error },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'menu-peak-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'test.wav');
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0.25*sin(2*PI*220*t)|-0.25*sin(2*PI*220*t):s=48000:d=1',
      '-af',
      'apad=pad_dur=1',
      path,
    ]);
    const signal = AbortSignal.timeout(5000);
    const level = await samplePeak(ffmpeg, { path, start: 0, end: 1 }, signal);
    assert.ok(Math.abs(level - 0.25) < 0.001);
    assert.equal(await samplePeak(ffmpeg, { path, start: 1.1, end: 1.9 }, signal), 0);
  }
);
