// 校验原生队列摘要和主窗口 hook 的命令边界，所有任务及原生回复均为内存夹具。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@/domain/exportQueue')
      return next(new URL('../src/domain/exportQueue/index.ts', import.meta.url).href, context);
    if (name === '@/domain/exportQuality')
      return next(new URL('../src/domain/exportQuality/index.ts', import.meta.url).href, context);
    return next(name, context);
  },
});
const { parseQueueSnapshot, queueControl, queueRequest } = await import('@/domain/exportQueue').finally(() =>
  hooks.deregister()
);
const item = {
  id: 'task',
  batchId: 'batch',
  projectName: '演示',
  label: '竖屏',
  fileName: '演示.mp4',
  createdAt: 1780000000123,
  status: 'running',
  retryable: false,
  percent: 24.5,
  stage: 'delivery-encode',
};
const empty = { items: [], paused: false, parallelism: 1 };
const active = { ...empty, items: [item] };

test('只返回队列摘要，兼容空选项、毫秒时间戳、零进度及所有任务状态', () => {
  const states = [
    'queued',
    'running',
    'pausing',
    'paused',
    'cancelling',
    'cancelled',
    'failed',
    'completed',
    'interrupted',
  ];
  const items = states.map((status) => ({ ...item, id: status, status, percent: 0 }));
  const expected = { items, paused: true, parallelism: 2, warning: '历史记录已更新' };
  const input = {
    ...expected,
    root: '/private',
    items: items.map((row) => ({
      ...row,
      job: { assets: {} },
      outputPath: '/private/movie.mp4',
      message: null,
      finishedAt: null,
    })),
  };
  assert.deepEqual(parseQueueSnapshot(input), expected);
  const finished = {
    ...item,
    status: 'completed',
    finishedAt: item.createdAt + 1000,
    bytes: 2048,
    percent: 100,
    backend: 'cpu',
    message: '已完成',
  };
  assert.deepEqual(parseQueueSnapshot({ ...empty, items: [finished] }).items[0], finished);
});

test('原生提示中的本机路径和诊断信息不会进入任务行或队列提示', () => {
  const snapshot = parseQueueSnapshot({
    ...empty,
    warning: '读取失败 /private/secret.json',
    items: [{ ...item, status: 'failed', message: 'Error: C:\\private\\secret.mp4' }],
  });
  assert.doesNotMatch(JSON.stringify(snapshot), /secret|private/);
  assert.equal(snapshot.items[0].status, 'failed');
});

test('单项和整队操作分别校验任务编号', () => {
  for (const action of ['pause', 'resume', 'cancel', 'retry', 'first', 'reveal']) {
    assert.deepEqual(queueControl(action, 'task'), { action, id: 'task' });
    assert.throws(() => queueControl(action), /队列/);
  }
  for (const action of ['pauseAll', 'resumeAll', 'clear', 'serial', 'parallel']) {
    assert.deepEqual(queueControl(action), { action });
    assert.throws(() => queueControl(action, 'task'), /队列/);
  }
  assert.throws(() => queueControl('unknown'), /队列/);
});

test('无效快照不能替换现有历史，错误不包含原始响应', () => {
  for (const invalid of [
    null,
    [],
    {},
    { ...empty, items: {} },
    { ...empty, paused: 0 },
    { ...empty, parallelism: 0 },
    { ...empty, parallelism: 1.5 },
    { ...empty, warning: {} },
    { ...empty, items: [item, item] },
    ...[
      { id: '' },
      { batchId: 4 },
      { projectName: null },
      { label: false },
      { fileName: '/private/secret' },
      { fileName: 'C:\\private\\secret' },
      { status: 'unknown' },
      { percent: -1 },
      { percent: 101 },
      { percent: NaN },
      { createdAt: '1780000000123' },
      { createdAt: Number.MAX_SAFE_INTEGER },
      { finishedAt: Number.MAX_SAFE_INTEGER },
      { finishedAt: 1.1 },
      { bytes: -1 },
      { retryable: 'true' },
      { stage: 7 },
      { backend: [] },
      { message: {} },
    ].map((changes) => ({ ...empty, items: [{ ...item, ...changes }] })),
  ])
    assert.throws(
      () => parseQueueSnapshot(invalid),
      (error) => /队列/.test(error.message) && !error.message.includes('secret')
    );
});

const fixture = `
  import React, { act } from 'react';
  import { createRoot } from 'react-dom/client';
  import { useExportQueue } from '@/pages/smartEdit/hooks/useExportQueue';
  window.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.getElementById('root'));
  function Panel({ workspace, visible }) {
    const queue = useExportQueue(workspace, visible);
    React.useLayoutEffect(() => { window.queue = queue; });
    return null;
  }
  window.update = async (fn) => { await act(async () => { fn(); }); };
  window.show = (workspace, visible) => window.update(() => root.render(
    React.createElement(React.StrictMode, null, React.createElement(Panel, { workspace, visible }))
  ));
  window.dispose = () => window.update(() => root.unmount());
`;

const request = {
  requestId: 'request',
  projectId: 'project',
  revision: 'revision',
  projectName: '演示',
  items: ['横屏', '竖屏'].map((label) => ({
    label,
    job: {
      schema_version: 1,
      kind: 'timeline',
      timeline: {},
      editing: {},
      assets: {},
      subtitles: false,
      output: { path: '' },
    },
  })),
};

test('保留批次内各版本的交付参数，只接受未指定目录和文件名的时间线任务', () => {
  const batch = structuredClone(request);
  batch.items[1].job.delivery = { width: 1080, height: 1920, x: 0.5, y: 0.5, start: 0, end: 120 };
  assert.deepEqual(queueRequest(batch), batch);
  for (const changes of [
    { output: { path: '', folder: '/private' } },
    { output: { path: '/private/file' } },
    { kind: 'template' },
    { schema_version: 2 },
    { subtitles: 'yes' },
    { timeline: null },
  ]) {
    const invalid = structuredClone(batch);
    Object.assign(invalid.items[1].job, changes);
    assert.throws(() => queueRequest(invalid), /队列/);
  }
});

test('真实 React 严格模式下按工作区调度，读取、写入和轮询互不覆盖', async (context) => {
  const work = mkdtempSync(join(tmpdir(), 'lyc-queue-test-'));
  const browsers = fileURLToPath(new URL('../../runtime/toolchain/browsers/', import.meta.url));
  const previous = process.env.PLAYWRIGHT_BROWSERS_PATH;
  let browser;
  let server;
  try {
    if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers;
    const { chromium } = await import('playwright');
    try {
      browser = await chromium.launch({
        headless: true,
        env: { ...process.env, HOME: work, TMPDIR: work, XDG_CACHE_HOME: work },
      });
    } catch (error) {
      if (
        process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1' ||
        !String(error).includes("Executable doesn't exist")
      )
        throw error;
      return context.skip('需要本机 Chromium');
    }
    server = await createServer({
      root,
      configFile: false,
      envFile: false,
      cacheDir: join(work, 'vite'),
      publicDir: false,
      resolve: { alias: { '@': join(root, 'src') } },
      optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client'] },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      logLevel: 'error',
      plugins: [
        {
          name: 'queue-test',
          resolveId(name) {
            if (name === '/queue-test.js') return name;
          },
          load(name) {
            if (name === '/queue-test.js') return fixture;
          },
          configureServer(instance) {
            instance.middlewares.use((req, res, next) => {
              if (req.url !== '/queue-test.html') return next();
              res.setHeader('Content-Type', 'text/html');
              res.end('<div id="root"></div><script type="module" src="/queue-test.js"></script>');
            });
          },
        },
      ],
    });
    await server.listen();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.calls = [];
      window.__TAURI__ = {
        core: {
          invoke: (command, args) =>
            new Promise((resolve, reject) => {
              window.calls.push({ command, args, resolve, reject });
            }),
        },
      };
    });
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/queue-test.html');
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
    const show = (workspace, visible = false) =>
      page.evaluate(([id, open]) => window.show(id, open), [workspace, visible]);
    const calls = () => page.evaluate(() => window.calls.map(({ command, args }) => ({ command, args })));
    const state = () =>
      page.evaluate(() => {
        const { snapshot, error, busy, loading } = window.queue;
        return { snapshot, error, busy, loading };
      });
    const reply = (index, value, fail = false) =>
      page.evaluate(
        ([index, value, fail]) =>
          window.update(() => window.calls.at(index)[fail ? 'reject' : 'resolve'](value)),
        [index, value, fail]
      );
    const list = (workspaceId) => ({ command: 'list_export_queue', args: { workspaceId } });
    await show('A');
    assert.deepEqual(await calls(), [list('A')]);
    assert.equal((await state()).loading, true);
    await reply(0, empty);
    await page.clock.fastForward(10000);
    assert.equal((await calls()).length, 1);
    await show('A', true);
    await page.clock.fastForward(6000);
    assert.deepEqual(await calls(), [list('A'), list('A')]);
    await page.clock.fastForward(6000);
    assert.equal((await calls()).length, 2);
    await reply(1, active);
    await show('A');
    await page.clock.fastForward(6000);
    assert.equal((await calls()).length, 3);
    await page.evaluate(() =>
      window.update(() => {
        window.queue.action('pause', 'task');
        window.queue.action('cancel', 'task');
        window.queue.refresh();
      })
    );
    assert.equal((await state()).busy, true);
    assert.equal((await calls()).length, 4);
    assert.deepEqual((await calls())[3], {
      command: 'control_export_queue',
      args: { workspaceId: 'A', action: 'pause', id: 'task' },
    });
    const paused = { ...empty, items: [{ ...item, status: 'paused' }] };
    await reply(3, paused);
    await reply(2, active);
    assert.deepEqual((await state()).snapshot, paused);
    await page.evaluate(() => window.update(() => window.queue.action('parallel')));
    assert.deepEqual((await calls()).at(-1), {
      command: 'control_export_queue',
      args: { workspaceId: 'A', action: 'parallel' },
    });
    await reply(-1, 'secret /private/diagnostic', true);
    assert.deepEqual((await state()).snapshot, paused);
    assert.match((await state()).error, /队列|操作/);
    assert.doesNotMatch((await state()).error, /secret|private/);
    const submit = (input) =>
      page.evaluate(
        (value) =>
          window.update(() => {
            window.first = window.queue.enqueue(value);
            window.second = window.queue.enqueue(value);
          }),
        input
      );
    await submit(request);
    assert.deepEqual((await calls()).at(-1), {
      command: 'enqueue_exports',
      args: { workspaceId: 'A', request },
    });
    assert.equal((await calls()).length, 6);
    await reply(-1, null);
    assert.deepEqual(await page.evaluate(() => Promise.all([window.first, window.second])), [false, false]);
    assert.deepEqual(await state(), { snapshot: paused, busy: false, loading: false, error: '' });
    const invalid = structuredClone(request);
    invalid.items[0].job.output.path = '/private/secret';
    await submit(invalid);
    assert.equal((await calls()).length, 6);
    assert.equal(await page.evaluate(() => window.first), false);
    await submit(request);
    await reply(-1, active);
    assert.equal(await page.evaluate(() => window.first), true);
    assert.deepEqual((await state()).snapshot, active);
    await page.evaluate(() => window.update(() => window.queue.refresh()));
    await reply(-1, { ...empty, items: [{}] });
    assert.deepEqual((await state()).snapshot, active);
    assert.ok((await state()).error);
    await submit(request);
    const stale = (await calls()).length - 1;
    await show('B');
    assert.deepEqual((await calls()).at(-1), list('B'));
    assert.deepEqual((await state()).snapshot.items, []);
    await show('A');
    assert.deepEqual((await calls()).at(-1), list('A'));
    await reply(-1, empty);
    await reply(stale + 1, 'secret', true);
    await reply(stale, active);
    assert.equal(await page.evaluate(() => window.first), false);
    assert.deepEqual(await state(), { snapshot: empty, error: '', loading: false, busy: false });
    const count = (await calls()).length;
    await page.evaluate(() =>
      window.update(() => {
        window.queue.action('clear', 'task');
        window.queue.action('cancel');
      })
    );
    assert.equal((await calls()).length, count, '单项操作与全局操作不能混用');
    await submit(request);
    await reply(-1, 'secret /private/diagnostic', true);
    assert.equal(await page.evaluate(() => window.first), false);
    const failure = (await state()).error;
    assert.ok(failure && !failure.includes('secret'));
    await show('A', true);
    await page.clock.fastForward(6000);
    assert.deepEqual((await calls()).at(-1), list('A'));
    await reply(-1, paused);
    assert.equal((await state()).error, failure, '被动轮询不清除写入失败提醒');
    await show('A');
    await page.clock.fastForward(6000);
    assert.equal((await calls()).length, count + 3, '暂停中的任务仍属活任务');
    await reply(-1, { ...empty, items: [{ ...item, status: 'completed' }] });
    await page.clock.fastForward(10000);
    assert.equal((await calls()).length, count + 3, '只有历史记录时停止轮询');
    await page.evaluate(() => window.update(() => window.queue.refresh()));
    await reply(-1, active);
    assert.equal((await state()).error, '');
    await page.evaluate(() => window.dispose());
    await page.clock.fastForward(10000);
    assert.equal((await calls()).length, count + 4);
    assert.deepEqual(errors, []);
  } finally {
    if (previous === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = previous;
    try {
      await browser?.close();
    } finally {
      try {
        await server?.close();
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
  }
});
