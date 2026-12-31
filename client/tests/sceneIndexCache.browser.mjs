// 在内存中挂载真实设置面板，原生接口只读写测试页的合成数据。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

function installBridge() {
  window.legacy = ['media_processing', 'media_preview', 'template_packages'].map((resource) => ({
    resource,
    bytes: 9000000,
    error: null,
  }));
  window.inventory = (bytes, scope) => ({
    root: 'private-root',
    scope,
    resources: [...window.legacy, { resource: 'scene_index', bytes, error: null }],
  });
  window.usage = window.inventory(12500, 'scope-a');
  window.reads = 0;
  window.writes = [];
  window.__TAURI__ = {
    core: {
      async invoke(command, args) {
        if (command === 'manage_render_components' && args.action === 'list') return [];
        if (command === 'cache_info') {
          window.reads++;
          if (window.failRead) throw Error('private-error');
          return window.usage;
        }
        window.writes.push({ command, args });
        if (command !== 'clear_cache' || window.failClear) throw Error('private-error');
        return new Promise((resolve) => {
          window.finishClear = resolve;
        });
      },
    },
  };
}

test('语义索引按清单范围确认一次，取消、过期、失败与旧版均不能误清其他缓存', async (context) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'scene-index-ui-'));
  context.after(() => rmSync(work, { recursive: true, force: true }));
  const entry = join(root, 'src', 'sceneIndexFixture.tsx');
  const { output } = await build({
    root,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: 'error',
    cacheDir: join(work, 'vite'),
    resolve: { alias: { '@': join(root, 'src') } },
    esbuild: { jsx: 'automatic' },
    plugins: [
      {
        name: 'scene-index-fixture',
        resolveId(id) {
          if (id === entry) return entry;
        },
        load(id) {
          if (id === entry)
            return `
          import { createRoot } from 'react-dom/client';
          import '@/style.css';
          import ConfirmProvider from '@/components/Confirm';
          import EditorSettings from '@/pages/smartEdit/components/EditorSettings';
          const root = createRoot(document.getElementById('root'));
          root.render(<ConfirmProvider><EditorSettings initial="components" onClose={() => root.unmount()} /></ConfirmProvider>);
        `;
        },
      },
    ],
    build: {
      write: false,
      outDir: work,
      emptyOutDir: false,
      rollupOptions: { input: entry, output: { inlineDynamicImports: true } },
    },
  });
  const browsers = fileURLToPath(new URL('../../runtime/toolchain/browsers/', import.meta.url));
  if (process.env.PLAYWRIGHT_BROWSERS_PATH === undefined && existsSync(browsers)) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
    context.after(() => {
      delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    });
  }
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CC_CHROMIUM });
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 660 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.route('**/*', (route) => route.abort());
  await page.setContent('<!doctype html><div id="root"></div>');
  await page.evaluate(installBridge);
  await page.addStyleTag({ content: output.find((item) => item.fileName.endsWith('.css')).source });
  await page.addScriptTag({ type: 'module', content: output.find((item) => item.isEntry).code });
  const region = page.getByRole('region', { name: '语义索引缓存' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const clear = button('清理索引缓存');
  const refresh = button('刷新占用');
  const doubleClick = (button) =>
    button.evaluate((node) => {
      node.click();
      node.click();
    });
  const writes = () => page.evaluate(() => window.writes);
  await region.getByText('占用 12.5 KB').waitFor();
  await clear.click();
  await button('取消').click();
  assert.ok(await clear.evaluate((node) => node.ownerDocument.activeElement === node));
  await clear.click();
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
  assert.deepEqual(await writes(), []);
  assert.equal(await page.evaluate(() => window.reads), 1);

  await doubleClick(clear);
  await doubleClick(button('确认'));
  await region.getByText('正在清理…').waitFor();
  assert.ok(
    (await clear.isDisabled()) && (await refresh.isDisabled()) && (await button('重新检查').isDisabled())
  );
  assert.deepEqual(await writes(), [
    {
      command: 'clear_cache',
      args: { resource: 'scene_index', expectedRoot: 'private-root', expectedScope: 'scope-a' },
    },
  ]);
  await page.evaluate(() => {
    window.usage = window.inventory(100, 'scope-b');
    window.finishClear({ removed_bytes: 12400, failed_entries: 1 });
  });
  await region.getByText('占用 100 B').waitFor();
  assert.match(await region.getByRole('alert').innerText(), /1 项未能清理/);
  assert.equal(await page.evaluate(() => window.reads), 2);
  assert.ok(
    await region.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth &&
        node.getBoundingClientRect().bottom <= node.closest('.dialog-body').getBoundingClientRect().bottom + 1
    )
  );

  await page.evaluate(() => {
    window.failClear = true;
  });
  await clear.click();
  await button('确认').click();
  await region.getByText(/未能确认清理结果/).waitFor();
  assert.equal((await writes())[1].args.expectedScope, 'scope-b');
  assert.ok(await clear.isDisabled());
  await page.evaluate(() => {
    window.failRead = true;
  });
  await doubleClick(refresh);
  await region.getByText(/无法统计/).waitFor();
  assert.equal(await page.evaluate(() => window.reads), 3);
  assert.ok(await clear.isDisabled());
  assert.doesNotMatch(await region.innerText(), /private-|scope-/);
  await page.evaluate(() => {
    window.failRead = false;
    window.failClear = false;
    window.usage = window.inventory(100, 'scope-c');
  });
  await refresh.click();
  await region.getByText('占用 100 B').waitFor();
  assert.equal((await writes()).length, 2);
  await clear.click();
  await button('确认').click();
  await region.getByText('正在清理…').waitFor();
  assert.equal((await writes())[2].args.expectedScope, 'scope-c');
  await page.evaluate(() => {
    window.usage = window.inventory(0, 'scope-d');
    window.finishClear({ removed_bytes: 100, failed_entries: 0 });
  });
  await region.getByText('占用 0 B').waitFor();
  await region.getByText('清理完成，已释放 100 B。').waitFor();
  assert.ok(await clear.isDisabled());
  assert.ok(await refresh.evaluate((node) => node.ownerDocument.activeElement === node));
  await page.evaluate(() => {
    window.usage = { root: 'private-root', resources: window.legacy };
  });
  await refresh.click();
  await region.getByText(/暂不支持单独清理/).waitFor();
  assert.ok(await clear.isDisabled());
  assert.equal((await writes()).length, 3);
  assert.deepEqual(errors, []);
});
