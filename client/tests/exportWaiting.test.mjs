// 检查导出等待和加载按钮的可见文案、宽度及布局，不访问媒体或外部服务。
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

test('导出按钮加载时显示原文案且保持宽度，导出等待不再显示荔枝图', async (context) => {
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1' || !String(error).includes("Executable doesn't exist"))
      throw error;
    return context.skip('需要本机 Chromium 无界面浏览器');
  }
  context.after(() => browser.close());
  const root = fileURLToPath(new URL('../', import.meta.url));
  const fixture = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Button, Input } from '/src/components/ui';
    import { BusyButton } from '/src/components/Loading';
    import { ExportWaiting } from '/src/components/TaskWaiting';
    import '/src/style.css';
    import '/src/pages/smartEdit/style.css';

    function Fixture() {
      const [progress, setProgress] = React.useState({ type: 'progress', stage: 'mlt-encode', percent: 27 });
      window.progress = setProgress;
      return <>
        <div id="normal" className="flow-footer"><Button id="idle" className="button primary">导出视频</Button>
          <BusyButton id="busy" className="button primary" showLoadingLabel onClick={() => new Promise(() => {})}>导出视频</BusyButton>
          <Button id="default-loading" loading>导出视频</Button>
        </div>
        <div className="workbench-properties">
          <div id="panel" className="workbench-scroll" style={{ width: 300 }}>
            <label className="check"><Input type="checkbox" />烧录字幕</label>
            <ExportWaiting active event={progress} cancel={async () => { window.cancelled = true; }} />
          </div>
        </div>
      </>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  `;
  const cacheDir = await mkdtemp(join(tmpdir(), 'lycheecut-vite-export-waiting-'));
  let server;
  context.after(async () => {
    try {
      await server?.close();
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });
  server = await createServer({
    root,
    configLoader: 'native',
    cacheDir,
    optimizeDeps: { noDiscovery: true, include: ['react-dom/client'] },
    plugins: [
      {
        name: 'export-waiting-fixture',
        resolveId(name) {
          if (name === '/export-waiting-fixture.jsx') return name;
        },
        load(name) {
          if (name === '/export-waiting-fixture.jsx') return fixture;
        },
        configureServer(srv) {
          srv.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith('/export-waiting.html')) return next();
            res.setHeader('Content-Type', 'text/html');
            res.end(
              await srv.transformIndexHtml(
                req.url,
                '<!doctype html><meta charset="utf-8"><body><div id="root"></div><script type="module" src="/export-waiting-fixture.jsx"></script></body>'
              )
            );
          });
        },
      },
    ],
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
    logLevel: 'error',
  });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1180, height: 640 } });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${origin}/export-waiting.html`);
    await page.waitForSelector('#busy');
    const busy = page.locator('#busy');
    const idleWidth = (await busy.boundingBox()).width;
    await busy.click();
    await page.waitForSelector('#busy .ui-button-loading-label');
    assert.equal(await busy.getAttribute('aria-busy'), 'true');
    assert.equal(await busy.getAttribute('disabled'), '');
    const label = busy.locator('.ui-button-loading-label');
    assert.equal(await label.textContent(), '导出视频');
    assert.equal(await label.isVisible(), true);
    const spinner = busy.locator('.ui-button-wait .ui-spinner');
    assert.equal(await spinner.isVisible(), true);
    const loadingBox = await busy.boundingBox();
    assert.ok(
      Math.abs(loadingBox.width - idleWidth) < 0.01,
      `加载时宽度不变：${idleWidth} -> ${loadingBox.width}`
    );
    const spinnerBox = await spinner.boundingBox();
    const labelBox = await label.boundingBox();
    assert.ok(spinnerBox.x + spinnerBox.width <= labelBox.x, '转圈位于文案左侧，不遮挡文字');
    assert.ok(spinnerBox.x >= loadingBox.x + 8, '转圈不贴按钮边缘');
    assert.ok(labelBox.x + labelBox.width <= loadingBox.x + loadingBox.width - 8, '文案不贴按钮边缘');
    assert.match(await busy.innerText(), /导出视频/);

    const defaultLoading = page.locator('#default-loading');
    assert.equal(
      await defaultLoading.locator('.ui-button-loading-label').count(),
      0,
      '未启用时普通加载按钮保持原样'
    );
    assert.equal(
      await defaultLoading.locator('.ui-button-label').evaluate((el) => getComputedStyle(el).visibility),
      'hidden'
    );

    const waiting = page.locator('.export-waiting');
    await waiting.waitFor({ state: 'visible' });
    assert.equal(await waiting.locator('.loading-lychee').count(), 0, '导出等待不显示荔枝标志');
    assert.equal(await waiting.locator('svg').count(), 0, '导出等待不占用左侧图标区域');
    const text = await waiting.innerText();
    for (const part of ['本地导出', '合成并编码多轨视频', '27%', '取消'])
      assert.ok(text.includes(part), `缺少“${part}”：${text}`);
    const sectionBox = await waiting.boundingBox();
    const headingBox = await waiting.locator('.waiting-heading').boundingBox();
    assert.ok(Math.abs(headingBox.x - sectionBox.x) < 1, '等待内容从左侧直接开始，没有图标留白');
    const show = async (stage, fields, label) => {
      await page.evaluate((event) => window.progress(event), { type: 'progress', stage, ...fields });
      await waiting.getByText(label, { exact: false }).waitFor();
      return waiting.innerText();
    };
    await page.clock.install();
    const encoding = await show(
      'sequence-encode',
      { speed: 8.94, remainingSeconds: 389, percent: 33.9 },
      '顺序剪辑编码'
    );
    for (const part of ['8.9×', '本阶段约剩', '6 分 29 秒', '33%'])
      assert.ok(encoding.includes(part), encoding);
    for (const [width, height] of [
      [1180, 640],
      [1062, 956],
    ]) {
      await page.setViewportSize({ width, height });
      for (const theme of ['dark', 'sunrise', 'light']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
          document.getElementById('panel').style.width = '216px';
        }, theme);
        assert.equal(await waiting.evaluate((node) => node.scrollWidth > node.clientWidth + 1), false);
        const checkbox = page.getByRole('checkbox', { name: '烧录字幕' });
        await checkbox.click();
        const offset = await checkbox.evaluate((input) => {
          const box = input.getBoundingClientRect();
          const line = input.parentElement.getBoundingClientRect();
          return Math.abs(box.top + box.bottom - line.top - line.bottom) / 2;
        });
        assert.ok(offset < 1, '烧录字幕和复选框垂直居中，偏差 ' + offset + 'px');
      }
    }
    const firstSetting = await page.getByRole('checkbox', { name: '烧录字幕' }).boundingBox();
    const progressBox = await waiting.boundingBox();
    assert.ok(progressBox.y + progressBox.height <= firstSetting.y, '导出进度显示在设置上方');
    await page.clock.fastForward(9000);
    await waiting.locator('.export-estimate').waitFor({ state: 'hidden', timeout: 1500 });
    assert.match(await waiting.innerText(), /33%/);
    assert.doesNotMatch(await show('cache-hit', {}, '复用已校验'), /×|约剩|%/);
    assert.doesNotMatch(await show('encoder-fallback', {}, '切换兼容'), /×|约剩|%/);
    assert.doesNotMatch(await show('verify-probe', {}, '核对成片规格'), /×|约剩|%/);
    const verifying = await show(
      'verify-decode',
      { speed: 44, remainingSeconds: 16, percent: 99.9 },
      '逐帧核验画面和音频'
    );
    assert.match(verifying, /16 秒/);
    assert.doesNotMatch(verifying, /100%/);
    assert.doesNotMatch(await show('verify-hash', { percent: 5 }, '校验成片文件'), /×|约剩/);
    assert.doesNotMatch(
      await show('caption-encode', { speed: 'x', remainingSeconds: -1 }, '合成字幕'),
      /×|约剩|NaN/
    );
    await show('publishing', {}, '保存完整输出');
    await waiting.getByRole('button', { name: '取消' }).click();
    assert.equal(await page.evaluate(() => window.cancelled), true);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
