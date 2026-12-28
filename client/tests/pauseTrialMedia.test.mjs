// 通过桌面同一 CLI 渲染和解码短片，检查首刀、双向保护、保留原片和临时文件清理。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { mltRuntime } from '../../packages/renderer/media-encoding.cjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = path.join(root, 'packages/renderer/cli.cjs');
const binary = name => {
  const local = path.join(root, 'client/build/resources/bin', name + (process.platform === 'win32' ? '.exe' : ''));
  return existsSync(local) ? local : name;
};
const ffmpeg = process.env.LIKEAI_FFMPEG || binary('ffmpeg');
const ffprobe = process.env.LIKEAI_FFPROBE || binary('ffprobe');
let unavailable;
try {
  mltRuntime();
  for (const tool of [ffmpeg, ffprobe]) execFileSync(tool, ['-version'], { stdio: 'ignore' });
} catch (error) {
  if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1') throw error;
  unavailable = '需要本机 MLT、FFmpeg 和 FFprobe';
}

for (const [scenario, tail, head, expected, cuts] of [
  ['字幕边缘留白', 0.55, 2.7, 'ready', [[36, 60, 72, 'clear', 'clear']]],
  ['左侧没有可核对的原声', 0, 2.2, 'preserved', [[36, 60, 72, 'unknown', 'clear']]],
  ['干净停顿', 1, 2.2, 'ready', [[36, 60, 72, 'clear', 'clear']]],
  ['保留尾音', 1.32, 2.2, 'ready', [[36, 60, 72, 'clipped', 'clear'], [42, 60, 78, 'clear', 'clear']]],
  ['保留下句起音', 1, 1.88, 'ready', [[36, 60, 72, 'clear', 'clipped'], [36, 54, 78, 'clear', 'clear']]],
  ['尾音过长', 1.57, 2.2, 'preserved', [[36, 60, 72, 'clipped', 'clear'], [42, 60, 78, 'clipped', 'clear']]],
]) {
  test('桌面试剪 · ' + scenario, { skip: unavailable }, () => {
    const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'pause-qa-'));
    try {
      const media = path.join(dir, 'source.mp4');
      execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=3.2',
        '-f', 'lavfi', '-i', 'aevalsrc=exprs=0.22*sin(440*2*PI*t)*lt(t\\,' + tail + ')+0.2*sin(880*2*PI*t)*gte(t\\,' + head + '):s=48000:d=3.2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', media]);
      const before = readFileSync(media);
      const job = {
        schema_version: 1, kind: 'pause-trial', reviewed: true,
        scope: { start: 30, end: 66, fps: 30, keepFrames: 12 },
        timeline: {
          ...emptyTimeline(), width: 320, height: 180, clips: [
            { id: 'one', track: 'v1', asset: 'main', start: 0, duration: 96, in: 0, fade_in: 0, fade_out: 0, volume_db: 0 },
          ]
        },
        assets: { main: { kind: 'video', path: media, duration: 3.2, has_audio: true } },
        editing: normalizeEditing({ captions: [{ start: 0, end: 1, text: '前句内容' }, { start: 2.2, end: 3.2, text: '后句内容' }] }),
      };
      const file = path.join(dir, 'job.json');
      writeFileSync(file, JSON.stringify(job));
      const work = path.join(dir, 'work');
      const stdout = execFileSync(process.execPath, [cli, '--job', file], {
        timeout: 90000, input: '', encoding: 'utf8',
        env: { ...process.env, LIKEAI_FFMPEG: ffmpeg, LIKEAI_FFPROBE: ffprobe, LIKEAI_WORK_DIR: work, LIKEAI_MEDIA_CACHE_DIR: path.join(dir, 'cache') },
      });
      assert.ok(!stdout.includes(dir) && !stdout.includes('句内容'));
      const events = stdout.trim().split('\n').map(line => JSON.parse(line));
      assert.ok(events.every(event => ['progress', 'pause-trial'].includes(event.type)));
      const result = events.at(-1);
      assert.equal(result.type, 'pause-trial');
      assert.equal(result.status, expected);
      assert.deepEqual(result.attempts.map(row => [row.cut.start, row.cut.end, row.frames, row.tail, row.head]), cuts);
      for (const row of result.attempts) {
        assert.ok(Math.abs(row.frames * 1600 - row.audioSamples) <= 1920);
        assert.equal(row.captions, 'clear');
        assert.equal(row.music, 'absent');
      }
      assert.deepEqual(readFileSync(media), before);
      assert.deepEqual(readdirSync(work), []);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
