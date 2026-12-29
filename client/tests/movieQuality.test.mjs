// 只针对实际输出的成片做汇总，不能把帧信号或时间线正文带进历史和外部协议。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTimeline } from '../../packages/renderer/timeline-run.cjs';

function fixture(t) {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'lychee-quality-'));
  const prev = process.env.LIKEAI_MEDIA_CACHE_DIR;
  process.env.LIKEAI_MEDIA_CACHE_DIR = join(work, 'cache');
  t.after(() => {
    if (prev === undefined) delete process.env.LIKEAI_MEDIA_CACHE_DIR;
    else process.env.LIKEAI_MEDIA_CACHE_DIR = prev;
    rmSync(work, { recursive: true, force: true });
  });
  const file = join(work, 'private.mp4');
  execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=240x144:r=30:d=5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=640:sample_rate=48000:duration=5',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    '-ac',
    '2',
    file,
  ]);
  const job = {
    schema_version: 1,
    kind: 'timeline',
    timeline: {
      version: 1,
      width: 240,
      height: 144,
      fps: 30,
      tracks: [{ id: 'private', kind: 'video' }],
      clips: [
        {
          id: 'a',
          asset: 'main',
          track: 'private',
          in: 0,
          start: 0,
          duration: 150,
          fade_in: 0,
          fade_out: 0,
          volume_db: 0,
        },
      ],
    },
    assets: { main: { kind: 'video', path: file } },
    editing: { captions: [{ start: 1, end: 2, text: '私密台词' }] },
    subtitles: false,
  };
  return async (name, delivery) => {
    let receipt;
    await runTimeline(
      { ...structuredClone(job), delivery, output: { path: join(work, name) } },
      {
        preview: false,
        workDir: work,
        signal: AbortSignal.timeout(30000),
        emit: (type, data) => {
          if (type === 'result') receipt = data;
        },
      }
    );
    return receipt;
  };
}
test('成片黑场报告绑定整片、缓存、选区与变帧率，音频和纯字幕不误报视频质检', async (t) => {
  const render = fixture(t);
  const first = await render('full.mp4');
  assert.ok(first.quality);
  assert.equal(first.quality.frames, 150);
  assert.equal(first.quality.offset, 0);
  assert.ok(first.quality.score < 100);
  assert.ok(first.quality.issues.some((row) => row.kind === 'black_frames' && row.startFrame === 0));
  assert.doesNotMatch(JSON.stringify(first.quality), /levels|private|私密台词|path/);
  assert.deepEqual((await render('copy.mp4')).quality, first.quality);
  const range = { width: 240, height: 144, start: 30, end: 120, x: 0.5, y: 0.5 };
  const part = await render('part.mp4', range);
  assert.equal(part.quality.offset, 30);
  assert.equal(part.quality.frames, 90);
  const custom = await render('custom.mov', {
    ...range,
    profile: { kind: 'video', codec: 'h264', audio: 'none', container: 'mov', encoder: 'cpu', fps: 25 },
  });
  assert.equal(custom.quality.frames, 75);
  assert.equal(custom.quality.fps, 25);
  assert.equal(custom.quality.offset, 30);
  assert.ok(custom.quality.issues.every((row) => row.endFrame <= 75));
  assert.ok(!custom.quality.checks.includes('audio'));
  assert.equal(
    (await render('only.wav', { ...range, profile: { kind: 'audio', codec: 'wav' } })).quality,
    undefined
  );
  assert.equal(
    (await render('only.srt', { ...range, profile: { kind: 'subtitles', format: 'srt' } })).quality,
    undefined
  );
});
test('汇总仅统计不重叠疑点，分数有界、同一时码稳定、问题过多有截断标记', async () => {
  const { summarize } = await import('../../packages/renderer/movieQuality.cjs');
  const row = { kind: 'audio_peak', severity: 'warning', startFrame: 0, endFrame: 2 };
  const summary = (issues) => summarize({ frames: 1200, fps: 30, offset: 0, checks: ['audio'], issues });
  assert.equal(summary([]).score, 100);
  assert.deepEqual(summary([row, row]), summary([row]));
  assert.equal(summary([row, { ...row, startFrame: 1, endFrame: 5 }]).issues.length, 1);
  const many = Array.from({ length: 65 }, (_, i) => ({ ...row, startFrame: 10 * i, endFrame: 10 * i + 2 }));
  const bounded = summary(many);
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.issues.length, 40);
  assert.ok(bounded.score >= 0);
  assert.throws(() => summary([{ ...row, endFrame: 1201 }]));
});

test('长片汇总保留后段风险，前八项和前四十项都优先于普通静态画面', async () => {
  const { summarize } = await import('../../packages/renderer/movieQuality.cjs');
  const stills = Array.from({ length: 40 }, (_, index) => ({
    kind: 'static_picture',
    startFrame: index * 90,
    endFrame: index * 90 + 60,
    severity: 'review',
  }));
  const later = [
    { kind: 'caption_overlap', startFrame: 3800, endFrame: 3810, severity: 'review' },
    { kind: 'black_frames', startFrame: 3900, endFrame: 3905, severity: 'warning' },
    { kind: 'audio_drop', startFrame: 3950, endFrame: 3952, severity: 'review' },
  ];
  const report = summarize({
    frames: 4000,
    fps: 30,
    offset: 0,
    checks: ['picture', 'captions', 'audio'],
    issues: [...stills, ...later],
  });
  assert.equal(report.truncated, true);
  assert.equal(report.issues.length, 40);
  assert.deepEqual(report.issues.slice(0, 3), [later[1], later[0], later[2]]);
  assert.equal(report.score, 61);
});

test('不同页面首尾相接仍保留独立的长冻结位置，优先于短静态样本', async () => {
  const { summarize } = await import('../../packages/renderer/movieQuality.cjs');
  const page = { kind: 'static_picture', startFrame: 0, endFrame: 90, severity: 'review' };
  const frozen = { ...page, startFrame: 90, endFrame: 1290 };
  const report = summarize({
    frames: 1290,
    fps: 30,
    offset: 0,
    checks: ['picture'],
    issues: [page, frozen, frozen],
  });
  assert.deepEqual(report.issues, [frozen, page]);
});
