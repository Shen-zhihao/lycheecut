// 在一次性目录内模拟可选资源，校验按需下载、损坏保护和卸载边界。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  realpathSync,
  readdirSync,
  mkdirSync,
  symlinkSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { run } from '../../packages/renderer/components.cjs';

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'lycheecut-components-'));
  const current = process.env.LYCHEECUT_COMPONENT_DIR;
  process.env.LYCHEECUT_COMPONENT_DIR = root;
  t.after(() => {
    if (current) process.env.LYCHEECUT_COMPONENT_DIR = current;
    else delete process.env.LYCHEECUT_COMPONENT_DIR;
    rmSync(root, { recursive: true, force: true });
  });
  const entries = ['chromium', 'mono', 'emoji'].map((id) => {
    const sha256 = createHash('sha256').update(id).digest('hex');
    return {
      id,
      version: 'v1',
      sha256,
      usedBy: id === 'mono' ? ['talking-card', 'terminal-launch'] : ['talking-card'],
      files: [{ path: id + '.ttf', bytes: id.length, sha256 }],
      downloadBytes: id.length,
    };
  });
  const calls = [];
  function manage(
    action,
    id,
    mode,
    fetchFile = (item, file) => {
      calls.push(item.id);
      writeFileSync(file, item.id);
    }
  ) {
    return run({ optional_components: entries }, action, id, mode, fetchFile);
  }
  return { root, manage, calls };
}
test('普通模板预览不下载，模板按需取字体，离线复用并仅卸载指定组件', (t) => {
  const { root, manage, calls } = fixture(t);
  assert.equal(manage('list').filter((row) => row.state === 'missing').length, 3);
  manage('prepare', 'pip-lineart', 'preview');
  assert.deepEqual(calls, []);
  manage('prepare', 'terminal-launch', 'preview');
  assert.deepEqual(calls, ['mono']);
  manage('prepare', 'talking-card', 'preview');
  assert.deepEqual(calls, ['mono', 'emoji']);
  manage('prepare', 'talking-card', 'preview', () => assert.fail('已安装的字体不应联网'));
  assert.equal(manage('remove', 'mono')[1].state, 'missing');
  assert.equal(readFileSync(join(root, 'emoji', 'emoji.ttf'), 'utf8'), 'emoji');
  assert.equal(manage('remove', 'mono')[1].state, 'missing');
  assert.throws(() => manage('remove', '../emoji'));
});
test('下载中断、篡改、检查和修复不残留临时目录，不删除原资源', (t) => {
  const { root, manage } = fixture(t);
  assert.throws(
    () =>
      manage('prepare', 'talking-card', 'export', () => {
        throw Error('offline');
      }),
    /offline/
  );
  assert.deepEqual(readdirSync(root), []);
  manage('install', 'mono');
  const file = join(root, 'mono', 'mono.ttf');
  writeFileSync(file, 'oops');
  assert.equal(manage('list')[1].state, 'damaged');
  assert.throws(
    () => manage('install', 'mono', null, (_, target) => writeFileSync(target, 'fake')),
    /download/
  );
  assert.equal(readFileSync(file, 'utf8'), 'oops');
  assert.deepEqual(readdirSync(root), ['mono']);
  assert.equal(manage('install', 'mono')[1].state, 'ready');
  assert.equal(readFileSync(file, 'utf8'), 'mono');
});
test('不跟随链接，不接管没有组件标记的目录', { skip: process.platform === 'win32' }, (t) => {
  const { root, manage } = fixture(t);
  const foreign = join(root, 'emoji');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'keep'), 'keep');
  symlinkSync(foreign, join(root, 'mono'));
  for (const id of ['emoji', 'mono']) {
    assert.throws(() => manage('remove', id), /storage/);
    assert.throws(() => manage('install', id), /storage/);
  }
  assert.ok(existsSync(join(foreign, 'keep')));
});
