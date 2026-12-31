// 验证文件和文件夹选择器被 Tauri capability 拒绝时展示明确的业务提示。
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

test('文件选择器权限拒绝时返回可操作提示', async (context) => {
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
  const cacheDir = await mkdtemp(join(tmpdir(), 'lycheecut-vite-file-picker-permission-'));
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
    configFile: false,
    cacheDir,
    optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
    logLevel: 'error',
  });
  await server.listen();
  const page = await browser.newPage();
  try {
    // 只加载待测的原生桥接，避免 SPA 回退页在关闭测试时仍在加载工作台。
    await page.route('**/file-picker-permission-test', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>文件选择</title>' })
    );
    await page.goto(server.resolvedUrls.local[0] + 'file-picker-permission-test');
    const message = await page.evaluate(async () => {
      window.__TAURI__ = {
        core: {
          invoke: async () => {
            throw Error('command not allowed by capability');
          },
        },
        event: { listen: async () => () => {} },
      };
      const { invoke } = await import('/src/native.ts');
      try {
        await invoke('choose_media');
        return '';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    assert.equal(
      message,
      '文件选择器权限未启用，请重启应用后重试。若仍无法打开，请在系统设置中允许本应用访问文件与文件夹。'
    );
  } finally {
    await page.close();
  }
});
