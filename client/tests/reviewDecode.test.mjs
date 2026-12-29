// 无界面预览在完整解码时复用同一份画面和声音证据，只提供有限的时间范围。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import review from '../../packages/renderer/wholeReview.cjs';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
test('MCP 渲染后只解码一次，并与后续独立核验得到的黑场和完整解码信息一致', async (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'lyc-review-check-'));
  const before = {
    LIKEAI_WORK_DIR: process.env.LIKEAI_WORK_DIR,
    LIKEAI_MEDIA_CACHE_DIR: process.env.LIKEAI_MEDIA_CACHE_DIR,
  };
  t.after(() => {
    for (const [key, old] of Object.entries(before))
      if (old) process.env[key] = old;
      else delete process.env[key];
    rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, { LIKEAI_WORK_DIR: dir, LIKEAI_MEDIA_CACHE_DIR: join(dir, 'cache') });
  const file = join(dir, 'test.mp4');
  execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=black:s=160x90:r=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=stereo:d=2',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    file,
  ]);
  const wrapped = t.mock.method(review, 'measureMovie');
  const { execute } = await import('../../packages/renderer/headlessEdit.cjs');
  const timeline = {
    ...emptyTimeline(),
    width: 160,
    height: 90,
    clips: [
      {
        id: 'one',
        track: 'v1',
        asset: 'main',
        in: 0,
        start: 0,
        duration: 60,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      },
    ],
  };
  const source = {
    timeline,
    subtitles: false,
    assets: { main: { path: file, kind: 'video', duration: 2, has_audio: true } },
  };
  const preview = await execute({ action: 'render_preview', source, args: {} }, t.signal);
  assert.ok(preview.visual.items.some((row) => row.kind === 'black_frames'));
  assert.doesNotMatch(JSON.stringify(preview), /levels|deltas|signals|image|\\.mp4/);
  assert.equal(wrapped.mock.callCount(), 1);
  const verified = await execute(
    { action: 'verify_export', source, args: { movie: join(dir, 'movie.mp4'), digest: preview.digest } },
    t.signal
  );
  assert.equal(wrapped.mock.callCount(), 2);
  assert.equal(verified.frames, preview.frames);
  assert.ok(verified.quality.issues.some((row) => row.kind === 'black_frames'));
});
