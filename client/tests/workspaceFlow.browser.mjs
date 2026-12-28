// 在构建后的独立前端复现四项编辑回归，原生 IPC、媒体就绪和模型回复仅在本进程模拟。
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { resolve, sep } from 'node:path';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const origin = 'https://lycheecut.invalid';
function installBridge({ simulateMcp, music, macMode, limited }) {
  if (macMode) Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  const account = '1'.repeat(64);
  const handoff = { operationId: crypto.randomUUID(), id: crypto.randomUUID(), revision: 'a'.repeat(64) };
  let pendingHandoff = macMode === 'handoff';
  window.handoffLog = [];
  window.grantLog = [];
  let grant = {
    command: '/Applications/LycheeCut.app/Contents/MacOS/lycheecut',
    enabled: false,
    edit: false,
    processing: false,
    import: false,
    script: false,
    desktop: false,
    output: false,
    preview: false,
    directories: null,
  };

  if (simulateMcp) Object.defineProperty(navigator, 'platform', { value: 'Win32' });
  let snapshot, receiver;
  const replies = new Map();
  window.mcpCall = (name, args = {}) =>
    new Promise((resolve, reject) => {
      if (!receiver || !snapshot) {
        reject(Error('MCP 未绑定'));
        return;
      }
      const callId = crypto.randomUUID();
      replies.set(callId, resolve);
      receiver({
        payload: {
          callId,
          sessionId: window.lastBinding?.sessionId,
          snapshotId: snapshot,
          request: {
            name,
            arguments: name === 'get_operation_receipt' ? args : { ...args, snapshotId: snapshot },
          },
        },
      });
    });
  const assets = {
    asset_test: {
      asset_id: 'sample',
      name: '片头.mp4',
      kind: 'video',
      has_audio: true,
      duration: 10,
      path: '/fixture/video.mp4',
    },
  };
  const timeline = {
    version: 1,
    fps: 30,
    width: 1080,
    height: 1440,
    tracks: [
      { id: 'v1', kind: 'video', name: '视频 1', hidden: false, muted: false },
      { id: 'a1', kind: 'audio', name: '音频 1', hidden: false, muted: false },
    ],
    clips: [
      {
        id: 'clip01',
        asset: 'asset_test',
        track: 'v1',
        start: 0,
        in: 0,
        duration: 300,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      },
    ],
    transcriptSource: JSON.stringify([['sample', 0, 0, 300]]),
  };
  if (music) {
    assets.asset_music = {
      asset_id: 'mock-audio',
      name: '配乐.wav',
      kind: 'audio',
      duration: 10,
      has_audio: true,
      path: '/fixture/music.wav',
    };
    assets.asset_spare = {
      ...assets.asset_test,
      asset_id: 'spare-video',
      name: '镜头二.mp4',
      path: '/fixture/spare.mp4',
    };
    timeline.clips.push(
      ...[0, 120].map((start, i) => ({
        id: 'music' + i,
        asset: 'asset_music',
        track: 'a1',
        start,
        in: start,
        duration: 60,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      }))
    );
  }
  let draft = {
    timeline_active: true,
    timeline,
    editing: {
      captions: [
        { id: 'first', start: 1, end: 3, text: '这是开头' },
        { id: 'second', start: 3, end: 6, text: '第二句' },
      ],
    },
    name: '测试工程',
    template_chosen: false,
    subtitles: true,
    transcript: '',
    profile: 'balanced',
    params_text: '{}',
  };
  let revision = 1,
    render,
    task = 0;
  window.savedDraft = () => structuredClone(draft);
  window.handled = [];
  window.audioCalls = [];
  window.mediaCalls = [];
  const audioTasks = new Map();
  window.__TAURI__ = {
    window: { getCurrentWindow: () => ({}) },
    event: {
      listen: async (name, cb) => {
        if (name === 'render-event') render = cb;
        if (name === 'desktop-project-request') {
          window.wakeHandoff = () => {
            pendingHandoff = true;
            cb({ payload: {} });
          };
          return () => {
            window.wakeHandoff = undefined;
          };
        }
        if (name === 'mcp-windows-command') {
          receiver = cb;
          return () => {
            if (receiver === cb) receiver = undefined;
          };
        }
        return () => {};
      },
    },
    core: {
      invoke: async (name, args) => {
        window.handled.push(name);
        const saved = {
          id: 'sample-project',
          revision: 'r' + revision,
          name: draft.name,
          updated_at: 12345,
          speech_incomplete: false,
        };
        switch (name) {
          case 'desktop_handoff':
            window.handoffLog.push(args.action);
            if (args.action === 'startup') return macMode === 'handoff' ? account : null;
            if (args.action === 'claim') {
              if (!pendingHandoff) return null;
              pendingHandoff = false;
              return handoff;
            }
            return args.operationId === handoff.operationId;
          case 'load_login_session':
            if (macMode !== 'handoff') throw Error('访客不应读取登录凭据');
            return {
              base: 'https://dev.likeai.video/likeai-talk-api',
              token: 'mock',
              expires_at: new Date(Date.now() + 600000).toISOString(),
            };
          case 'activate_workspace':
            return args.token
              ? { id: 'test', owner: account, userId: 'fixture' }
              : { id: 'test', owner: 'fixture', userId: null };
          case 'headless_access':
            window.grantLog.push(structuredClone(args));
            if ('enabled' in args) {
              grant = {
                ...grant,
                enabled: args.enabled,
                edit: args.edit ?? false,
                directories: args.enabled
                  ? { source: { status: 'not_granted' }, output: { status: 'not_granted' } }
                  : null,
              };
            }
            return structuredClone(grant);
          case 'storage_info':
            return {};
          case 'get_install_preferences':
            return {
              mcp_enabled: simulateMcp,
              mcp_edit: simulateMcp && limited !== 'read',
              mcp_script: simulateMcp && !limited,
              mcp_history: false,
            };
          case 'bind_mcp_windows':
            window.lastBinding = structuredClone(args);
            snapshot = args.snapshotId;
            return;
          case 'unbind_mcp_windows':
            return;
          case 'reply_mcp_windows':
            replies.get(args.callId)?.(args.result);
            replies.delete(args.callId);
            return;
          case 'import_library_media_files':
            return [
              {
                asset_id: 'mock-import',
                name: '测试空镜.mp4',
                kind: 'video',
                has_audio: false,
                duration: 2,
                path: '/fixture/import.mp4',
              },
            ];
          case 'list_editor_projects':
            return { items: [saved], unavailable_roots: 0, unreadable_files: 0 };
          case 'open_editor_project':
            return {
              ...saved,
              ...(macMode === 'handoff' ? { id: handoff.id, revision: handoff.revision } : {}),
              assets,
              draft: structuredClone(draft),
              missing_slots: [],
            };
          case 'save_editor_project':
            draft = structuredClone(args.draft);
            return { ...saved, revision: 'r' + ++revision };
          case 'list_llm_providers':
            return [
              {
                id: 'demo',
                name: 'mock',
                enabled: true,
                model: 'mock',
                base_url: '',
                provider_type: 'openai',
                has_api_key: false,
              },
            ];
          case 'complete_llm_edit': {
            const context = JSON.parse(args.input.messages[0].content.split('时间线上下文：').at(-1));
            window.lastSelection = context;
            if (music && context.clips.length === 1 && context.captions.length === 0)
              return {
                content: JSON.stringify({
                  kind: 'timeline',
                  contextId: context.id,
                  changes: [{ type: 'volume', clipId: context.clips[0].id, volumeDb: -4 }],
                }),
              };
            return {
              content: JSON.stringify({
                kind: 'timeline',
                contextId: context.id,
                changes: [
                  { type: 'volume', clipId: 'c1', volumeDb: -3 },
                  { type: 'caption', captionId: 's2', text: '新的第二句' },
                ],
              }),
            };
          }
          case 'start_render': {
            if (!args.preview) throw Error('不允许真实导出');
            const id = 'render' + ++task;
            setTimeout(
              () =>
                render({
                  payload: { task_id: id, type: 'preview', url: 'https://local-preview.invalid/' + id },
                }),
              15
            );
            return id;
          }
          case 'audio_workbench': {
            const r = args.request;
            window.audioCalls.push(structuredClone(r));
            if (window.deferAudio) {
              return new Promise((resolve) => audioTasks.set(r.id, resolve));
            }
            if (r.mode === 'meters') {
              const frames = Math.max(...r.timeline.clips.map((clip) => clip.start + clip.duration));
              const ticks = Math.ceil((frames * 20) / 30);
              return {
                rate: 20,
                channels: [...r.timeline.tracks.map((track) => track.id), null].map((id, index) => ({
                  id,
                  peaks: Array.from(
                    { length: ticks * 2 },
                    (_, point) => (point % 2 ? 0.1 : 0.4) * (index + 1) * (point < ticks ? 0.5 : 1)
                  ),
                })),
              };
            }
            if (r.mode === 'loudness')
              return r.clipIds.map((id, index) => ({
                id,
                integrated: index ? -12 : -24,
                truePeak: index ? -4 : -9,
              }));
            if (r.mode === 'sync') return { offsetFrames: 90, matchedFrames: 50, confidence: 0.97 };
            if (r.mode === 'export') return !window.cancelWave;
            throw Error('invalid');
          }
          case 'cancel_audio_workbench': {
            const done = audioTasks.get(args.id);
            audioTasks.delete(args.id);
            done?.(null);
            return;
          }
          case 'media_visuals':
            window.mediaCalls.push(structuredClone(args.request));
            if (args.request.poster) {
              const canvas = document.createElement('canvas');
              canvas.width = 448;
              canvas.height = 252;
              const brush = canvas.getContext('2d');
              brush.fillStyle = '#405e6b';
              brush.fillRect(0, 0, 448, 252);
              return { mode: 'thumbnails', images: [canvas.toDataURL('image/jpeg')] };
            }
            if (args.request.mode === 'scenes') return { mode: 'scenes', sceneFrames: [90, 180] };
            return { mode: args.request.mode, images: [], peaks: args.request.mode === 'peak' ? [0.25] : [] };
          case 'close_mcp':
          case 'check_editor_revision':
          case 'cancel_render':
          case 'cancel_media_visuals':
            return;
          default:
            throw Error('未模拟的调用 ' + name);
        }
      },
    },
  };
}
function respondToPlayer() {
  let frame = 0;
  let version = 0;
  window.addEventListener('message', (event) => {
    const d = event.data;
    if (d?.type !== 'likeai-preview-command') return;
    if (d.version) version = d.version;
    if (d.action === 'seek' || d.action === 'scrub') frame = d.frame;
    if (d.action === 'step') frame = Math.max(0, Math.min(299, frame + d.frame));
    parent.postMessage(
      {
        type: 'likeai-preview-state',
        previewId: d.previewId,
        seekId: d.seekId,
        ready: true,
        mediaReady: true,
        error: '',
        duration: 10,
        fps: 30,
        frame,
        target: null,
        captionVersion: version,
      },
      event.origin
    );
  });
}
async function exercise(t, action, simulateMcp = false, music = false, options = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CC_CHROMIUM, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(6500);
  await page.addInitScript(installBridge, { simulateMcp, music, ...options });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://local-preview.invalid')
      return route.fulfill({
        contentType: 'text/html',
        body: '<script>(' + respondToPlayer.toString() + ')()</script>',
      });
    if (url.origin !== origin) return route.abort();
    const path = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    return path.startsWith(dist + sep) && existsSync(path)
      ? route.fulfill({ path })
      : route.fulfill({ status: 404, body: '' });
  });
  await page.goto(origin);
  const button = (name) => page.getByRole('button', { name, exact: true }).first();
  const open = async () => {
    await button('打开工程').click();
    await page.locator('.project-summary').first().click();
    await page.locator('.project-summary').first().waitFor({ state: 'hidden' });
  };
  try {
    if (options.macMode !== 'handoff') await open();
    await action({ page, button, open });
    assert.deepEqual(errors, []);
  } catch (error) {
    t.diagnostic(JSON.stringify({ errors, screen: (await page.locator('body').innerText()).slice(-900) }));
    throw error;
  }
}
test('窗口、工作台标志和可选登录弹窗使用荔剪名称，跳过后返回原工程', (t) =>
  exercise(t, async ({ page, button }) => {
    const name = 'LycheeCut（荔剪）';
    assert.equal(await page.title(), name);
    const mark = page.locator('.studio-project .studio-logo');
    assert.equal(await mark.getAttribute('alt'), name);
    assert.equal(await mark.getAttribute('src'), '/lycheecut.png');
    await mark.evaluate((img) => img.decode());
    assert.equal(await page.locator('link[rel=icon]').getAttribute('href'), '/lycheecut.png');
    await button('登录（可选）').click();
    const heading = page.getByRole('heading', { name, exact: true });
    await heading.waitFor();
    const logo = page.locator('.login-hero img');
    await logo.evaluate((img) => img.decode());
    assert.equal(await logo.getAttribute('src'), await mark.getAttribute('src'));
    const bounds = await logo.boundingBox();
    assert.ok(bounds && Math.abs(bounds.width - bounds.height) < 1);
    await button('跳过，先用本地剪辑').click();
    await heading.waitFor({ state: 'hidden' });
    assert.ok(await mark.isVisible());
  }));

test('副本切回主剪辑不产生撤销，重开保留两条画幅', (t) =>
  exercise(t, async ({ page, button, open }) => {
    const tab = (name) => page.getByRole('tab', { name, exact: true });
    await button('+ 新时间线').click();
    await button('片段属性').click();
    await page.getByLabel('工程画幅', { exact: true }).first().click();
    await page.getByText('横屏 16:9', { exact: true }).last().click();
    await tab('主剪辑').click();
    assert.equal(await button('撤销').isDisabled(), true);
    await page.waitForFunction(() => window.savedDraft().timeline_book?.activeId === 'main');
    await open();
    await tab('时间线 2').click();
    await page.waitForFunction(() => window.savedDraft().timeline.width === 1920);
    await tab('主剪辑').click();
    await page.waitForFunction(() => window.savedDraft().timeline.width === 1080);
  }));
test('文稿候选仅在确认后写入，一步撤销', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('文稿精剪').click();
    await page.getByLabel('选择第 1 句', { exact: true }).check();
    await button('剪掉选中').click();
    await button('应用删句').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions.length === 1);
    await page.waitForFunction(
      () => Number(document.querySelector('.edit-cursor-layer')?.dataset.cursors) === 2
    );
    assert.match(await page.locator('.cursor-status').textContent(), /已应用 · 1 项/);
    assert.equal(
      await page.evaluate(() => window.savedDraft().timeline.clips.reduce((sum, c) => sum + c.duration, 0)),
      240
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions.length === 2);
  }));
test('AI 修改两项后只接受调音，重新预览再写入一次', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    await page.locator('.local-edit-assistant textarea').last().fill('调整音量和字幕');
    await button('发送剪辑要求').click();
    await page.locator('.local-edit-candidate input[type="checkbox"]').nth(1).uncheck();
    await button('应用选中').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === -3);
    assert.equal(await page.evaluate(() => window.savedDraft().editing.captions[1].text), '第二句');
    const motion = page.locator('.edit-cursor-layer');
    assert.match(await motion.innerText(), /已应用.*1 项/);
    assert.doesNotMatch(await motion.textContent(), /校对字幕|第二句/);
    assert.match(await motion.textContent(), /调节音量/);
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'check_editor_revision').length),
      1
    );
  }));
test('模板入口及 Esc 返回不破坏主剪辑', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('选择模板').click();
    await page
      .getByRole('button', { name: /返回多轨/ })
      .first()
      .waitFor();
    await page.keyboard.press('Escape');
    await button('+ 新时间线').waitFor();
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips.length), 1);
  }));
test('收起属性后重新导出，可调取景并保留母版，窄窗仍可达', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工作区').click();
    await page.locator('.workspace-menu-check').filter({ hasText: '属性' }).click();
    await page.locator('.workspace-menu-check').filter({ hasText: '时间线' }).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.studio-timeline').isVisible(), false);
    await button('导出').click();
    await page.getByLabel('导出画幅', { exact: true }).first().click();
    await page.getByText('竖屏 9:16', { exact: true }).last().click();
    const frame = page.locator('.delivery-window');
    await frame.waitFor();
    const r = await frame.boundingBox();
    assert.ok(r.width > 0);
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2 + 22, r.y + r.height / 2);
    await page.mouse.up();
    const changed = await frame.boundingBox();
    assert.ok(changed.x > r.x);
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.width), 1080);
    await button('工作区').click();
    await button('恢复默认布局').click();
    await page.setViewportSize({ width: 760, height: 720 });
    await button('导出').click();
    await page.getByText('仅本次导出', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.studio-shade').waitFor({ state: 'hidden' });
    assert.ok(await page.locator('.studio-timeline').isVisible());
  }));
test('检查器开启推近、单步撤销与时间线高度调整', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await page.locator('.editor-track-clip').filter({ hasText: '片头' }).first().click();
    await button('打开完整属性').click();
    await button('构图与运动').click();
    const motion = page.getByLabel('镜头运动', { exact: true }).first();
    await motion.scrollIntoViewIfNeeded();
    await motion.click();
    await page.getByText('推近', { exact: true }).last().click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].effects?.motion === 'in');
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.motion);
    const divider = page.getByRole('separator', { name: '时间线高度' });
    const before = await page.locator('.studio-timeline').boundingBox();
    await divider.press('ArrowUp');
    const after = await page.locator('.studio-timeline').boundingBox();
    assert.equal(after.height, before.height + 12);
    await button('音乐卡点').click();
    await page.keyboard.press('Escape');
  }));

test('画布和精剪保留播放头、原选区、AI 草稿及同一编辑历史', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('文稿精剪').click();
    await page
      .getByRole('button', { name: /第二句/ })
      .first()
      .click();
    await page.getByLabel('选择第 1 句', { exact: true }).check();
    const composer = page.locator('.local-edit-assistant textarea').last();
    await composer.fill('保留这次输入');
    const preview = await page.locator('.preview-picture iframe').getAttribute('src');
    await button('沉浸画布').click();
    await button('专注预览').click();
    await page.keyboard.press('Escape');
    await button('文稿精剪').click();
    assert.equal(await page.getByLabel('选择第 1 句', { exact: true }).isChecked(), true);
    assert.equal(await composer.inputValue(), '保留这次输入');
    assert.equal(await page.locator('.preview-picture iframe').getAttribute('src'), preview);
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'complete_llm_edit').length),
      0
    );
    assert.equal(await button('撤销').isDisabled(), true);
    await composer.fill('');
    await page.getByLabel('选择第 1 句', { exact: true }).uncheck();
    await page.getByLabel('修改当前字幕').fill('修改后的第二句');
    await button('更新字幕').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions[1].text === '修改后的第二句');
    await button('沉浸画布').click();
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions[1].text === '第二句');
  }));
test('试剪来回切换还能放弃，画幅预看不写入母版', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('文稿精剪').click();
    await page.getByLabel('选择第 1 句', { exact: true }).check();
    await button('剪掉选中').click();
    await button('沉浸画布').click();
    await button('文稿精剪').click();
    await button('放弃候选').click();
    await button('沉浸画布').click();
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('看竖版').click();
    await page.locator('.delivery-window').waitFor();
    await button('原画幅').click();
    assert.equal(await page.locator('.delivery-window').count(), 0);
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'save_editor_project').length),
      0
    );
  }));

test('工程菜单可通过键盘退出并能新建工程，空画布保留导入入口', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工程菜单').click();
    await button('新建工程').waitFor();
    await page.keyboard.press('Escape');
    await button('新建工程').waitFor({ state: 'hidden' });
    await button('工程菜单').click();
    await button('新建工程').click();
    await page.getByText('拖入视频、图片或音频', { exact: true }).waitFor();
    assert.ok(await button('收起多轨').isVisible());
    assert.ok(await button('导入素材').isVisible());
    await button('文稿精剪').click();
    await page.getByText('请在可见且未静音的主视频轨加入有声视频。', { exact: true }).waitFor();
    await button('素材库').click();
    await button('收起素材栏').click();
    assert.ok(await button('导入素材').isVisible());
  }));
test('快捷运镜和完整属性共用工程，文稿校字草稿随句子保留', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('推近').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].effects?.scale === 112);
    await button('文稿精剪').click();
    await button('运镜').click();
    assert.equal(await button('推近').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await button('推近').waitFor({ state: 'hidden' });
    const input = page.getByLabel('修改当前字幕');
    await input.fill('待确认的改字');
    await page.locator('.transcript-line button').last().click();
    assert.equal(await input.inputValue(), '第二句');
    await page.locator('.transcript-line button').first().click();
    assert.equal(await input.inputValue(), '待确认的改字');
    await input.press('Escape');
    assert.equal(await input.inputValue(), '这是开头');
    await button('逐词高亮').click();
    await page.waitForFunction(() => window.savedDraft().editing.caption_style.word_mode === 'highlight');
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
  }));
test('拖简览与键盘逐帧定位，专注和模式切换不替换播放器', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    if (await button('收起多轨').isVisible()) await button('收起多轨').click();
    const slider = page.getByLabel('简览播放头');
    const bounds = await slider.boundingBox();
    await page.mouse.move(bounds.x + 12, bounds.y + 12);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + 20);
    await page.mouse.up();
    await page.waitForFunction(() => Number(document.querySelector('.overview input')?.value) > 180);
    const frame = Number(await slider.inputValue());
    await slider.press('ArrowLeft');
    await page.waitForFunction(
      (n) => Number(document.querySelector('.overview input')?.value) === n,
      frame - 1
    );
    await button('专注预览').click();
    await button('退出专注').click();
    await button('文稿精剪').click();
    assert.equal(Number(await slider.inputValue()), frame - 1);
    assert.equal(await page.evaluate(() => window.handled.filter((x) => x === 'start_render').length), 1);
  }));
test('两种模式及专注预览保留矩形画面四角，预览无溢出', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    for (const width of [1360, 1180, 760]) {
      await page.setViewportSize({ width, height: width === 1180 ? 640 : 820 });
      for (const mode of ['沉浸画布', '文稿精剪', '专注预览']) {
        await button(mode).click();
        await page.waitForFunction(() => document.querySelector('.studio-monitor')?.clientWidth > 0);
        const view = await page.locator('.preview-picture iframe').evaluate((el) => {
          const frame = el.getBoundingClientRect();
          const radius = getComputedStyle(el.parentElement).borderRadius;
          return { radius, width: frame.width, height: frame.height, left: frame.x, right: frame.right };
        });
        assert.equal(view.radius, '0px');
        assert.ok(view.width > 0 && Math.abs(view.width - view.height * 0.75) < 1.1);
        assert.ok(view.left >= 0 && view.right <= width);
      }
      await page.keyboard.press('Escape');
    }
  }));
test('多光标示例不写入、不调用模型，能跳过和关闭，遵守减少动态效果', (t) =>
  exercise(t, async ({ page, button }) => {
    const layer = page.locator('.edit-cursor-layer');
    const before = await page.evaluate(() => window.savedDraft());
    await button('工作区').click();
    await button('0.5×').click();
    await button('预览多光标动效').click();
    await page.waitForFunction(
      () => Number(document.querySelector('.edit-cursor-layer')?.dataset.cursors) >= 4
    );
    assert.equal(await layer.getAttribute('data-example'), 'true');
    const ink = await layer.locator('canvas').evaluate((canvas) => {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((alpha, i) => i % 4 === 3 && alpha > 180);
    });
    assert.equal(ink, true);
    await button('跳过').click();
    await layer.waitFor({ state: 'detached' });
    await button('工作区').click();
    await page.getByLabel('显示剪辑光标').uncheck();
    assert.ok(await button('预览多光标动效').isDisabled());
    await page.reload();
    await button('工作区').click();
    assert.equal(await page.getByLabel('显示剪辑光标').isChecked(), false);
    assert.equal(await button('0.5×').getAttribute('aria-pressed'), 'true');
    await page.getByLabel('显示剪辑光标').check();
    await button('预览多光标动效').click();
    await button('跳过').waitFor();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await button('工作区').click();
    await page.getByText('系统已开启减少动态效果，光标动画暂停。').waitFor();
    assert.deepEqual(await page.evaluate(() => window.savedDraft()), before);
    assert.equal(
      await page.evaluate(() =>
        window.handled.some((x) => ['save_editor_project', 'complete_llm_edit'].includes(x))
      ),
      false
    );
  }));
test('取消确认不演示，AI 两项并行动画可提前停止，应用与撤销各一步', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    await page.getByLabel('剪辑要求', { exact: true }).fill('调音和改字幕');
    await button('发送剪辑要求').click();
    await button('应用选中').click();
    await button('取消').click();
    assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
    await button('应用选中').click();
    await button('确认').click();
    await page.waitForFunction(
      () => Number(document.querySelector('.edit-cursor-layer')?.dataset.cursors) === 2
    );
    await button('跳过').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === -3);
    assert.equal(await page.evaluate(() => window.savedDraft().editing.captions[1].text), '新的第二句');
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === 0);
    assert.equal(await page.evaluate(() => window.savedDraft().editing.captions[1].text), '第二句');
    assert.ok(await button('撤销').isDisabled());
    assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
    assert.equal(
      await page.evaluate(() => window.handled.filter((n) => n === 'check_editor_revision').length),
      1
    );
  }));
test('Mac 访客能发现无界面 MCP，打开、退出面板均不读取凭据或改变授权', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('无界面 MCP').click();
      await page.getByText(/访客不能管理或使用无界面授权/).waitFor();
      assert.equal(await button('检查本机授权').count(), 0);
      await page.keyboard.press('Escape');
      await page.locator('.headless-body').waitFor({ state: 'detached' });
      assert.deepEqual(
        await page.evaluate(() =>
          window.handled.filter((name) =>
            ['load_login_session', 'headless_access', 'editing_integration'].includes(name)
          )
        ),
        []
      );
    },
    false,
    false,
    { macMode: 'guest' }
  ));

test('Mac 已授权的冷启动交接只打开指定版本，管理面板确认前不改权限，弹窗期间不切换工程', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.waitForFunction(() => window.handoffLog.includes('loaded'));
      assert.deepEqual(
        await page.evaluate(() =>
          window.handoffLog.filter((step) => ['loaded', 'check', 'reject'].includes(step))
        ),
        ['check', 'loaded']
      );
      assert.equal(
        await page.evaluate(() => window.handled.filter((name) => name === 'open_editor_project').length),
        1
      );
      await button('无界面 MCP').click();
      await button('检查本机授权').click();
      await button('授权工程清单').click();
      await button('取消').click();
      assert.deepEqual(await page.evaluate(() => window.grantLog), [
        { workspaceId: 'test', checkKeychain: true },
      ]);
      await page.evaluate(() => window.wakeHandoff());
      await page.waitForFunction(() => window.handoffLog.includes('reject'));
      await button('授权工程清单').click();
      await button('确认授权工程清单').click();
      await button('授权工程读写').waitFor();
      await page.locator('.headless-body summary').click();
      const config = JSON.parse(await page.locator('.headless-body pre').innerText());
      assert.deepEqual(config.mcpServers['lycheecut-headless'].args, ['--stdio', '--headless']);
      await button('撤销全部无界面授权').click();
      await button('确认撤销全部无界面授权').click();
      await button('授权工程清单').waitFor();
      assert.deepEqual(await page.evaluate(() => window.grantLog.filter((args) => 'enabled' in args)), [
        { workspaceId: 'test', enabled: true, edit: false },
        { workspaceId: 'test', enabled: false },
      ]);
      await page
        .locator('.headless-access')
        .getByRole('button', { name: '关闭', exact: true })
        .last()
        .click();
    },
    false,
    false,
    { macMode: 'handoff' }
  ));

test('Windows MCP 绑定真实帧数和脱敏选区，正文及历史开关关闭时拒绝相关请求', (t) =>
  exercise(
    t,
    async ({ page }) => {
      await page.waitForFunction(() => window.lastBinding?.selection?.clips?.length > 0);
      const binding = await page.evaluate(() => window.lastBinding);
      assert.equal(binding.selection.durationFrames, 300);
      assert.doesNotMatch(JSON.stringify(binding.selection), /fixture|这是开头|\.mp4/);
      const results = await page.evaluate(async () => [
        await window.mcpCall('get_project_status'),
        await window.mcpCall('read_script'),
        await window.mcpCall('get_operation_receipt', { operationId: crypto.randomUUID() }),
      ]);
      assert.equal(results[0].timelineEmpty, false);
      assert.deepEqual(results.slice(1), [{ code: 'permission_denied' }, { code: 'permission_denied' }]);
    },
    true,
    false,
    { limited: 'script' }
  ));

test('Windows MCP 只读安装偏好拒绝写请求，未触发素材导入', (t) =>
  exercise(
    t,
    async ({ page }) => {
      await page.waitForFunction(() => window.lastBinding?.selection?.clips?.length > 0);
      assert.deepEqual(
        await page.evaluate(() =>
          window.mcpCall('request_import_media', {
            operationId: crypto.randomUUID(),
            filePaths: ['/fixture/import.mp4'],
          })
        ),
        { code: 'permission_denied' }
      );
      assert.ok(await page.evaluate(() => !window.handled.includes('import_library_media_files')));
    },
    true,
    false,
    { limited: 'read' }
  ));

test('外部 MCP 上轨使用单光标，结束后停留，撤销后移除', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
      const job = await page.evaluate(() =>
        window.mcpCall('request_import_media', {
          operationId: crypto.randomUUID(),
          filePaths: ['/fixture/import.mp4'],
        })
      );
      assert.ok(job.jobId, JSON.stringify(job));
      const layer = page.locator('.edit-cursor-layer[data-agent=MCP]');
      await layer.waitFor();
      await page.locator('.edit-cursor-layer[data-parked=true]').waitFor();
      assert.equal(await layer.getAttribute('data-cursors'), '1');
      assert.equal(
        await page.evaluate(
          () => window.handled.filter((name) => name === 'import_library_media_files').length
        ),
        1
      );
      await button('撤销').click();
      await layer.waitFor({ state: 'detached' });
    },
    true
  ));
test('MCP 字幕候选在真实应用前不出现光标，重复 operationId 不重复写入', (t) =>
  exercise(
    t,
    async ({ page }) => {
      await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
      const proposed = await page.evaluate(async () => {
        const job = await window.mcpCall('preview_caption_style', {
          operationId: crypto.randomUUID(),
          style: { fontSize: 58 },
        });
        if (!job.jobId) return job;
        return window.mcpCall('get_job', { jobId: job.jobId });
      });
      assert.ok(proposed.candidateId, JSON.stringify(proposed));
      await page.locator('button:enabled').filter({ hasText: '应用字幕样式修改' }).first().waitFor();
      assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
      const response = await page.evaluate(async (candidateId) => {
        const args = { candidateId, operationId: crypto.randomUUID() };
        const first = await window.mcpCall('request_apply_edits', args);
        const again = await window.mcpCall('request_apply_edits', args);
        return { first, again };
      }, proposed.candidateId);
      assert.ok(response.first.jobId, JSON.stringify(response));
      assert.equal(response.again.jobId, response.first.jobId);
      await page.locator('.edit-cursor-layer[data-agent=MCP]').waitFor();
      await page.waitForFunction(() => window.savedDraft().editing.caption_style?.font_size === 58);
      assert.equal(
        await page.evaluate(() => window.handled.filter((name) => name === 'check_editor_revision').length),
        1
      );
    },
    true
  ));
test('禁用光标后应用和撤销仍完整，开启后切换时间线会清除动画', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工作区').click();
    await page.getByLabel('显示剪辑光标').uncheck();
    await page.keyboard.press('Escape');
    await button('文稿精剪').click();
    await page.getByLabel('选择第 1 句', { exact: true }).check();
    await button('剪掉选中').click();
    await button('应用删句').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions.length === 1);
    assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions.length === 2);
    await button('工作区').click();
    await page.getByLabel('显示剪辑光标').check();
    await button('预览多光标动效').click();
    await button('跳过').waitFor();
    await button('+ 新时间线').click();
    await page.getByRole('tab', { name: '时间线 2', exact: true }).waitFor();
    assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
  }));
test('多轨展开时自动收回，原来的点击和键盘操作继续可用', (t) =>
  exercise(t, async ({ page, button }) => {
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await button('工作区').click();
    await button('2×').click();
    await button('预览多光标动效').click();
    await page.locator('.edit-cursor-layer canvas').waitFor();
    await page.locator('.edit-cursor-layer').waitFor({ state: 'detached' });
    assert.ok(await button('撤销').isDisabled());
    await button('收起多轨').click();
    assert.ok(await page.getByLabel('简览播放头').isVisible());
  }));

// 同一工程含视频、派生原声、两段独立配乐和真实间隙。定位按实际渲染后的轨道宽度换算。
function timelineCase(t, action) {
  return exercise(
    t,
    async ({ page, button, open }) => {
      await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
      if (await button('展开多轨').isVisible()) await button('展开多轨').click();
      const menu = page.locator('.timeline-context-popover');
      const cmd = (name) => page.getByRole('menuitem', { name, exact: true });
      const click = (name) => cmd(name).click();
      const right = async (el, fraction) => {
        const position =
          fraction === undefined
            ? undefined
            : {
                x: (await el.boundingBox()).width * fraction,
                y: Math.min((await el.boundingBox()).height - 6, 26),
              };
        await el.click({ button: 'right', position });
        await page.locator('[data-popup-layer]').first().waitFor();
      };
      const video = page.locator('.editor-track-row.video .editor-track-clip').first();
      const linked = page.locator('.editor-track-row.audio [data-track="v1"] .editor-track-clip').first();
      const lane = page.locator('.editor-track-row.audio [data-track="a1"]').first();
      const music = lane.locator('.editor-track-clip');
      const ruler = page.locator('.ruler-scale').first();
      const initial = await ruler.evaluate((el) => {
        const scroll = el.closest('.editor-time-scroll');
        const head = el.closest('.editor-ruler')?.querySelector('.track-label');
        return [el.getBoundingClientRect().width, scroll.clientWidth - head.getBoundingClientRect().width];
      });
      assert.ok(
        Math.abs(initial[0] - initial[1]) <= 1,
        '展开第一帧就要按可见区域适配时间线 ' + initial.join(' / ')
      );
      const esc = () => page.keyboard.press('Escape');
      const saved = () => page.evaluate(() => window.savedDraft().timeline);
      const writes = () =>
        page.evaluate(() => window.handled.filter((name) => name === 'save_editor_project').length);
      await action({
        page,
        button,
        open,
        menu,
        cmd,
        click,
        right,
        video,
        linked,
        lane,
        music,
        ruler,
        esc,
        saved,
        writes,
      });
    },
    false,
    true
  );
}
test('右键 · 鼠标和播放头分割分别命中第 210、60 帧，取消不写入', (t) =>
  timelineCase(t, async ({ page, button, menu, cmd, click, right, video, ruler, esc, writes }) => {
    const before = await writes();
    await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.2, y: 12 } });
    await page
      .locator('.editor-playback')
      .getByText(/00:00:02:00/)
      .first()
      .waitFor();
    await right(video, 0.7);
    assert.match(await cmd('在此处分割').innerText(), /00:00:07:00/);
    assert.match(await cmd('在播放头分割').innerText(), /00:00:02:00/);
    await esc();
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await writes(), before);
    await right(video, 0.7);
    await click('在播放头分割');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 60);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 300);
    await right(video, 0.7);
    await click('在此处分割');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 210);
  }));
test('右键 · 原声只静音，键盘删除受保护，分离重链沿用时间和音量，撤销可恢复', (t) =>
  timelineCase(t, async ({ page, button, cmd, click, right, linked, video, esc, saved, writes }) => {
    const before = await writes();
    await right(linked, 0.2);
    assert.equal(await cmd('移除画面和原声').count(), 0);
    await click('音画一起编辑');
    await click('移除画面和原声');
    await click('取消');
    await linked.focus();
    await page.keyboard.press('Delete');
    assert.equal(await writes(), before);
    await right(linked, 0.2);
    await click('仅静音本段原声');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].audioMuted === true);
    assert.equal((await saved()).clips[0].duration, 300);
    await right(linked, 0.2);
    await click('恢复本段声音');
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].audioMuted);
    await right(linked, 0.2);
    await click('调整本段原声音量');
    await page.getByRole('spinbutton', { name: '片段增益' }).fill('-7');
    await click('应用音量');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === -7);
    await right(linked, 0.2);
    await click('分离音频');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 4);
    const detached = (await saved()).clips.find((c) => c.detachedFrom === 'clip01');
    assert.deepEqual([detached.in, detached.duration, detached.start, detached.volume_db], [0, 300, 0, -7]);
    assert.equal(await linked.count(), 0);
    await right(video, 0.5);
    await click('重新链接音画');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.equal((await saved()).clips[0].volume_db, -7);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].audioDetached);
    await right(video, 0.4);
    await esc();
  }));
test('右键 · 片间空隙、尾部空白和淡变手柄按真实命中展示，闭合前有确认', (t) =>
  timelineCase(t, async ({ page, button, menu, cmd, click, right, lane, music, esc, writes }) => {
    const before = await writes();
    await right(music.first().locator('.clip-fade-handle.head'));
    assert.equal(await menu.getAttribute('aria-label'), '淡入手柄');
    assert.ok(await cmd('平滑').isEnabled());
    await esc();
    await right(lane, 0.8);
    assert.equal(await cmd('闭合此间隙').count(), 0);
    assert.equal(await cmd('闭合本轨全部间隙…').count(), 0);
    await page
      .locator('.preview-picture')
      .first()
      .click({ position: { x: 10, y: 10 } });
    await menu.waitFor({ state: 'hidden' });
    await right(lane, 0.3);
    assert.match(await cmd('闭合此间隙').innerText(), /2.00 秒/);
    await click('闭合此间隙');
    const dialog = page.getByRole('dialog', { name: '确认波纹操作' });
    await dialog.getByText('取消').click();
    assert.equal(await writes(), before);
    await right(lane, 0.3);
    await click('闭合此间隙');
    await dialog.getByText('确认闭合').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 60);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 120);
  }));
test('右键 · Shift 多选可确认归一化并一次撤销，点选区外换选，粘贴保留落点', (t) =>
  timelineCase(t, async ({ page, button, menu, cmd, click, right, video, lane, music, esc, saved }) => {
    await music.first().click({ position: { x: 60, y: 26 } });
    await music.last().click({ position: { x: 60, y: 26 }, modifiers: ['Shift'] });
    await right(music.first(), 0.5);
    assert.match(await menu.innerText(), /已选 2 段/);
    assert.equal(await cmd('在此处分割').count(), 0);
    await click('声音处理');
    await click('峰值归一化');
    await button('应用峰值归一化').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips.filter((c) => c.volume_db === 9).length === 2
    );
    assert.equal((await saved()).clips[0].volume_db, 0);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips.every((c) => !c.volume_db));
    await right(video, 0.56);
    assert.doesNotMatch(await menu.innerText(), /已选 2 段/);
    await esc();
    await right(music.first(), 0.5);
    await click('片段编辑');
    await click('复制片段');
    await right(lane, 0.7);
    await click('粘贴到此处');
    await page.waitForFunction(() =>
      window.savedDraft().timeline.clips.some((c) => c.track === 'a1' && c.start === 210 && c.duration === 60)
    );
  }));
test('右键 · 键盘打开与关闭、窄窗避让，选段送入 AI 前没有写入或模型请求', (t) =>
  timelineCase(t, async ({ page, menu, click, right, video, esc, writes }) => {
    const before = await writes();
    await video.focus();
    await page.keyboard.press('Shift+F10');
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await menu.getByText('构图与运动', { exact: true }).waitFor();
    await page.keyboard.press('ArrowLeft');
    await esc();
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await video.evaluate((el) => el === document.activeElement));
    await page.setViewportSize({ width: 850, height: 720 });
    await page.waitForFunction(
      () =>
        document.querySelector('.editor-track-row.video .editor-track-clip').getBoundingClientRect().right <=
        window.innerWidth
    );
    await right(video, 0.93);
    const bounds = await menu.boundingBox();
    assert.ok(
      bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 850 && bounds.y + bounds.height <= 720
    );
    await click('AI 剪辑');
    await click('对这段提要求');
    const card = page.locator('.local-edit-intent');
    await card.waitFor();
    assert.match(await card.innerText(), /已选 1 段/);
    assert.equal(await writes(), before);
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
  }));
test('右键 · 轨头改名、锁轨与录音取消，未点击开始不请求麦克风', (t) =>
  timelineCase(t, async ({ page, menu, cmd, click, right, music, esc, writes }) => {
    const audio = page.locator('.editor-track-row.audio:has([data-track="a1"]) .track-label').first();
    const linked = page.locator('.editor-track-row.audio:has([data-track="v1"]) .track-label').first();
    await right(linked);
    assert.equal(await cmd('删除空轨道').count(), 0);
    await esc();
    await right(audio);
    await click('重命名轨道…');
    const form = page.locator('.track-settings');
    await form.getByLabel('轨道名称').fill('片头音乐');
    await form.getByText('保存', { exact: true }).click();
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].name === '片头音乐');
    await right(audio);
    await click('锁定轨道');
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].locked);
    await right(music.first(), 0.43);
    assert.ok(await cmd('移除音频').isDisabled());
    assert.match(await menu.innerText(), /解锁/);
    await esc();
    await right(audio);
    await click('解锁轨道');
    await page.waitForFunction(() => !window.savedDraft().timeline.tracks[1].locked);
    const before = await writes();
    await right(audio);
    await click('录旁白…');
    await page.getByText('麦克风未开启', { exact: true }).waitFor();
    await page.locator('dialog[open]').getByText('取消', { exact: true }).click();
    assert.equal(await writes(), before);
  }));
test('右键 · 素材库定位和声音检查器打开对应分组，音乐卡点预选当前片段', (t) =>
  timelineCase(t, async ({ page, click, right, video, linked, music, writes }) => {
    const before = await writes();
    await right(video, 0.44);
    await click('在素材库中定位');
    await page.locator('.media-library-item[data-selected=true][aria-label="片头.mp4"]').waitFor();
    await right(linked, 0.44);
    await click('声音处理');
    await click('三段均衡…');
    await page.locator('.clip-fold[aria-label="三段均衡"][aria-expanded=true]').waitFor();
    await right(music.last(), 0.56);
    await click('音乐卡点…');
    await page
      .locator('[data-popup-layer]')
      .getByText(/00:00:04:00/)
      .first()
      .waitFor();
    assert.equal(await writes(), before);
  }));

test('右键 · 场景候选只切勾选位置，同源剪点可合并，保时长替换保留位置', (t) =>
  timelineCase(t, async ({ page, button, cmd, click, right, video, saved, writes }) => {
    const before = await writes();
    await right(video, 0.5);
    await click('按场景切分');
    await cmd('确认切分 2 处').waitFor();
    await click('00:00:03:00');
    assert.equal(await writes(), before);
    await click('确认切分 1 处');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 180);
    const second = page.locator('.editor-track-row.video .editor-track-clip').nth(1);
    await second.click({ position: { x: 30, y: 26 }, modifiers: ['Meta'] });
    await right(video, 0.4);
    await click('片段编辑');
    await click('合并相邻片段');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 300);
    await right(video, 0.48);
    await click('片段编辑');
    await click('保时长替换');
    await click('镜头二.mp4');
    await click('确认替换');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].asset === 'asset_spare');
    assert.deepEqual(
      (await saved()).clips.slice(0, 1).map((clip) => [clip.start, clip.in, clip.duration]),
      [[0, 0, 300]]
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].asset === 'asset_test');
  }));
test('右键 · 在标尺设置入出点并进入导出选区，不直接导出', (t) =>
  timelineCase(t, async ({ page, click, right, ruler, cmd }) => {
    await right(ruler, 0.2);
    await click('设为入点');
    await page.waitForFunction(() => window.savedDraft().timeline.inFrame === 60);
    await right(ruler, 0.7);
    await click('设为出点');
    await page.waitForFunction(() => window.savedDraft().timeline.outFrame === 211);
    await right(ruler, 0.3);
    await cmd('导出选区…').waitFor();
    await click('导出选区…');
    await page.getByRole('group', { name: '本次导出' }).waitFor();
    assert.ok(await page.getByText('导出所选版本', { exact: true }).first().isVisible());
  }));
test('右键 · 独立音轨的 AI 调音只传当前片段，确认后一次写入并可撤销', (t) =>
  timelineCase(t, async ({ page, button, click, right, music, writes, saved }) => {
    const before = await writes();
    await right(music.last(), 0.5);
    await click('AI 剪辑');
    await click('AI 优化声音');
    const card = page.locator('.local-edit-intent');
    await card.waitFor();
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
    await button('发送剪辑要求').click();
    await page.locator('.local-edit-candidate').waitFor();
    const snapshot = await page.evaluate(() => window.lastSelection);
    assert.deepEqual([snapshot.clips.length, snapshot.captions.length, snapshot.assets.length], [1, 0, 1]);
    assert.doesNotMatch(JSON.stringify(snapshot), /fixture|clip01|asset_test|music1|片头\.mp4/);
    assert.equal(await writes(), before);
    await button('应用选中').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].volume_db === -4);
    assert.deepEqual(
      (await saved()).clips.map((clip) => clip.volume_db),
      [0, 0, -4]
    );
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'complete_llm_edit').length),
      1
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].volume_db === 0);
  }));
test('右键 · 原声的画面移除需二次确认，撤销后保留独立配乐和原声', (t) =>
  timelineCase(t, async ({ page, button, click, right, linked, music, video }) => {
    await right(linked, 0.42);
    await click('音画一起编辑');
    await click('移除画面和原声');
    await click('确认移除画面和原声');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 2);
    assert.equal(await music.count(), 2);
    assert.equal(await video.count(), 0);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.ok(await linked.isVisible());
    assert.ok(await video.isVisible());
  }));
test('右键 · 批量闭合显示移动和保留轨道，撤销后可单独粘贴音频属性', (t) =>
  timelineCase(t, async ({ page, button, click, right, lane, music, menu, saved }) => {
    await right(lane, 0.3);
    await click('闭合本轨全部间隙…');
    const summary = await menu.innerText();
    assert.match(summary, /向前移动 · 音频 1/);
    assert.match(summary, /位置不变 · 视频 1/);
    await click('确认闭合全部间隙');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 60);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 120);
    await right(music.first(), 0.4);
    await click('片段音量');
    await page.getByRole('spinbutton', { name: '片段增益' }).fill('-8');
    await click('应用音量');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].volume_db === -8);
    await right(music.first(), 0.6);
    await click('复制与粘贴属性');
    await click('复制音频属性');
    await right(music.last(), 0.6);
    await click('复制与粘贴属性');
    await click('粘贴音频属性');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].volume_db === -8);
    assert.deepEqual(
      (await saved()).clips.map((c) => [c.start, c.volume_db]),
      [
        [0, 0],
        [0, -8],
        [120, -8],
      ]
    );
  }));
test('右键 · 分离原声与轨道外观保存重开后仍可重链，切换时间线清掉旧菜单', (t) =>
  timelineCase(t, async ({ page, button, open, click, right, linked, video, menu, saved }) => {
    const audio = page.locator('.editor-track-row.audio:has([data-track="a1"]) .track-label').first();
    await right(audio);
    await click('轨道高度与色标…');
    const form = page.locator('.track-settings');
    await form.getByRole('spinbutton').fill('86');
    await button('绿色').click();
    await form.getByText('保存', { exact: true }).click();
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].height === 86);
    await right(linked, 0.34);
    await click('分离音频');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 4);
    await open();
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await video.waitFor();
    assert.equal((await saved()).tracks[1].height, 86);
    assert.equal(await linked.count(), 0);
    await right(video, 0.42);
    await click('重新链接音画');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.ok(await linked.isVisible());
    await right(video, 0.56);
    await button('+ 新时间线').click();
    await menu.waitFor({ state: 'hidden' });
    await page.getByRole('tab', { name: '时间线 2', exact: true }).waitFor();
  }));

// 验证时间线指针捕获、跨层选区和精剪操作。真实交互通过工作区，媒体桥仍在本进程模拟。
test('精剪 · 框选保留选区并整体拖动，编组、逐帧微调和撤销分别独立', (t) =>
  timelineCase(t, async ({ page, button, lane, music, saved, writes }) => {
    const l = await lane.boundingBox();
    const pt = (f, y) => page.mouse.move(l.x + l.width * f, l.y + y, { steps: 6 });
    const before = await writes();
    await pt(0.73, 34);
    await page.mouse.down();
    await pt(0.068, 8);
    assert.equal(await page.locator('.timeline-marquee').count(), 1);
    assert.equal(await lane.locator('.selected').count(), 2);
    await page.mouse.up();
    assert.equal(await writes(), before);
    await pt(0.13, 29);
    await page.mouse.down();
    await pt(0.23, 29);
    await page.mouse.up();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].start === 30);
    assert.deepEqual(
      (await saved()).clips.map((c) => c.start),
      [0, 30, 150]
    );
    await music.first().focus();
    await page.keyboard.press('Control+g');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].groupId);
    const clips = (await saved()).clips;
    assert.equal(clips[1].groupId, clips[2].groupId);
    await music.last().click({ position: { x: 40, y: 26 } });
    await page.keyboard.press('Alt+ArrowRight');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].start === 31);
    assert.equal((await saved()).clips[2].start, 151);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 150);
    await music.first().focus();
    await page.keyboard.press('Control+Shift+G');
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[1].groupId);
    assert.equal((await saved()).clips[2].groupId, undefined);
  }));
test('精剪 · 跨轨复合片段折叠、展开、保存重开和拆开保留素材及时间', (t) =>
  timelineCase(t, async ({ page, button, open, right, click, music, video, saved }) => {
    const old = await saved();
    await music.first().click({ position: { x: 40, y: 26 } });
    await video.click({ position: { x: 140, y: 26 }, modifiers: ['Meta'] });
    await right(video, 0.7);
    await click('创建复合片段');
    await page.getByLabel('复合片段名称').fill('开头画面与配乐');
    await click('确认创建复合片段');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].compoundId);
    const strip = page.locator('.compound-strip').first();
    await strip.waitFor();
    assert.match(await strip.innerText(), /开头画面与配乐/);
    assert.equal(await video.count(), 0);
    await strip.dblclick();
    await video.waitFor();
    assert.equal(await music.count(), 2);
    await button('收起开头画面与配乐').click();
    assert.equal(await video.count(), 0);
    await open();
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await strip.waitFor();
    await right(strip, 0.48);
    await click('拆开复合片段');
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].compoundId);
    assert.deepEqual((await saved()).clips, old.clips);
  }));
test('精剪 · Q/W 修剪只在确认后写入，保留选区并移动相应字幕', (t) =>
  timelineCase(t, async ({ page, button, ruler, video, saved, writes }) => {
    const ready = () => page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const seek = async (f, code) => {
      await ready();
      await ruler.click({ position: { x: (await ruler.boundingBox()).width * f, y: 10 } });
      await page.locator('.editor-playback').getByText(code).first().waitFor();
      // 时码会先显示目标帧。播放器确认定位后，Q/W 才能作用于真实播放头。
      await page.locator('.editor-playhead:not(.pending)').first().waitFor();
      await ready();
    };
    const before = await writes();
    await video.click({ position: { x: 120, y: 25 } });
    await seek(0.08, /00:00:00:24/);
    await page.keyboard.press('q');
    const dialog = page.getByRole('dialog', { name: '确认波纹操作' });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /波纹修剪片头/);
    await page.keyboard.press('Escape');
    assert.equal(await writes(), before);
    await video.focus();
    await page.keyboard.press('q');
    await button('确认修剪').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 276);
    const cut = (await saved()).clips[0];
    assert.deepEqual([cut.id, cut.start, cut.in], ['clip01', 0, 24]);
    assert.equal(
      await page.evaluate(() => Math.round(window.savedDraft().editing.captions[0].start * 30)),
      6
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 300);
    await video.click({ position: { x: 120, y: 25 } });
    await seek(0.8, /00:00:08:00/);
    await page.keyboard.press('w');
    await button('确认修剪').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 240);
    assert.equal((await saved()).clips[0].in, 0);
  }));
test('精剪 · 展开原声后独立拖动片头，重新对齐并重链不改画面', (t) =>
  timelineCase(t, async ({ page, right, click, cmd, ruler, video, saved }) => {
    await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.22, y: 10 } });
    await right(video, 0.48);
    await click('展开音频 · J/L 剪辑');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.some((c) => c.splitLinked));
    const id = (await saved()).clips.find((c) => c.splitLinked).id;
    const sound = page.locator('.editor-track-row [data-motion-clip="' + id + '"]').first();
    await sound.scrollIntoViewIfNeeded();
    const rect = await sound.locator('.clip-trim.left').boundingBox();
    await page.mouse.move(rect.x + 2, rect.y + 12);
    await page.mouse.down();
    await page.mouse.move(rect.x + 85, rect.y + 12, { steps: 9 });
    await page.mouse.up();
    await page.waitForFunction(() => window.savedDraft().timeline.clips.find((c) => c.splitLinked).start > 0);
    const clips = (await saved()).clips;
    assert.deepEqual([clips[0].in, clips[0].start, clips[0].duration], [0, 0, 300]);
    await right(sound, 0.61);
    assert.ok(await cmd('重新链接音画').isDisabled());
    await click('将原声对齐画面');
    await click('确认对齐原声');
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips.find((c) => c.splitLinked).duration === 300
    );
    await right(sound, 0.61);
    await click('重新链接音画');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.equal((await saved()).clips[0].audioDetached, undefined);
  }));
test('精剪 · 滑移预览与独立配乐的恒定变速分别可撤销', (t) =>
  timelineCase(t, async ({ page, button, music, right, click, saved, writes }) => {
    const before = await writes();
    await right(music.first(), 0.4);
    await click('精确修剪');
    await page.getByLabel('修剪帧数').fill('12');
    assert.equal(await writes(), before);
    await button('应用修剪').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].in === 12);
    assert.deepEqual(
      (await saved()).clips.slice(1).map((c) => [c.start, c.duration]),
      [
        [0, 60],
        [120, 60],
      ]
    );
    await right(music.first(), 0.6);
    await click('变速与倒放…');
    await page.getByLabel('恒定倍率').fill('2');
    await button('应用变速').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].duration === 30);
    const clip = (await saved()).clips[1];
    assert.deepEqual([clip.sourceDuration, clip.in], [60, 12]);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].duration === 60);
    assert.equal((await saved()).clips[1].in, 12);
  }));
test('精剪 · 播放头添加缩放关键帧，曲线参数与数值写入同一片段', (t) =>
  timelineCase(t, async ({ page, button, video, right, click, ruler, saved }) => {
    await right(video, 0.3);
    await click('关键帧与曲线…');
    await button('添加关键帧').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].effects?.keyframes);
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.5, y: 10 } });
    await button('添加关键帧').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale.length === 2
    );
    const scale = page.getByLabel('缩放（%）', { exact: true });
    await scale.fill('142');
    await scale.press('Enter');
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale[1].value === 142
    );
    await button('上一个关键帧').click();
    await button('贝塞尔').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale[0].curve === 'bezier'
    );
    const points = (await saved()).clips[0].effects.keyframes.scale;
    assert.deepEqual(
      points.map((p) => [p.frame, p.value]),
      [
        [0, 100],
        [150, 142],
      ]
    );
    assert.equal(await video.locator('.timeline-key').count(), 2);
    const first = page.locator('.keyframe-handle').first();
    await first.scrollIntoViewIfNeeded();
    const box = await first.boundingBox();
    const drag = async () => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - 16, box.y + box.height / 2 - 22, { steps: 8 });
    };
    await drag();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.deepEqual((await saved()).clips[0].effects.keyframes.scale[0].ease, points[0].ease);
    await drag();
    await page.mouse.up();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale[0].ease[1] > 0.1
    );
    await button('撤销').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale[0].ease[1] === 0.1
    );
  }));
test('精剪 · 新建调整层可取消，保存、开关和撤销不改原视频属性', (t) =>
  timelineCase(t, async ({ page, button, saved, writes }) => {
    const before = await writes(),
      original = await saved();
    const show = async () => {
      await button('添加轨道').click();
      await button('添加调整图层').click();
    };
    await show();
    await page.getByLabel('图层名称').fill('取消稿');
    await page.keyboard.press('Escape');
    assert.equal(await writes(), before);
    await show();
    const panel = page.getByRole('dialog', { name: '新建调整图层' });
    await panel.getByLabel('图层名称').fill('傍晚');
    await panel.getByLabel('时长（帧）').fill('120');
    await panel.getByLabel('曝光数值').fill('0.5');
    await panel.getByLabel('曝光数值').press('Tab');
    await button('保存图层').click();
    await page.waitForFunction(() => window.savedDraft().timeline.adjustments?.length === 1);
    const current = await saved();
    assert.deepEqual(current.clips, original.clips);
    assert.equal(current.adjustments[0].effects.exposure, 0.5);
    assert.equal(current.adjustments[0].duration, 120);
    await page
      .getByRole('button', { name: /编辑调整图层 傍晚/ })
      .first()
      .click();
    await page.locator('label.ui-switch').filter({ hasText: '启用图层' }).click();
    await button('保存图层').click();
    await page.waitForFunction(() => window.savedDraft().timeline.adjustments[0].disabled);
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.adjustments[0].disabled);
  }));

// 音频面板的真实点击、播放头位置、历史写入和封装后的原生命令，音频测量数字由测试桥注入。
test('混音 · 播放头驱动左右声道，主输出与指定音轨分别导出，取消不写工程', (t) =>
  timelineCase(t, async ({ page, button, ruler, esc, writes }) => {
    const before = await writes();
    await button('调音台').click();
    const meter = page.getByRole('meter', { name: '主输出 L 电平' });
    await meter.waitFor();
    const value = Number(await meter.getAttribute('aria-valuenow'));
    assert.ok(Math.abs(value - 20 * Math.log10(0.6)) < 0.01);
    const mixer = page.locator('.audio-mixer');
    const frame = await mixer.boundingBox(),
      preview = await page.locator('.preview-picture').first().boundingBox();
    assert.ok(frame.x >= preview.x + preview.width - 1);
    await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.6, y: 10 } });
    await page.waitForFunction(
      () => Number(document.querySelector('[aria-label="主输出 L 电平"]')?.getAttribute('aria-valuenow')) > 1
    );
    assert.equal(await page.evaluate(() => window.audioCalls.length), 1);
    await page.evaluate(() => {
      window.cancelWave = true;
    });
    await button('主输出 导出 WAV').click();
    await mixer.getByText('已取消导出', { exact: true }).waitFor();
    await page.evaluate(() => {
      window.cancelWave = false;
    });
    await button('选择通道 A2 音频 1').click();
    await button('A2 音频 1 导出 WAV').click();
    await mixer.getByText(/音频 1 WAV 已导出/).waitFor();
    const calls = await page.evaluate(() => window.audioCalls);
    assert.deepEqual(
      calls.filter((c) => c.mode === 'export').map((c) => c.trackId),
      [null, 'a1']
    );
    assert.equal(calls[0].workspaceId, 'test');
    assert.doesNotMatch(JSON.stringify(calls), /fixture|片头\.mp4|配乐\.wav|这是开头|asset_spare/);
    assert.equal(await writes(), before);
    await esc();
    await mixer.waitFor({ state: 'hidden' });
  }));
test('混音 · 轨头打开对应通道，声像、增益、压缩器和总线可以撤销及重开', (t) =>
  timelineCase(t, async ({ page, button, open, click, right, saved }) => {
    const header = page.locator('.editor-track-row.audio:has([data-track="a1"]) .track-label').first();
    await right(header);
    await click('在调音台中打开');
    const panel = page.locator('.audio-mixer');
    await panel.waitFor();
    const change = async (label, value) => {
      const input = page.getByLabel(label, { exact: true });
      await input.fill(value);
      await input.press('Enter');
    };
    await change('A2 音频 1 声像数值', '-35');
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].pan === -35);
    await change('A2 音频 1 增益数值', '-5.5');
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].gainDb === -5.5);
    await panel.locator('label.ui-switch').filter({ hasText: '压缩器' }).click();
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].compressor?.ratio === 3);
    await button('选择通道 主输出').click();
    await change('主输出 增益数值', '-3');
    await page.waitForFunction(() => window.savedDraft().timeline.master?.gainDb === -3);
    await button('主输出 静音').click();
    await page.waitForFunction(() => window.savedDraft().timeline.master?.muted);
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.master?.muted);
    assert.equal((await saved()).master.gainDb, -3);
    await button('关闭调音台').click();
    await open();
    await button('调音台').click();
    assert.equal(await page.getByLabel('A2 音频 1 声像数值', { exact: true }).inputValue(), '-35');
    assert.equal(await page.getByLabel('主输出 增益数值', { exact: true }).inputValue(), '-3');
  }));
test('混音 · 窄窗控制不溢出，关闭会取消旧测量，再开使用新结果', (t) =>
  timelineCase(t, async ({ page, button, writes }) => {
    const before = await writes();
    await page.setViewportSize({ width: 850, height: 720 });
    await page.evaluate(() => {
      window.deferAudio = true;
    });
    await button('调音台').click();
    await page.waitForFunction(() => window.audioCalls.length === 1);
    const box = await page.locator('.audio-mixer').boundingBox();
    const timeline = await page.locator('.studio-timeline').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 850 && box.y + box.height <= timeline.y + 1);
    await button('关闭调音台').click();
    await page.waitForFunction(() => window.handled.includes('cancel_audio_workbench'));
    await page.evaluate(() => {
      window.deferAudio = false;
    });
    await button('调音台').click();
    await page.getByRole('meter', { name: '主输出 R 电平' }).waitFor();
    assert.equal(await page.evaluate(() => new Set(window.audioCalls.map((r) => r.id)).size), 2);
    assert.equal(await writes(), before);
  }));
test('混音 · 多段 LUFS 匹配先保护真峰，调整目标不重测，确认后一次撤销', (t) =>
  timelineCase(t, async ({ page, button, music, right, click, menu, saved, writes }) => {
    const before = await writes();
    await music.first().click({ position: { x: 75, y: 26 } });
    await music.last().click({ position: { x: 75, y: 26 }, modifiers: ['Shift'] });
    await right(music.first(), 0.45);
    await click('声音处理');
    await click('响度匹配');
    await button('确认调整 2 段').waitFor();
    assert.match(await menu.innerText(), /真峰保护/);
    await page.getByLabel('目标响度（LUFS）', { exact: true }).fill('-15');
    await page.getByLabel('真峰上限（dBTP）', { exact: true }).fill('-2');
    assert.equal(await writes(), before);
    const requests = await page.evaluate(() => window.audioCalls);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].clipIds, ['music0', 'music1']);
    assert.deepEqual(Object.keys(requests[0].assets), ['asset_music']);
    await button('确认调整 2 段').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].volume_db === -3);
    assert.deepEqual(
      (await saved()).clips.map((c) => c.volume_db),
      [0, 7, -3]
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips.every((c) => !c.volume_db));
  }));
test('混音 · 波形同步必须主动分析，确认仅移动所选音频，可取消和撤销', (t) =>
  timelineCase(t, async ({ page, button, menu, music, right, click, writes, saved }) => {
    const before = await writes();
    await right(music.last(), 0.45);
    await click('按波形同步');
    assert.equal(await page.evaluate(() => window.audioCalls.length), 0);
    await button('分析波形').click();
    await button('确认移动').waitFor();
    assert.match(await menu.innerText(), /\+90 帧/);
    assert.equal(await writes(), before);
    assert.deepEqual(await page.evaluate(() => window.audioCalls[0].clipIds), ['clip01', 'music1']);
    await button('确认移动').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 90);
    assert.deepEqual(
      (await saved()).clips.map((c) => [c.start, c.in, c.duration]),
      [
        [0, 0, 300],
        [0, 0, 60],
        [90, 120, 60],
      ]
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 120);
  }));
test('混音 · 联动原声分成人声与背景声，原画面不重复发声，重开后可合并', (t) =>
  timelineCase(t, async ({ page, button, open, click, right, linked, video, saved, writes }) => {
    const before = await writes();
    await right(linked, 0.43);
    await click('人声分离');
    await click('取消');
    assert.equal(await writes(), before);
    await right(video, 0.43);
    await click('人声分离');
    await click('确认分离');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.filter((c) => c.stem).length === 2);
    const result = await saved(),
      stems = result.clips.filter((c) => c.stem);
    assert.equal(result.clips[0].audioDetached, true);
    assert.deepEqual(
      stems.map((c) => [c.stem, c.asset, c.start, c.duration]),
      [
        ['voice', 'asset_test', 0, 300],
        ['background', 'asset_test', 0, 300],
      ]
    );
    assert.notEqual(stems[0].track, stems[1].track);
    assert.equal(stems[1].stemPair, stems[0].stemPair);
    assert.ok(stems[0].stemPair);
    assert.equal(await linked.count(), 0);
    await open();
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await right(video, 0.47);
    await click('合并人声与背景声');
    await click('确认合并声部');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.ok(await linked.isVisible());
    assert.equal((await saved()).clips[0].audioDetached, undefined);
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
  }));
test('镜头导航 · 桌面保留大图、时长与文件名，折叠不改工程', (t) =>
  timelineCase(t, async ({ page, button, writes }) => {
    const before = await writes();
    const rail = page.getByRole('complementary', { name: '镜头导航' });
    const shot = page.locator('.canvas-shot').first();
    const thumbnail = shot.locator('.shot-image');
    const title = shot.locator('.shot-caption');
    await shot.locator('.shot-image img').waitFor();
    assert.equal(await shot.locator('img').evaluate((image) => image.naturalWidth), 448);
    assert.match(await title.innerText(), /片头\.mp4/);
    assert.match(await title.innerText(), /00:10/);
    for (const width of [1360, 1100, 1720]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForFunction((w) => window.innerWidth === w, width);
      const bounds = await rail.boundingBox(),
        picture = await thumbnail.boundingBox(),
        caption = await title.boundingBox();
      const preview = await page.locator('.preview-picture').first().boundingBox();
      assert.ok(bounds.width >= 200 && bounds.width <= 252);
      assert.ok(picture.width >= 130 && picture.y + picture.height <= caption.y);
      assert.ok(bounds.x + bounds.width <= preview.x);
    }
    await button('收起镜头导航').click();
    assert.ok((await rail.boundingBox()).width < 70);
    assert.equal(await shot.isVisible(), false);
    assert.ok(await button('素材').isVisible());
    assert.ok(await button('审片').isVisible());
    await button('展开镜头导航').press('Enter');
    await shot.waitFor();
    await button('素材').click();
    await button('收起素材栏').click();
    await shot.waitFor();
    assert.equal(await writes(), before);
  }));
test('镜头导航 · 多镜头滚动定位、双主题轨道和简览保留同一播放位置', (t) =>
  timelineCase(t, async ({ page, button, video, right, click, writes }) => {
    await right(video, 0.36);
    await click('按场景切分');
    await click('确认切分 2 处');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 5);
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const before = await writes();
    const last = page.locator('.canvas-shot').last();
    await last.click();
    await page.waitForFunction(
      () => document.querySelector('.canvas-shot:last-child')?.getAttribute('aria-current') === 'true'
    );
    assert.match(await page.locator('.editor-playback').innerText(), /00:00:06:00/);
    for (const theme of ['切换浅色', '切换深色']) {
      const colors = await page.evaluate(() =>
        ['video', 'audio', 'captions'].map((kind) => {
          const node = document.querySelector('.editor-track-row.' + kind + ' .editor-track-clip');
          const style = getComputedStyle(node);
          const lum = (value) =>
            value
              .match(/[0-9.]+/g)
              .slice(0, 3)
              .map(Number)
              .map((x) => x / 255)
              .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
              .reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
          const a = lum(style.color),
            b = lum(style.backgroundColor);
          return {
            color: style.backgroundColor,
            contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          };
        })
      );
      assert.equal(new Set(colors.map((s) => s.color)).size, 3);
      assert.ok(
        colors.every((s) => s.contrast > 4.5),
        JSON.stringify(colors)
      );
      await button(theme).click();
    }
    await button('收起多轨').click();
    const picture = await page.locator('.overview-video').boundingBox(),
      wave = await page.locator('.overview-audio').boundingBox();
    assert.ok(picture.y + picture.height <= wave.y);
    assert.equal(await page.getByLabel('简览播放头').inputValue(), '180');
    assert.equal(await writes(), before);
  }));

// 固定栏、时间线和监视器共用同一份工程；改变布局只影响显示。
test('工作台 · 打开工程默认多轨，窄窗优先预览，按需展开左右栏', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const video = page.locator('.preview-picture iframe');
    const src = await video.getAttribute('src');
    await button('收起多轨').waitFor();
    await page.locator('.studio-tracks').waitFor();
    const rail = page.locator('.canvas-rail'),
      inspector = page.locator('.camera-palette');
    const requests = await page.evaluate(() => window.handled.filter((x) => x === 'start_render').length);
    const check = async (width, height) => {
      await page.setViewportSize({ width, height });
      // CSS 会先隐藏侧栏，等工作区收到尺寸变化并同步预览边距后再量布局。
      const sidebars = width > 980;
      await page.locator(`.studio-editor[data-rail="${sidebars}"][data-palette="${sidebars}"]`).waitFor();
      await rail.waitFor({ state: width <= 980 ? 'hidden' : 'visible' });
      await inspector.waitFor({ state: width <= 980 ? 'hidden' : 'visible' });
      const layout = await page.evaluate(() => {
        const size = (s) => document.querySelector(s).getBoundingClientRect();
        const viewer = size('.workbench-preview'),
          screen = size('.preview-picture'),
          transport = size('.editor-playback'),
          tracks = size('.studio-timeline');
        return {
          width: viewer.width,
          viewerBottom: viewer.bottom,
          pictureBottom: screen.bottom,
          toolsTop: transport.top,
          tracks: tracks.top,
          overflow: [
            '.studio-editor',
            '.workbench-toolbar',
            '.editor-playback',
            '.editor-time-tools',
            '.timeline-edit-tools',
          ].map((s) => {
            const el = document.querySelector(s);
            return el.scrollWidth - el.clientWidth;
          }),
        };
      });
      assert.ok(
        layout.overflow.every((x) => x <= 1),
        width + ' 溢出 ' + JSON.stringify(layout)
      );
      assert.ok(layout.pictureBottom <= layout.toolsTop + 1 && layout.viewerBottom <= layout.tracks);
      if (width <= 980) assert.ok(layout.width >= width - 2);
      else {
        const l = await rail.boundingBox(),
          r = await inspector.boundingBox();
        assert.ok(Math.abs(l.y - r.y) <= 1 && Math.abs(l.height - r.height) <= 1);
      }
    };
    for (const width of [1440, 1180, 981, 960, 850, 760]) await check(width, 760);
    await button('素材库').click();
    await button('收起素材栏').waitFor();
    await page.keyboard.press('Escape');
    await button('收起素材栏').waitFor({ state: 'hidden' });
    await button('片段属性').click();
    await page.getByRole('tablist', { name: '剪辑属性面板' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.studio-shade').waitFor({ state: 'hidden' });
    await button('收起多轨').click();
    await page.getByLabel('简览播放头').waitFor();
    await button('展开多轨').click();
    await check(1360, 900);
    assert.equal(await video.getAttribute('src'), src);
    assert.equal(
      await page.evaluate(() => window.handled.filter((x) => x === 'start_render').length),
      requests
    );
    assert.equal(await page.evaluate(() => window.handled.includes('save_editor_project')), false);
  }));
test('工作台 · 大图网格列表、搜索与清空共用当前项目，选择未上主轨的素材会定位到对应素材', (t) =>
  timelineCase(t, async ({ page, button, writes }) => {
    const rail = page.locator('.canvas-rail');
    const before = await writes();
    for (const [label, mode] of [
      ['网格', 'grid'],
      ['列表', 'list'],
      ['大图', 'large'],
    ]) {
      await rail.getByRole('button', { name: label, exact: true }).click();
      assert.equal(await rail.getAttribute('data-layout'), mode);
    }
    const query = rail.getByRole('searchbox');
    await query.fill('没有这种镜头');
    assert.equal(await rail.locator('.canvas-shot,.canvas-source').count(), 0);
    await query.press('Escape');
    assert.equal(await query.inputValue(), '');
    await query.fill('镜头二');
    assert.equal(await rail.locator('.canvas-source').count(), 1);
    await rail.locator('.canvas-source').click();
    await page.locator('.media-library-item[data-selected=true][aria-label="镜头二.mp4"]').waitFor();
    assert.equal(await writes(), before);
  }));
test('工作台 · 色轮拖动可取消，确认写入一次，键盘重置与撤销恢复相同颜色', (t) =>
  timelineCase(t, async ({ page, button, writes, saved }) => {
    const before = await writes();
    const wheel = page.getByRole('group', { name: '中间调色轮' });
    await wheel.scrollIntoViewIfNeeded();
    const bounds = await wheel.boundingBox();
    const drag = async () => {
      await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width * 0.76, bounds.y + bounds.height * 0.36, { steps: 10 });
    };
    await drag();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await writes(), before);
    assert.ok(await wheel.isVisible());
    await drag();
    await page.mouse.up();
    await page.waitForFunction(() => !!window.savedDraft().timeline.clips[0].effects?.midtones);
    const color = (await saved()).clips[0].effects.midtones;
    assert.match(color, /^#[a-f0-9]{6}$/i);
    assert.equal(await writes(), before + 1);
    await wheel.press('Home');
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.midtones);
    await button('撤销').click();
    await page.waitForFunction(
      (value) => window.savedDraft().timeline.clips[0].effects?.midtones === value,
      color
    );
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.midtones);
  }));
test('工作台 · 上下剪点跳转只取主画面，简览与多轨展示同一时码', (t) =>
  timelineCase(t, async ({ page, button, right, video, click, saved }) => {
    await right(video, 0.3);
    await click('按场景切分');
    await click('确认切分 2 处');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 5);
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const frame = async (value) =>
      page.waitForFunction(
        (n) => Number(document.querySelector('[aria-label="播放头"]').getAttribute('aria-valuenow')) === n,
        value
      );
    const before = await saved();
    await button('下一个剪点').click();
    await frame(90);
    await button('下一个剪点').click();
    await frame(180);
    await button('上一个剪点').click();
    await frame(90);
    await button('收起多轨').click();
    assert.equal(await page.getByLabel('简览播放头').inputValue(), '90');
    await button('展开多轨').click();
    await frame(90);
    assert.deepEqual(await saved(), before);
  }));
