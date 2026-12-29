// 用真正的 CLI 和独立字幕小样检查两个后台槽、前台互斥及等待时取消。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../packages/renderer/cli.cjs', import.meta.url));

function fixture(run) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'lychee-runner-队列 '));
  try {
    const cache = join(root, 'media-prepared');
    mkdirSync(cache);
    const image = join(root, 'still.ppm');
    writeFileSync(image, 'P3\n1 1\n255\n0 0 0\n');
    const hold = (name) =>
      writeFileSync(join(cache, name), JSON.stringify({ pid: process.pid, created: Date.now() }), {
        flag: 'wx',
      });
    let index = 0;
    function render(slot, { background = true, cancel = false, kind = 'timeline', preview = false } = {}) {
      const task = join(root, 'task-' + ++index);
      mkdirSync(task);
      const job = join(task, 'job.json');
      const output = join(root, '成片 ' + index + '.srt');
      writeFileSync(
        job,
        JSON.stringify({
          schema_version: 1,
          kind,
          output: { path: output },
          assets: { still: { kind: 'image', path: image } },
          timeline: {
            version: 1,
            width: 96,
            height: 64,
            fps: 30,
            tracks: [{ id: 'v', kind: 'video' }],
            clips: [
              {
                id: 'c',
                asset: 'still',
                track: 'v',
                in: 0,
                start: 0,
                duration: 30,
                fade_in: 0,
                fade_out: 0,
                volume_db: 0,
              },
            ],
          },
          editing: { captions: [{ start: 0, end: 1, text: '队列样本' }] },
          delivery: {
            width: 96,
            height: 64,
            x: 0.5,
            y: 0.5,
            start: 0,
            end: 30,
            profile: { kind: 'subtitles', format: 'srt' },
          },
        })
      );
      const result = spawnSync(
        process.execPath,
        [
          cli,
          '--job',
          job,
          ...(background ? ['--background-export'] : []),
          ...(preview ? ['--preview'] : []),
        ],
        {
          cwd: task,
          encoding: 'utf8',
          timeout: 5000,
          killSignal: 'SIGKILL',
          input: cancel ? '{"type":"cancel"}\n' : '',
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            HOME: task,
            TEMP: task,
            TMP: task,
            TMPDIR: task,
            LIKEAI_WORK_DIR: join(task, 'work'),
            LIKEAI_MEDIA_CACHE_DIR: cache,
            LIKEAI_EXPORT_QUEUE_SLOT: slot,
          },
        }
      );
      if (result.error) throw result.error;
      const events = result.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      return { code: result.status, events, last: events.at(-1), output };
    }
    run({ cache, hold, render });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('前台锁和另一后台槽已占用时，指定槽仍能独立发布真实回执并释放自己的锁', () => {
  for (const slot of [0, 1])
    fixture(({ cache, hold, render }) => {
      hold('heavy.lock');
      hold('heavy-export-' + (1 - slot) + '.lock');
      const initial = readdirSync(cache);
      const { code, last, output } = render(String(slot));
      assert.equal(code, 0, JSON.stringify(last));
      assert.equal(last.type, 'result');
      assert.equal(last.output_path, output);
      const bytes = readFileSync(output);
      assert.equal(last.bytes, bytes.length);
      assert.equal(last.verifiedSha256, createHash('sha256').update(bytes).digest('hex'));
      assert.deepEqual(readdirSync(cache), initial);
    });
});

test('同槽等待可取消，继承槽位环境的前台和普通媒体任务仍等待前台锁', () => {
  fixture(({ cache, hold, render }) => {
    hold('heavy-export-0.lock');
    const same = render('0', { cancel: true });
    assert.equal(same.code, 2);
    assert.equal(same.events[0].stage, 'waiting-media');
    assert.equal(same.last.type, 'cancelled');
    hold('heavy.lock');
    for (const kind of ['timeline', 'pause-trial']) {
      const foreground = render('1', { kind, background: false, cancel: true });
      assert.equal(foreground.events[0].stage, 'waiting-media');
      assert.equal(foreground.last.type, 'cancelled');
    }
    assert.deepEqual(readdirSync(cache).sort(), ['heavy-export-0.lock', 'heavy.lock']);
  });
});

test('后台入口拒绝越界槽号、预览和其他媒体任务', () => {
  fixture(({ cache, render }) => {
    for (const slot of [undefined, '', '00', '2', '../x']) assert.equal(render(slot).last.type, 'error');
    assert.equal(render('0', { preview: true }).last.type, 'error');
    assert.equal(render('1', { kind: 'pause-trial' }).last.type, 'error');
    assert.deepEqual(readdirSync(cache), []);
  });
});
