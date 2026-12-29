// 隔离运行审片面板和确认框。原生回执、模型配置与模型回复全部由本页提供。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { transcriptSource } from '../src/domain/multitrack/index.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';

async function mount(source) {
  const provider = {
    id: 'demo',
    name: '模拟连接',
    model: 'test-model',
    enabled: true,
    has_api_key: true,
    provider_type: 'openai-compatible',
    base_url: 'https://example.invalid',
  };
  let receive;
  window.calls = [];
  window.providers = [provider];
  window.__TAURI__ = {
    event: {
      listen: async (_, callback) => {
        receive = callback;
        return () => {
          receive = undefined;
        };
      },
    },
    core: {
      invoke: async (name, args) => {
        window.calls.push({ name, args });
        if (name === 'list_llm_providers') return window.providers;
        if (name === 'complete_llm_edit')
          return new Promise((resolve) => {
            window.finishReview = resolve;
          });
        if (name !== 'start_render') throw Error('意外命令');
        const job = args.job;
        receive({
          payload: {
            type: 'review-timeline',
            reviewKey: job.reviewKey,
            task_id: 'test',
            frames: 90,
            audioSamples: 144000,
            quiet: [],
            quietTruncated: false,
            visualTruncated: false,
            visual: [
              { kind: 'scene_change', startFrame: 13, endFrame: 14 },
              { kind: 'black_frames', startFrame: 35, endFrame: 40 },
            ],
            quality: {
              version: 1,
              fps: 30,
              offset: 0,
              frames: 90,
              score: 92,
              checks: ['picture', 'repeat', 'audio'],
              truncated: false,
              issues: [{ kind: 'black_frames', startFrame: 35, endFrame: 40, severity: 'warning' }],
            },
          },
        });
        return 'test';
      },
    },
  };
  const { createRoot, createElement, useState, ConfirmProvider, TimelineReview, useTimelineReview } =
    await import('/review-test.js');
  const app = {
    ...source,
    editorProject: { workspaceId: 'workspace', id: 'project', generation: 1 },
    timelineBook: { activeId: 'first' },
    editorRevision: 'one',
    compose: () => ({ kind: 'timeline', ...source }),
    closePreview: async () => {},
    withLocalFiles: (run) => run(),
    timeMap: { duration: 3, sourceDuration: 3, toOutput: (seconds) => seconds },
  };
  function Panel() {
    const [selection, select] = useState({ kind: 'all' });
    const [blocked, block] = useState(false);
    const review = useTimelineReview(app, undefined, undefined, selection, blocked);
    Object.assign(window, { select, block, review });
    return createElement(TimelineReview, {
      review,
      selection,
      candidate: false,
      ready: true,
      showStop: true,
      playback: {
        state: {},
        loop: (...range) => {
          window.range = range;
        },
      },
    });
  }
  createRoot(document.getElementById('root')).render(
    createElement(ConfirmProvider, null, createElement(Panel))
  );
}

test('桌面审片的本地筛选、定位和可选 AI 复核互不改写', async (context) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const browsers = join(root, '../runtime/toolchain/browsers');
  const previous = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const work = mkdtempSync(join(tmpdir(), 'lychee-review-ui-'));
  let browser, server;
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
      publicDir: false,
      cacheDir: join(work, 'vite'),
      resolve: { alias: { '@': join(root, 'src') } },
      esbuild: { jsx: 'automatic' },
      optimizeDeps: {
        noDiscovery: true,
        include: [
          'react',
          'react-dom',
          'react-dom/client',
          'react/jsx-runtime',
          'react/jsx-dev-runtime',
          'react-day-picker',
        ],
      },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      plugins: [
        {
          name: 'review-test',
          resolveId(id) {
            if (id === '/review-test.js') return id;
          },
          load(id) {
            if (id === '/review-test.js')
              return `
          export {createRoot} from 'react-dom/client';
          export {createElement, useState} from 'react';
          export {default as ConfirmProvider} from '@/components/Confirm';
          export {default as TimelineReview} from '@/pages/smartEdit/components/TimelineReview';
          export {useTimelineReview} from '@/pages/smartEdit/hooks/useTimelineReview';
          import '@/styles/tokens.css';
          import '@/styles/base.css';
          import '@/pages/smartEdit/components/TranscriptPanel/style.css';
          import '@/pages/smartEdit/studio.css';
        `;
          },
        },
      ],
    });
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const page = await browser.newPage({ viewport: { width: 360, height: 760 } });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        errors.push('尝试外连');
        return route.abort();
      }
      if (url.pathname !== '/') return route.continue();
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><div class="standalone-content"><div class="studio-editor editor-workbench"><div class="workbench-library"><div id="root" class="workbench-scroll" style="width:260px"></div></div></div></div>',
      });
    });
    await page.goto(origin);
    const assets = { main: { kind: 'video', duration: 3, has_audio: true, path: 'private.mp4' } };
    const timeline = emptyTimeline();
    timeline.clips.push({
      id: 'clip',
      track: 'v1',
      asset: 'main',
      in: 0,
      start: 0,
      duration: 90,
      fade_in: 0,
      fade_out: 0,
      volume_db: 0,
    });
    timeline.transcriptSource = transcriptSource(timeline, assets);
    const editing = normalizeEditing({ captions: [{ id: 'line', text: '嗯，私有台词', start: 1, end: 2 }] });
    await page.evaluate(mount, { timeline, assets, editing });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const local = button('一键审片');
    const ai = button('AI 复核');
    const filter = button('只看需处理');
    const report = page.getByRole('region', { name: '审片报告' });
    const dialog = page.getByRole('alertdialog');
    const paid = () =>
      page.evaluate(() => window.calls.filter((call) => call.name === 'complete_llm_edit').length);
    await local.click();
    await report.waitFor();
    assert.equal(await filter.count(), 1, '应能一键隐藏仅供参考的镜头标记');
    await context.test('本地报告仅标出实际覆盖，筛选与循环不读取模型配置', async () => {
      assert.match(await report.innerText(), /92/);
      assert.match(await report.innerText(), /未检查.*同步/);
      assert.equal(await report.getByText('疑似黑场', { exact: true }).count(), 1);
      assert.equal(await report.getByText('镜头切换', { exact: true }).count(), 1);
      await filter.click();
      assert.equal(await report.getByText('镜头切换', { exact: true }).count(), 0);
      await report.getByText('疑似黑场', { exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.range), [17, 58]);
      assert.deepEqual(await page.evaluate(() => window.calls.map((call) => call.name)), ['start_render']);
      assert.equal(await report.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    });
    await context.test('拒绝授权不发送，确认连点只发一次，收到编号后不改本地结果', async () => {
      await ai.click();
      assert.match(await dialog.innerText(), /编号.*类型.*时长/);
      await button('取消').click();
      assert.equal(await paid(), 0);
      await ai.evaluate((element) => {
        element.click();
        element.click();
      });
      await button('确认').click();
      await page.waitForFunction(() => window.finishReview);
      assert.equal(await paid(), 1);
      assert.ok(await ai.isDisabled());
      await page.evaluate(() => window.finishReview({ ok: true, content: '["r2"]' }));
      await report.getByText('AI 建议优先', { exact: true }).waitFor();
      assert.ok(await ai.isDisabled());
      assert.equal(await paid(), 1);
      assert.equal(await report.getByText('疑似口癖', { exact: true }).count(), 1);
    });
    await context.test('选区变更取消确认；局部报告不显示全片分数，循环只覆盖所选句', async () => {
      await local.click();
      await ai.click();
      await dialog.waitFor();
      await page.evaluate(() => window.select({ kind: 'captions', ids: ['line'] }));
      await dialog.waitFor({ state: 'hidden' });
      await report.waitFor({ state: 'hidden' });
      assert.equal(await paid(), 1);
      await local.click();
      await report.waitFor();
      assert.doesNotMatch(await report.innerText(), /92/);
      await report.getByText('疑似口癖', { exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.range), [30, 60]);
    });
    await context.test('模型误回复不能输出指令或重放请求，本地定位继续可用', async () => {
      await page.evaluate(() => {
        window.finishReview = undefined;
      });
      await ai.click();
      await button('确认').click();
      await page.waitForFunction(() => window.finishReview);
      await page.evaluate(() =>
        window.finishReview({ ok: true, content: '{"action":"delete","text":"危险指令"}' })
      );
      await report.getByRole('alert').waitFor();
      assert.doesNotMatch(await report.innerText(), /危险指令/);
      assert.equal(await paid(), 2);
      assert.ok(await ai.isDisabled());
      assert.ok(await report.getByText('疑似黑场', { exact: true }).isVisible());
      assert.deepEqual(await page.evaluate(() => [...new Set(window.calls.map((call) => call.name))]), [
        'start_render',
        'list_llm_providers',
        'complete_llm_edit',
      ]);
    });
    await context.test('收起等待中的 AI 报告不阻塞新一轮本机审片，迟到回执不能回填', async () => {
      await local.click();
      await page.evaluate(() => {
        window.finishReview = undefined;
      });
      await ai.click();
      await button('确认').click();
      await page.waitForFunction(() => window.finishReview);
      await button('收起报告').click();
      await local.click();
      await report.waitFor();
      await page.evaluate(() => window.finishReview({ ok: true, content: '["r1"]' }));
      assert.equal(await report.getByText('AI 建议优先', { exact: true }).count(), 0);
      assert.ok(await ai.isEnabled());
      assert.equal(await paid(), 3);
    });
    assert.deepEqual(errors, []);
  } finally {
    if (previous === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = previous;
    try {
      await Promise.all([browser?.close(), server?.close()]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
});
