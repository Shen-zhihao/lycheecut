// 核对成片质检契约的严格解析、翻译和历史只读展示边界。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@/domain/exportQuality')
      return next(new URL('../src/domain/exportQuality/index.ts', import.meta.url).href, context);
    if (name === '@/domain/exportQueue')
      return next(new URL('../src/domain/exportQueue/index.ts', import.meta.url).href, context);
    return next(name, context);
  },
});
const [{ parseQueueSnapshot }, { parseQuality, qualityLabel }] = await Promise.all([
  import('@/domain/exportQueue'),
  import('@/domain/exportQuality'),
]).finally(() => hooks.deregister());

const report = {
  version: 1,
  score: 82,
  frames: 300,
  fps: 30,
  offset: 60,
  checks: ['picture', 'audio', 'captions'],
  issues: [
    { kind: 'black_frames', startFrame: 0, endFrame: 3, severity: 'warning' },
    { kind: 'caption_overlap', startFrame: 120, endFrame: 150, severity: 'review' },
  ],
  truncated: false,
};
const item = {
  id: 'task',
  batchId: 'batch',
  projectName: '演示工程',
  label: '横屏',
  fileName: '演示.mp4',
  status: 'completed',
  createdAt: 1780000000123,
  finishedAt: 1780000060123,
  bytes: 2048,
  retryable: false,
  quality: report,
};

test('解析完整质检报告并只保留白名单字段，匹配帧数才信任', () => {
  const parsed = parseQuality({ ...report, path: '/private/movie.mp4', detail: 'secret' }, 300);
  assert.deepEqual(parsed, report);
  assert.notEqual(parsed.issues[0], report.issues[0]);
  assert.notEqual(parsed.checks, report.checks);
  assert.equal(parseQuality(report, 301), undefined);
  assert.equal(parseQuality({ ...report, checks: ['picture', 'picture'] }), undefined);
});

test('覆盖最大报告、末帧和各帧率，半开区间可以正好到成片结尾', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const maximum = {
      ...report,
      fps,
      score: 100,
      frames: 864000,
      offset: 432000,
      truncated: true,
      checks: ['picture', 'audio', 'sync', 'captions', 'cuts', 'mix', 'crop', 'repeat'],
      issues: Array.from({ length: 40 }, () => ({
        ...report.issues[0],
        startFrame: 863999,
        endFrame: 864000,
      })),
    };
    assert.deepEqual(parseQuality(maximum), maximum);
  }
  const minimum = { ...report, score: 0, frames: 1, offset: 0, checks: [], issues: [] };
  assert.deepEqual(parseQuality(minimum, 1), minimum);
});

test('拒绝越界、额外问题字段、重复检查和伪造严重性', () => {
  for (const invalid of [
    null,
    [],
    {},
    false,
    { ...report, version: 2 },
    { ...report, score: 101 },
    { ...report, frames: 0 },
    { ...report, fps: 29 },
    { ...report, offset: 432001 },
    { ...report, checks: ['audio', 'audio'] },
    { ...report, checks: ['picture', 'unknown'] },
    { ...report, issues: [{ ...report.issues[0], message: 'path' }] },
    { ...report, issues: [{ ...report.issues[0], endFrame: 301 }] },
    { ...report, score: 1.2 },
    { ...report, frames: 864001 },
    { ...report, truncated: 1 },
    { ...report, offset: -1 },
    { ...report, offset: 1.5 },
    { ...report, checks: Array(1) },
    { ...report, issues: Array(41).fill(report.issues[0]) },
    { ...report, issues: Array(1) },
    ...[
      { startFrame: -1 },
      { startFrame: 3 },
      { startFrame: 0.1 },
      { endFrame: 0 },
      { kind: 'unknown' },
      { kind: 'constructor' },
      { kind: ['audio_peak'] },
    ].map((change) => ({ ...report, issues: [{ ...report.issues[0], ...change }] })),
    { ...report, issues: [{ ...report.issues[0], severity: 'error' }] },
  ])
    assert.equal(parseQuality(invalid), undefined, JSON.stringify(invalid));
});

const kinds = [
  'black_frames',
  'static_picture',
  'repeat_picture',
  'short_frame',
  'audio_peak',
  'audio_drop',
  'long_silence',
  'av_offset',
  'caption_bounds',
  'caption_overlap',
  'caption_silence',
  'cut_speech',
  'music_mask',
  'crop_risk',
];
test('全部疑点可解析并显示中文，未知枚举不回显原字段', () => {
  for (const kind of kinds) {
    const full = {
      ...report,
      checks: ['picture', 'audio', 'sync', 'captions', 'cuts', 'mix', 'crop', 'repeat'],
      issues: [{ ...report.issues[0], kind }],
    };
    assert.deepEqual(parseQuality(full), full);
    assert.match(qualityLabel(kind), /[一-龥]/);
  }
  assert.doesNotMatch(qualityLabel('unknown_kind'), /unknown_kind/);
});

test('队列历史只接受可验证质检报告，非法报告不进入摘要', () => {
  const snapshot = parseQueueSnapshot({
    items: [item, { ...item, id: 'bad', quality: { ...report, frames: 0 } }],
    paused: false,
    parallelism: 1,
  });
  assert.deepEqual(snapshot.items[0].quality, report);
  assert.equal(snapshot.items[1].quality, undefined);
  for (const changes of [
    { status: 'running' },
    { status: 'failed' },
    { fileName: '音轨.wav' },
    { fileName: '字幕.srt' },
    { fileName: '音频.m4a' },
    { fileName: '未知.bin' },
    { quality: null },
  ]) {
    const row = parseQueueSnapshot({ items: [{ ...item, ...changes }], paused: false, parallelism: 1 })
      .items[0];
    assert.equal(Object.hasOwn(row, 'quality'), false);
  }
  assert.deepEqual(
    parseQueueSnapshot({ items: [{ ...item, fileName: '演示.MOV' }], paused: false, parallelism: 1 }).items[0]
      .quality,
    report
  );
});

test('前台按成片帧率显示时间码并限制修复，历史展开后只读，窄屏和深浅主题可用', async (context) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const browsers = fileURLToPath(new URL('../../runtime/toolchain/browsers/', import.meta.url));
  const previous = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const work = mkdtempSync(join(tmpdir(), 'lychee-quality-ui-'));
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
      publicDir: false,
      cacheDir: join(work, 'vite'),
      resolve: { alias: { '@': join(root, 'src') } },
      esbuild: { jsx: 'automatic' },
      optimizeDeps: {
        noDiscovery: true,
        include: [
          'react',
          'react-dom/client',
          'react-dom',
          'react/jsx-runtime',
          'react/jsx-dev-runtime',
          'react-day-picker',
        ],
      },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      logLevel: 'silent',
      plugins: [
        {
          name: 'quality-view',
          resolveId(name) {
            if (name === '/quality-fixture.js') return name;
          },
          load(name) {
            if (name === '/quality-fixture.js')
              return "export {createElement} from 'react';export {createRoot} from 'react-dom/client';";
          },
        },
      ],
    });
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const page = await browser.newPage({ viewport: { width: 360, height: 700 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(3500);
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><meta charset="utf-8"><div id="root"></div>',
        });
      return route.continue();
    });
    await page.goto(origin);
    const sample = {
      ...report,
      fps: 60,
      frames: 220000,
      truncated: true,
      issues: kinds.map((kind, index) => ({
        kind,
        startFrame: 219659 + index,
        endFrame: 219660 + index,
        severity: index % 2 ? 'warning' : 'review',
      })),
    };
    await page.evaluate(
      async ({ sample, item }) => {
        const { createElement, createRoot } = await import('/quality-fixture.js');
        const { QualityReportView } = await import('/src/pages/smartEdit/components/QualityReport/index.tsx');
        const { ExportQueue } = await import('/src/pages/smartEdit/components/ExportQueue/index.tsx');
        await import('/src/styles/tokens.css');
        await import('/src/styles/base.css');
        const host = document.getElementById('root');
        host.style.cssText = 'width:240px;overflow:auto';
        const root = createRoot(host);
        window.actions = [];
        window.showHistory = () =>
          root.render(
            createElement(ExportQueue, {
              snapshot: { items: [item], paused: false, parallelism: 1 },
              history: true,
              loading: false,
              busy: false,
              error: '',
              onAction: (...args) => window.actions.push(args),
              onClose: () => {},
              onRefresh: () => {},
            })
          );
        window.showReport = (report) =>
          root.render(
            createElement(QualityReportView, {
              report,
              onLocate: (issue) => window.actions.push(['locate', issue]),
              onSuggest: (issue) => window.actions.push(['suggest', issue]),
            })
          );
        window.showReport(sample);
      },
      { sample, item }
    );
    const panel = page.getByRole('region', { name: '成片质检' });
    await panel.waitFor();
    const text = await panel.innerText();
    for (const hint of [
      '规则',
      '82',
      '14',
      '01:01:00:59',
      '01:01:01:00',
      '已检查',
      '未检查',
      '警告',
      '复核',
      '截断',
      '唇形',
      '主体追踪',
    ])
      assert.ok(text.includes(hint), hint);
    for (const kind of kinds) assert.ok(!text.includes(kind));
    for (const theme of ['dark', 'light']) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      assert.ok(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
    }
    const locate = panel.getByRole('button', { name: '定位', exact: true });
    const suggest = panel.getByRole('button', { name: '预览修复', exact: true });
    assert.equal(await locate.count(), 14);
    assert.equal(await suggest.count(), 4);
    await locate.first().click();
    for (const button of await suggest.all()) await button.click();
    const actions = await page.evaluate(() => window.actions);
    assert.deepEqual(actions, [
      ['locate', sample.issues[0]],
      ...[4, 8, 9, 12].map((index) => ['suggest', sample.issues[index]]),
    ]);
    await page.evaluate((report) => window.showReport(report), { ...report, issues: [], checks: [] });
    await panel.getByText(/未执行|没有执行/).waitFor();
    assert.doesNotMatch(await panel.innerText(), /全部通过|未发现疑点/);
    await page.evaluate(() => window.showHistory());
    const dialog = page.getByRole('dialog', { name: '导出任务' });
    const toggle = dialog.getByRole('button', { name: '查看质检报告' });
    await toggle.click();
    await panel.waitFor();
    assert.equal(await panel.getByRole('button').count(), 0);
    assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    await dialog.getByRole('button', { name: '收起质检报告' }).click();
    await panel.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.actions), actions);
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
