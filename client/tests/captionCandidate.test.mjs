// 用真实多轨审片面板验证字幕样式和本地转写候选的确认、应用及撤销前状态。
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

test('真实审片面板确认字幕样式和本地转写候选后才更新工程', async (context) => {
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
  const cacheDir = await mkdtemp(join(tmpdir(), 'lycheecut-vite-caption-candidate-'));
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
        name: 'caption-candidate-fixture',
        resolveId(name) {
          if (name === '/caption-react.js') return name;
        },
        load(name) {
          if (name === '/caption-react.js')
            return "import React from 'react'; import { createRoot } from 'react-dom/client'; export { React, createRoot };";
        },
      },
    ],
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
    logLevel: 'error',
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const page = await browser.newPage({ viewport: { width: 1180, height: 720 } });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(origin).origin) return route.abort();
      if (url.pathname === '/caption-test')
        return route.fulfill({
          contentType: 'text/html',
          body: '<body><div id="root" style="height:100vh"></div></body>',
        });
      if (url.pathname === '/preview')
        return route.fulfill({
          contentType: 'text/html',
          body: `<script>
        window.onmessage = ({data}) => {
          if (data.type !== 'likeai-preview-command') return;
          parent.postMessage({type:'likeai-preview-state',ready:true,mediaReady:true,target:null,error:'',frame:0,duration:10,fps:30,looping:false},location.origin)
        };
      </script>`,
        });
      return route.continue();
    });
    await page.goto(origin + 'caption-test');
    await page.evaluate(async () => {
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
      window.captionErrors = [];
      window.mcpReplies = [];
      window.mcpOpenCount = 0;
      window.sendMcp = (name, args) =>
        window.mcpEvent({
          payload: {
            status: 'command',
            callId: crypto.randomUUID(),
            request: { name, arguments: { snapshotId: window.mcpSnapshot, ...args } },
          },
        });
      window.__TAURI__ = {
        event: {
          listen: async (name, handler) => {
            if (name.startsWith('mcp-')) window.mcpEvent = handler;
            return () => {};
          },
          emit: async () => {},
        },
        core: {
          invoke: async (command, args) => {
            if (command === 'storage_info') return { active_root: 'isolated' };
            if (command === 'open_mcp') {
              window.mcpOpenCount++;
              return {
                command: '/test/editor',
                args: ['--stdio', '--pair'],
                serverName: 'fixture',
                pairingExpiresAt: new Date(Date.now() + 300000).toISOString(),
              };
            }
            if (command === 'approve_mcp')
              return { snapshotId: (window.mcpSnapshot = crypto.randomUUID()), caller: null };
            if (command === 'claim_mcp') return { checkOperation: true };
            if (command === 'reply_mcp') window.mcpReplies.push(args.result);
            if (command === 'finish_mcp_update') {
              if (args.snapshotId !== window.mcpSnapshot) throw Error('快照未与原生匹配');
              window.mcpSnapshot = args.nextSnapshotId;
            }
            if (command === 'mcp_session_active') return true;
            return null;
          },
        },
      };
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => (type) => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import('/src/style.css');
      const { React, createRoot } = await import('/caption-react.js');
      const { useAppController } = await import('/src/hooks/useAppController.ts');
      const { useWholeEdit } = await import('/src/pages/smartEdit/hooks/useWholeEdit.ts');
      const { default: WholeEdit } = await import('/src/pages/smartEdit/components/WholeEdit/index.tsx');
      const { default: Confirm } = await import('/src/components/Confirm/index.tsx');
      const { emptyTimeline } = await import('/src/domain/timeline/index.ts');
      const { transcriptSource } = await import('/src/domain/multitrack/index.ts');
      const noop = () => {};
      function Trial() {
        const app = useAppController({ workspace: { id: 'offline', message: '' }, token: '' }, noop);
        const [plan, setPlan] = React.useState();
        const playback = React.useMemo(
          () => ({
            manualAction: { current: 0 },
            state: { ready: true, looping: false, frame: 0 },
            mediaReady: true,
            url: location.origin + '/preview',
            command() {},
            loop() {},
            seek() {},
          }),
          []
        );
        const whole = useWholeEdit(app, playback, plan, (next) => setPlan(next), false, noop);
        window.app = app;
        window.whole = whole;
        React.useEffect(() => {
          const sha256 = 'c'.repeat(64);
          const assets = {
            asset_1: {
              path: 'sample.mp4',
              asset_id: sha256 + '.mp4',
              sha256,
              name: '样片',
              kind: 'video',
              has_audio: true,
              duration: 10,
            },
          };
          const timeline = {
            ...emptyTimeline(),
            clips: [
              {
                id: 'clip',
                asset: 'asset_1',
                track: 'v1',
                start: 0,
                in: 0,
                duration: 300,
                fade_in: 0,
                fade_out: 0,
                volume_db: 0,
              },
            ],
          };
          timeline.transcriptSource = transcriptSource(timeline, assets);
          app.setPage('edit');
          app.setAssets(assets);
          app.setTimeline(timeline);
          app.setEditing({ ...app.editing, captions: [{ id: 'old', start: 0.2, end: 1, text: '原字幕' }] });
          app.setSubtitles(false);
          app.setActiveTask('preview-task');
          app.setRenderMode('preview');
          window.speech = {
            captions: [{ id: 'speech_0_0', start: 1, end: 2, text: '本地实录字幕' }],
            words: [],
            unverified: [],
            skipped: 0,
          };
        }, []);
        return React.createElement(
          React.Fragment,
          null,
          React.createElement(WholeEdit, { editor: whole, app, onCaption: noop, busy: false, back: noop })
        );
      }
      createRoot(document.querySelector('#root')).render(
        React.createElement(Confirm, {}, React.createElement(Trial))
      );
    });
    await page.waitForFunction(
      () =>
        window.app?.timeline?.clips?.length === 1 &&
        window.app.activeTask &&
        window.app.renderMode === 'preview'
    );
    await page.evaluate(async () => {
      const { captionStyleProposal } = await import('/src/pages/smartEdit/lib/wholeEdit/script.ts');
      const proposal = captionStyleProposal(window.app, { visible: true, style: { fontSize: 64, y: 78 } });
      if ('code' in proposal) throw Error(proposal.code);
      window.whole.propose(proposal, async () => {});
    });
    await page.getByText('外部提出字幕样式或显隐修改').waitFor();
    await page.getByRole('button', { name: '应用字幕样式修改', exact: true }).click();
    await page.getByRole('alertdialog').waitFor();
    assert.match(await page.getByRole('alertdialog').innerText(), /字幕样式与显隐修改/);
    await page.getByRole('button', { name: '确认', exact: true }).click();
    await page.waitForFunction(
      () => window.app?.editing?.caption_style?.font_size === 64 && window.app.subtitles === true
    );
    assert.equal(await page.evaluate(() => window.app.editing.caption_style.y), 78);
    assert.equal(await page.evaluate(() => window.app.editing.captions[0].text), '原字幕');
    assert.match(await page.evaluate(() => window.app.notice), /已应用字幕样式修改/);

    await page.evaluate(async () => {
      const { transcriptProposal } = await import('/src/pages/smartEdit/lib/wholeEdit/script.ts');
      const proposal = transcriptProposal(window.app, window.speech);
      if ('code' in proposal) throw Error(proposal.code);
      window.whole.propose(proposal, async () => {});
    });
    await page.getByText('外部请求用本轮本地实录更新工程字幕').waitFor();
    await page.getByRole('button', { name: '应用本地转写字幕', exact: true }).click();
    await page.getByRole('alertdialog').waitFor();
    assert.match(await page.getByRole('alertdialog').innerText(), /用本轮本地实录更新工程字幕/);
    await page.getByRole('button', { name: '确认', exact: true }).click();
    await page.waitForFunction(() => window.app?.editing?.captions?.[0]?.text === '本地实录字幕');
    assert.equal(await page.evaluate(() => window.app.subtitles), true);
    assert.equal(await page.evaluate(() => window.app.timeline.clips.length), 1);
    assert.match(await page.evaluate(() => window.app.notice), /已应用本地转写字幕/);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(errors, (await page.locator('body').innerText()).slice(0, 600));
    throw error;
  }
});
