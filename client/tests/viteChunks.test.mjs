// 回归检查生产 JavaScript 的静态 chunk 图无环，且没有超过 Vite 默认告警阈值的分块。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build, loadConfigFromFile } from 'vite';

const clientRoot = fileURLToPath(new URL('..', import.meta.url));
const chunkWarningLimit = 500 * 1024;

test('Vite 生产分块无静态循环依赖且单个 chunk 不超告警阈值', async (t) => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'lycheecut-vite-chunks.'));
  t.after(() => rmSync(temporaryRoot, { recursive: true, force: true }));

  const loaded = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    join(clientRoot, 'vite.config.ts'),
    clientRoot
  );
  assert.ok(loaded, 'Vite production config is available');

  let chunks = [];
  loaded.config.plugins.push({
    name: 'verify-production-chunks',
    generateBundle(_options, bundle) {
      chunks = Object.values(bundle).filter(
        (output) => output.type === 'chunk'
      );
    },
  });
  loaded.config.build = {
    ...loaded.config.build,
    outDir: join(temporaryRoot, 'dist'),
    emptyOutDir: true,
    write: false,
  };
  loaded.config.root = clientRoot;
  await build(loaded.config);

  const chunkFiles = new Set(chunks.map(({ fileName }) => fileName));
  const active = [];
  const visited = new Set();
  const cycles = [];
  function inspect(fileName) {
    const cycleStart = active.indexOf(fileName);
    if (cycleStart >= 0) {
      cycles.push([...active.slice(cycleStart), fileName]);
      return;
    }
    if (visited.has(fileName)) return;
    active.push(fileName);
    const chunk = chunks.find((item) => item.fileName === fileName);
    for (const imported of chunk?.imports ?? []) {
      if (chunkFiles.has(imported)) inspect(imported);
    }
    active.pop();
    visited.add(fileName);
  }
  for (const { fileName } of chunks) inspect(fileName);

  assert.deepEqual(
    cycles,
    [],
    'generated JavaScript imports should form an acyclic graph'
  );
  assert.deepEqual(
    chunks
      .filter(({ code }) => Buffer.byteLength(code) > chunkWarningLimit)
      .map(({ fileName, code }) => ({
        fileName,
        kibibytes: Math.ceil(Buffer.byteLength(code) / 1024),
      })),
    [],
    'every generated JavaScript chunk should stay within Vite’s default 500 kB warning threshold'
  );
});
