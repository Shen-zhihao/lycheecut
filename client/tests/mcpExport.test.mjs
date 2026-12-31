// 在隔离的浏览器里运行实际整片命令和导出控制器，原生调用由测试接收。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const browsers = fileURLToPath(new URL('../../runtime/toolchain/browsers/', import.meta.url));
if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers;
const { chromium } = await import('playwright');

test('直连导出将原请求身份交给原生层，外部共享只能通过桌面选址', async (context) => {
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1' || !String(error).includes("Executable doesn't exist"))
      throw error;
    return context.skip('需要本机 Chromium 无界面浏览器');
  }
  context.after(() => browser.close());
  const cacheDir = await mkdtemp(join(tmpdir(), 'lycheecut-mcp-export-'));
  let server;
  context.after(async () => {
    try {
      await server?.close();
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });
  server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    cacheDir,
    configLoader: 'native',
    optimizeDeps: { noDiscovery: true, include: ['react-dom/client'] },
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
    logLevel: 'error',
    plugins: [
      {
        name: 'mcp-export-test',
        resolveId(name) {
          if (name === '/test-react.js') return name;
        },
        load(name) {
          if (name === '/test-react.js')
            return "import React from 'react';import {createRoot} from 'react-dom/client'; export {React,createRoot};";
        },
      },
    ],
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(origin).origin) return route.abort();
    return url.pathname === '/export-test'
      ? route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
      : route.continue();
  });
  await page.goto(origin + 'export-test');
  await page.evaluate(async () => {
    window.calls = [];
    window.__TAURI__ = {
      event: {
        listen: async (name, handler) => {
          if (name === 'render-event') window.renderEvent = handler;
          return () => {};
        },
        emit: async () => {},
      },
      core: {
        invoke: async (name, args) => {
          window.calls.push({ name, args });
          if (name === 'storage_info') return { active_root: 'isolated' };
          if (name === 'choose_output') return '/picked.mp4';
          if (name === 'start_render') {
            const task_id = crypto.randomUUID();
            setTimeout(
              () =>
                window.renderEvent({
                  payload: {
                    type: 'result',
                    task_id,
                    output: args.job.output.path,
                    subtitle_pass: false,
                    verifiedFrames: 30,
                    audioSamples: 48000,
                    verifiedSha256: 'a'.repeat(64),
                  },
                }),
              0
            );
            return task_id;
          }
          return name === 'verify_editor_movie' ? true : null;
        },
      },
    };
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => (type) => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const { React, createRoot } = await import('/test-react.js');
    const { useAppController } = await import('/src/hooks/useAppController.ts');
    const { createEditingSession } = await import('/src/pages/smartEdit/lib/wholeEdit/commands.ts');
    const { emptyTimeline } = await import('/src/domain/timeline/index.ts');
    const login = { workspace: { id: 'offline', message: '' }, token: '' };
    const noop = async () => {};
    function Editor() {
      const app = useAppController(login, noop);
      window.app = app;
      React.useEffect(() => {
        app.setAssets({
          main: { path: 'sample.mp4', name: '样片', kind: 'video', duration: 1, has_audio: true },
        });
        app.setTimeline({
          ...emptyTimeline(),
          clips: [
            {
              id: 'clip',
              asset: 'main',
              track: 'v1',
              start: 0,
              in: 0,
              duration: 30,
              fade_in: 0,
              fade_out: 0,
              volume_db: 0,
            },
          ],
        });
      }, []);
      return null;
    }
    window.connect = (direct) => {
      const sessionId = crypto.randomUUID(),
        snapshotId = crypto.randomUUID();
      const session = createEditingSession(
        snapshotId,
        () => ({
          app: window.app,
          editor: {},
          busy: false,
          confirm: async () => {
            window.calls.push({ name: 'confirm' });
            return true;
          },
        }),
        () => true,
        {
          sessionId,
          direct,
          check: async () => window.calls.push({ name: 'check' }),
          receipts: new Map(),
          workspace: 'offline',
          project: 'unsaved',
          caller: 'test',
          script: false,
          clips: [],
        }
      );
      window.call = (name, args) => session.call({ name, arguments: { snapshotId, ...args } });
      return { sessionId, snapshotId };
    };
    createRoot(document.getElementById('root')).render(React.createElement(Editor));
  });
  await page.waitForFunction(() => window.app?.timeline?.clips.length === 1);
  const outputPath = '/private/tmp/片尾.mp4';
  const identity = await page.evaluate(() => window.connect(true));
  const operationId = crypto.randomUUID();
  const submit = (args) => page.evaluate((args) => window.call('request_export', args), args);
  const job = await submit({ operationId, outputPath });
  assert.equal(job.status, 'running');
  assert.equal((await submit({ operationId, outputPath })).jobId, job.jobId);
  await page.waitForFunction((jobId) => window.call('get_job', { jobId }).status === 'succeeded', job.jobId);
  const direct = await page.evaluate(() => window.calls);
  assert.equal(direct.filter((call) => call.name === 'start_render').length, 1);
  const { args } = direct.find((call) => call.name === 'start_render');
  assert.deepEqual(args.mcpExport, {
    ...identity,
    operationId,
    jobId: job.jobId,
    workspaceId: 'offline',
    projectId: null,
    revision: null,
  });
  assert.equal(args.job.mcpExport, undefined);
  assert.equal(args.job.output.path, outputPath);
  assert.equal(args.job.verifyMovie, true);
  assert.equal('outputPath' in job, false);
  assert.deepEqual(
    direct
      .filter((call) => ['check', 'confirm', 'choose_output', 'verify_editor_movie'].includes(call.name))
      .map((call) => call.name),
    ['check', 'verify_editor_movie']
  );
  const verification = await page.evaluate((jobId) => {
    const { outputId } = window.call('get_job', { jobId });
    return window.call('verify_export', { operationId: crypto.randomUUID(), outputId });
  }, job.jobId);
  await page.waitForFunction(
    (jobId) => window.call('get_job', { jobId }).status === 'succeeded',
    verification.jobId
  );
  await assert.rejects(
    page.evaluate(
      (path) =>
        window.app.exportMovie(
          () => true,
          async () => {},
          undefined,
          path
        ),
      outputPath
    ),
    /本机导出请求已失效/
  );
  assert.equal(
    await page.evaluate(() => window.calls.filter((call) => call.name === 'start_render').length),
    1
  );
  await page.evaluate(() => {
    window.calls = [];
    window.connect(false);
  });
  assert.equal((await submit({ operationId: crypto.randomUUID(), outputPath })).code, 'permission_denied');
  const shared = await submit({ operationId: crypto.randomUUID() });
  assert.equal(shared.status, 'awaiting_confirmation');
  await page.waitForFunction(
    (jobId) => window.call('get_job', { jobId }).status === 'succeeded',
    shared.jobId
  );
  const external = await page.evaluate(() => window.calls);
  assert.deepEqual(
    external
      .filter((call) => ['confirm', 'choose_output', 'start_render'].includes(call.name))
      .map((call) => call.name),
    ['confirm', 'choose_output', 'start_render']
  );
  const picked = external.find((call) => call.name === 'start_render').args;
  assert.equal(picked.mcpExport, undefined);
  assert.equal(picked.job.output.path, '/picked.mp4');
  await page.evaluate(() => {
    window.calls = [];
    window.connect(true);
  });
  const noPath = await submit({ operationId: crypto.randomUUID() });
  await page.waitForFunction(
    (jobId) => window.call('get_job', { jobId }).status === 'succeeded',
    noPath.jobId
  );
  const chooser = await page.evaluate(() => window.calls);
  assert.equal(chooser.filter((call) => call.name === 'choose_output').length, 1);
  assert.equal(chooser.find((call) => call.name === 'start_render').args.mcpExport, undefined);
});
