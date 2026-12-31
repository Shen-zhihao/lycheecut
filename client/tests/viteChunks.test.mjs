// 回归检查生产 JavaScript 的静态 chunk 图无环，且没有超过 Vite 默认告警阈值的分块。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'vite';

const clientRoot = fileURLToPath(new URL('..', import.meta.url));
const chunkWarningLimit = 500_000;

test('Vite 生产分块无静态循环依赖且单个 chunk 不超告警阈值', async (t) => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'lycheecut-vite-chunks.'));
  t.after(() => rmSync(temporaryRoot, { recursive: true, force: true }));

  const { output } = await build({
    root: clientRoot,
    configFile: join(clientRoot, 'vite.config.ts'),
    configLoader: 'native',
    cacheDir: join(temporaryRoot, 'vite'),
    build: { outDir: join(temporaryRoot, 'dist'), emptyOutDir: false, write: false },
  });
  const chunks = output.filter((item) => item.type === 'chunk');
  assert.ok(
    chunks.some((chunk) => chunk.isEntry),
    '生产构建应包含 JavaScript 入口'
  );
  const importsByFile = new Map(chunks.map(({ fileName, imports }) => [fileName, imports]));
  assert.ok(
    chunks.some(({ imports }) => imports.some((fileName) => importsByFile.has(fileName))),
    '生产构建应包含分块之间的静态导入'
  );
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
    for (const imported of importsByFile.get(fileName)) {
      if (importsByFile.has(imported)) inspect(imported);
    }
    active.pop();
    visited.add(fileName);
  }
  for (const { fileName } of chunks) inspect(fileName);

  assert.deepEqual(cycles, [], '生产 JavaScript 分块不能有静态循环依赖');
  assert.deepEqual(
    chunks
      .map(({ fileName, code }) => ({ fileName, bytes: Buffer.byteLength(code) }))
      .filter(({ bytes }) => bytes > chunkWarningLimit),
    [],
    '生产 JavaScript 分块不能超过 Vite 默认告警阈值 500 kB（500000 字节）'
  );
});
