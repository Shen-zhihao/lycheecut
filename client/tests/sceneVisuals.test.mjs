// 用合成视频经真实素材预览进程验证跨帧率的选段、取消和场景时码。
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const worker = join(dirname(dirname(import.meta.dirname)), 'packages/renderer/media-visuals.cjs');
const { validate } = createRequire(import.meta.url)(worker);
const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
const request = { kind: 'video', mode: 'scenes', count: 1, hash: 'a'.repeat(64), start: 0, end: 2 };

test('场景检测只接受有界且对齐到工程帧的视频区间，保留峰值和波形请求', () => {
  assert.equal(validate(request), request);
  assert.equal(validate({ ...request, start: 12724 / 30, end: 30724 / 30 }).mode, 'scenes');
  for (const bad of [
    { kind: 'audio' },
    { kind: 'image' },
    { count: 2 },
    { start: -1 },
    { end: 601 },
    { start: 0.01 },
    { end: 0.09 },
    { end: 1 / 30 },
    { end: Infinity },
    { start: 1e10, end: 1e10 + 1 },
  ])
    assert.throws(() => validate({ ...request, ...bad }));
  assert.equal(validate({ ...request, mode: 'peak', kind: 'audio' }).mode, 'peak');
  assert.equal(validate({ ...request, mode: 'waveform', count: 512 }).count, 512);
});

async function analyze(path, cache, first, last, cancel = false) {
  const child = spawn(process.execPath, [worker], { timeout: 10000, stdio: ['pipe', 'pipe', 'ignore'] });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (text) => {
    output += text;
  });
  const done = once(child, 'close');
  try {
    const job = { ...request, path, cache, start: first / 30, end: last / 30 };
    child.stdin.write(JSON.stringify(job) + '\n' + (cancel ? '{"cancel":true}\n' : ''));
    const [code] = await done;
    if (code !== 0) throw Error('素材分析未完成');
    const result = JSON.parse(output);
    assert.equal(result.mode, 'scenes');
    return result.sceneFrames;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await done;
    }
  }
}

test(
  '24 fps 三色硬切返回素材绝对帧，左右边界不串帧，少解码和取消不返回成功',
  {
    skip: !!spawnSync(ffmpeg, ['-version']).error,
  },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'cc-scene-cuts-video-'));
    try {
      const path = join(directory, '合成片段.mp4');
      const cache = join(directory, 'cache');
      execFileSync(
        ffmpeg,
        [
          '-v',
          'error',
          '-nostdin',
          ...['red', 'green', 'blue'].flatMap((color) => [
            '-f',
            'lavfi',
            '-i',
            `color=${color}:d=1:r=24:s=160x90`,
          ]),
          '-filter_complex',
          '[0][1][2]concat=n=3:v=1:a=0',
          '-threads',
          '1',
          '-c:v',
          'mpeg4',
          path,
        ],
        { timeout: 10000 }
      );
      assert.deepEqual(await analyze(path, cache, 7, 83), [30, 60]);
      assert.deepEqual(await analyze(path, cache, 29, 31), [30]);
      assert.deepEqual(await analyze(path, cache, 30, 60), []);
      assert.deepEqual(await analyze(path, cache, 31, 61), [60]);
      assert.deepEqual(await analyze(path, cache, 60, 90), []);
      await assert.rejects(analyze(path, cache, 61, 95), /未完成/);
      await assert.rejects(analyze(path, cache, 0, 90, true), /未完成/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
);

test(
  '实际 FFmpeg 跨 60 秒分块的第一帧硬切只生成一个剪点，确认后素材末帧不变',
  {
    skip: !!spawnSync(ffmpeg, ['-version']).error,
  },
  async () => {
    const hooks = registerHooks({
      resolve(name, context, next) {
        if (!name.startsWith('@/')) return next(name, context);
        const source = new URL(import.meta.url.split('/tests/')[0] + '/src/');
        return { shortCircuit: true, url: new URL(name.slice(2) + '/index.ts', source).href };
      },
    });
    try {
      const { emptyTimeline } = await import('@/domain/timeline');
      const { sceneSource, analyzeScenes, applyScenes } = await import(
        '@/pages/smartEdit/components/SceneCuts/lib/sceneAnalysis'
      );
      const directory = mkdtempSync(join(tmpdir(), 'cc-scene-cuts-seam-'));
      try {
        const path = join(directory, 'seam.mp4');
        execFileSync(
          ffmpeg,
          [
            '-nostdin',
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'color=black:s=96x54:r=30:d=61',
            '-vf',
            "drawbox=color=white:t=fill:enable='gte(n,1805)'",
            '-threads',
            '1',
            '-c:v',
            'mpeg4',
            path,
          ],
          { timeout: 10000 }
        );
        const clip = {
          id: 'shot',
          track: 'v1',
          start: 13,
          in: 5,
          duration: 1801,
          asset: 'video',
          volume_db: 0,
          fade_in: 0,
          fade_out: 0,
        };
        const timeline = { ...emptyTimeline(), clips: [clip] };
        const writes = [];
        const app = {
          timeline,
          timelineActive: true,
          timelineBook: { activeId: 'main' },
          editorProject: { generation: 1 },
          editorRevision: 'current',
          assets: { video: { kind: 'video', asset_id: 'synthetic.mp4', path, duration: 61 } },
          editing: { automation: { points: [] } },
          setTimeline(next) {
            writes.push(typeof next === 'function' ? next(timeline) : next);
          },
        };
        const review = await analyzeScenes(
          sceneSource(app, clip, false),
          async (request) => ({
            mode: request.mode,
            sceneFrames: await analyze(
              path,
              join(directory, 'cache'),
              Math.round(request.start * 30),
              Math.round(request.end * 30)
            ),
          }),
          new AbortController().signal
        );
        assert.deepEqual(review.frames, [1813]);
        assert.equal(writes.length, 0);
        assert.equal(applyScenes(app, clip, false, review, new Set(review.frames)), '');
        assert.equal(writes.length, 1);
        assert.deepEqual(
          writes[0].clips.map((item) => [item.start, item.in, item.duration]),
          [
            [13, 5, 1800],
            [1813, 1805, 1],
          ]
        );
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    } finally {
      hooks.deregister();
    }
  }
);
