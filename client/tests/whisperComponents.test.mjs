// 两档模型的下载、校验、复用和卸载。只使用本次进程里的短测试数据，禁止下载真实模型。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  existsSync,
  realpathSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WHISPER_MODEL,
  MEDIUM_MODEL,
  ensureWhisperModel,
  manageWhisper,
  selectedModel,
} from '../../packages/renderer/whisper-model.cjs';

function fixture(context) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'lycheecut-asr-test-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const data = new Map();
  for (const spec of [WHISPER_MODEL, MEDIUM_MODEL]) {
    const bytes = Buffer.from('synthetic ' + spec.name);
    data.set(spec.url, bytes);
    const original = { ...spec };
    context.after(() => Object.assign(spec, original));
    spec.bytes = bytes.length;
    spec.sha256 = createHash('sha256').update(bytes).digest('hex');
  }
  const calls = [];
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.ok(data.has(url));
    calls.push(url);
    return new Response(data.get(url));
  });
  return { root, folder: join(root, 'whisper'), calls, data };
}

test('选择模型只保存偏好，首次转写下载所选文件，断网重用，不下载另一档', async (context) => {
  const { root, folder, calls } = fixture(context);
  const items = await manageWhisper(root, 'list');
  assert.deepEqual(
    items.map((row) => row.state),
    ['missing', 'missing']
  );
  assert.equal(items[0].selected, true);
  assert.equal(existsSync(folder), false);
  const chosen = await manageWhisper(root, 'select', 'whisper-medium');
  assert.equal(chosen[1].selected, true);
  assert.deepEqual(calls, []);
  const progress = [];
  const path = await ensureWhisperModel(root, new AbortController().signal, (e) => progress.push(e.percent));
  assert.equal(path, join(folder, MEDIUM_MODEL.name));
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 100);
  assert.deepEqual(calls, [MEDIUM_MODEL.url]);
  assert.equal(existsSync(join(folder, WHISPER_MODEL.name)), false);
  assert.equal(await ensureWhisperModel(root), path);
  assert.equal(calls.length, 1);
  assert.equal((await manageWhisper(root, 'list'))[1].state, 'ready');
});

test('损坏文件可修复，卸载当前档回到已安装的另一档，保留其他文件和文稿', async (context) => {
  const { root, folder, calls } = fixture(context);
  await manageWhisper(root, 'install', 'whisper-medium');
  await manageWhisper(root, 'install', 'whisper-small');
  const small = join(folder, WHISPER_MODEL.name);
  writeFileSync(small, Buffer.alloc(WHISPER_MODEL.bytes));
  assert.equal((await manageWhisper(root, 'list'))[0].state, 'damaged');
  await manageWhisper(root, 'install', 'whisper-small');
  assert.equal(calls.length, 3);
  const keep = join(folder, 'private.json');
  writeFileSync(keep, 'keep');
  await manageWhisper(root, 'remove', 'whisper-small');
  assert.equal(selectedModel(root), 'whisper-medium');
  assert.equal(existsSync(small), false);
  assert.ok(existsSync(join(folder, MEDIUM_MODEL.name)));
  await manageWhisper(root, 'remove', 'whisper-medium');
  assert.equal(selectedModel(root), 'whisper-small');
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
  assert.equal(calls.length, 3);
});

test('损坏、下载中断和取消均不会发布残缺权重，旧文件保持不变', async (context) => {
  const { root, folder, data } = fixture(context);
  mkdirSync(folder);
  const file = join(folder, WHISPER_MODEL.name);
  writeFileSync(file, 'previous');
  data.set(WHISPER_MODEL.url, Buffer.alloc(WHISPER_MODEL.bytes));
  await assert.rejects(ensureWhisperModel(root), /integrity/);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(ensureWhisperModel(root, abort.signal), { name: 'AbortError' });
  context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(ensureWhisperModel(root), /download/);
  const cancelled = new AbortController();
  context.mock.method(globalThis, 'fetch', async () => new Response(Buffer.from('part')));
  await assert.rejects(
    ensureWhisperModel(root, cancelled.signal, ({ percent }) => {
      if (percent > 0) cancelled.abort();
    }),
    { name: 'AbortError' }
  );
  assert.deepEqual(readdirSync(folder), [WHISPER_MODEL.name]);
  assert.equal(readFileSync(file, 'utf8'), 'previous');
});

test('拒绝未知模型、文件路径和链接，不能下载或移除外部文件', async (context) => {
  const { root, folder, calls } = fixture(context);
  await assert.rejects(manageWhisper(root, 'install', '../unknown'), /manifest/);
  await assert.rejects(manageWhisper(root, 'remove', 'chromium'), /manifest/);
  await assert.rejects(manageWhisper(root, 'select', 'bad'), /manifest/);
  mkdirSync(folder);
  const file = join(root, 'another.bin');
  writeFileSync(file, 'protected');
  if (process.platform !== 'win32') {
    symlinkSync(file, join(folder, MEDIUM_MODEL.name));
    await assert.rejects(manageWhisper(root, 'remove', 'whisper-medium'), /storage/);
    await assert.rejects(manageWhisper(root, 'install', 'whisper-medium'), /storage/);
  }
  assert.equal(readFileSync(file, 'utf8'), 'protected');
  assert.equal(calls.length, 0);
});
