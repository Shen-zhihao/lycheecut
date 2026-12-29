// 用实际素材库算法核对本地导入，隔离所有文件访问。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('@/'))
      return next(new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href, context);
    return next(name, context);
  },
});
const { planLibraryImport, libraryImportResult, readPreparation, readCommit, isCurrentDraft } =
  await import('@/pages/smartEdit/lib/localMediaImport');
const { appendImportedMedia, libraryAssets, retainMedia, relinkLibraryAsset } =
  await import('@/lib/editorMedia');
const { emptyTimeline } = await import('@/domain/timeline');
const { captureMcpSelection } = await import('@/pages/smartEdit/lib/mcpSelection');
hooks.deregister();

const digest = (i) => i.toString(16).padStart(64, '0');
function file(i, name = '片段' + i) {
  return {
    name,
    asset_id: digest(i) + '.mp4',
    sha256: digest(i),
    path: '/managed/' + digest(i) + '.mp4',
    kind: 'video',
    duration: 2,
    has_audio: true,
    missing: false,
  };
}
function candidate(i, name = '原名.mp4') {
  return {
    candidateId: crypto.randomUUID(),
    name,
    sha256: digest(i),
    kind: 'video',
    duration: 2,
    hasAudio: true,
  };
}
const library = (count) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => ['lib_' + (i + 1), file(i)]));
function finish(assets, candidates, timeline = emptyTimeline()) {
  const plan = planLibraryImport(assets, candidates);
  const committed = plan.add.map((item) => ({
    candidateId: item.candidateId,
    asset: file(parseInt(item.sha256, 16), item.name),
  }));
  return libraryImportResult(timeline, assets, plan, { files: committed, failures: [] }, []);
}
test('1023 份素材遇到一份重复、两份新增时，限额只影响第二份新增', () => {
  const current = library(1023);
  const timeline = emptyTimeline();
  const result = finish(current, [candidate(1), candidate(1025), candidate(1026)], timeline);
  assert.deepEqual(result.summary, { added: 1, duplicates: 1, skipped: 1, failed: 0 });
  assert.equal(libraryAssets(result.assets).length, 1024);
  assert.equal(result.assets.lib_1024.sha256, digest(1025));
  assert.equal(result.timeline, timeline);
  assert.equal(Object.keys(current).length, 1023);
  assert.match(result.message, /请新建工程/);
});
test('缺失项只提示手动重连，摘要相同扩展名不同仍去重，不污染原草稿', () => {
  const assets = {
    main: { ...file(1), missing: true, path: '', sha256: undefined },
    lib_1: { ...file(2), asset_id: digest(2) + '.mov' },
  };
  const result = finish(assets, [candidate(1), candidate(2)]);
  assert.equal(result.assets, assets);
  assert.deepEqual(result.summary, { added: 0, duplicates: 1, skipped: 1, failed: 0 });
  assert.match(result.message, /手动重新关联/);
  assert.equal(assets.main.missing, true);
});
test('按真实内容比较，保留每个文件的原始文件名', () => {
  const result = finish({ lib_1: file(1, '本地视频 01') }, [
    candidate(2),
    candidate(3),
    candidate(2, '不同名.mov'),
  ]);
  assert.deepEqual(result.summary, { added: 2, duplicates: 1, skipped: 0, failed: 0 });
  assert.deepEqual(
    Object.values(result.assets).map((item) => item.name),
    ['本地视频 01', '原名.mp4', '原名.mp4']
  );
  assert.equal(result.timeline.clips.length, 0);
  assert.deepEqual(captureMcpSelection(result, { kind: 'all' }).assets, []);
  assert.doesNotMatch(JSON.stringify(result.assets), /不同名|candidateId/);
  const next = appendImportedMedia(result.timeline, result.assets, [file(2, '隐私.mp4')]);
  assert.equal(next.timeline.clips.length, 1);
  assert.ok(
    Object.values(next.assets)
      .filter((item) => item.sha256 === digest(2))
      .every((item) => item.name === '原名.mp4')
  );
});
test('远程导入按扫描顺序加入主轨，普通导入仍只入库', () => {
  const assets = {};
  const items = [candidate(30, '第一段.mp4'), candidate(31, '第二段.mp4')];
  const plan = planLibraryImport(assets, items);
  const committed = {
    files: plan.add.map((item) => ({
      candidateId: item.candidateId,
      asset: file(parseInt(item.sha256, 16), item.name),
    })),
    failures: [],
  };
  const result = libraryImportResult(emptyTimeline(), assets, plan, committed, [], true);
  assert.deepEqual(result.summary, { added: 2, duplicates: 0, skipped: 0, failed: 0, appended: 2 });
  assert.equal(result.timeline.clips.length, 2);
  assert.deepEqual(
    result.timeline.clips.map((item) => result.assets[item.asset].sha256),
    [digest(30), digest(31)]
  );
});
test('100 段在轨不影响入库，槽位最多 1024，库满或全重复保持原引用', () => {
  const many = Object.fromEntries(Array.from({ length: 1023 }, (_, i) => ['asset_' + i, file(1)]));
  const timeline = { ...emptyTimeline(), clips: Array(100).fill({ asset: 'asset_1' }) };
  const result = finish(many, [candidate(2), candidate(3)], timeline);
  assert.equal(Object.keys(result.assets).length, 1024);
  assert.equal(result.timeline, timeline);
  assert.equal(result.summary.added, 1);
  assert.equal(finish(result.assets, [candidate(4)]).assets, result.assets);
  assert.equal(finish(many, [candidate(1)]).assets, many);
  const full = library(1024);
  assert.equal(finish(full, [candidate(1025)]).assets, full);
});
test('只接受候选内且身份、属性一致的原生回包，部分失败不冒充成功', () => {
  const a = candidate(20),
    b = candidate(21);
  const preparation = {
    batchId: crypto.randomUUID(),
    candidates: [a, b],
    failures: [],
    total: 2,
    inspected: 3,
    ignored: 1,
  };
  const plan = planLibraryImport({}, readPreparation(preparation).candidates);
  assert.throws(() => readPreparation({ ...preparation, total: 1 }));
  assert.throws(() => readPreparation({ ...preparation, candidates: [a, a] }));
  const files = [{ candidateId: a.candidateId, asset: file(20) }];
  const failures = [{ candidateId: b.candidateId, name: b.name, message: '不可用' }];
  const commit = readCommit({ files, failures }, plan.add);
  assert.throws(() => readCommit({ files, failures: [] }, plan.add));
  assert.throws(() =>
    readCommit({ files: [{ candidateId: a.candidateId, asset: file(21) }], failures }, plan.add)
  );
  assert.throws(() => readCommit({ files: [...files, ...files], failures: [] }, plan.add));
  const result = libraryImportResult(emptyTimeline(), {}, plan, commit, []);
  assert.deepEqual(result.summary, { added: 1, duplicates: 0, skipped: 0, failed: 1 });
});
test('换号、首次保存、同名工程切换、草稿编辑、离开页面均使旧结果作废', () => {
  const project = { id: null, workspaceId: 'a', generation: 1, revision: null, draftFingerprint: 'd' };
  const app = { editorProject: project, page: 'edit', timelineActive: true };
  assert.equal(isCurrentDraft(project, app), true);
  for (const patch of [
    { id: 'saved' },
    { generation: 2 },
    { revision: 'r' },
    { workspaceId: 'b' },
    { draftFingerprint: 'changed' },
  ]) {
    assert.equal(isCurrentDraft(project, { ...app, editorProject: { ...project, ...patch } }), false);
  }
  assert.equal(isCurrentDraft(project, { ...app, page: 'home' }), false);
  assert.equal(isCurrentDraft(project, { ...app, timelineActive: false }), false);
});

// 挂载真实导入面板、工程和历史，系统选择器与文件操作由隔离桥接代替。
test('桌面会话复扫、撤销、后续编辑、撤权和三种主题', async (context) => {
  const { existsSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { createServer } = await import('vite');
  const browsers = fileURLToPath(new URL('../../runtime/toolchain/browsers/', import.meta.url));
  if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers;
  const { chromium } = await import('playwright');
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1' || !String(error).includes("Executable doesn't exist"))
      throw error;
    return context.skip('需要本机 Chromium 无界面浏览器');
  }
  context.after(() => browser.close());
  const cacheDir = await mkdtemp(join(tmpdir(), 'vite-editor-media-'));
  context.after(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    cacheDir,
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
    logLevel: 'error',
    plugins: [
      {
        name: 'local-import-fixture',
        resolveId(name) {
          if (name === '/local-test.js') return name;
        },
        load(name) {
          if (name === '/local-test.js')
            return `
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { useEditorProject } from '/src/hooks/useEditorProject.ts';
          import { emptyTimeline } from '/src/domain/timeline/index.ts';
          import { useMultitrackHistory } from '/src/pages/smartEdit/hooks/useMultitrackHistory.ts';
          import { useLocalMediaImport } from '/src/pages/smartEdit/hooks/useLocalMediaImport.ts';
          import { LocalMediaButton, LocalMediaImport } from '/src/pages/smartEdit/components/LocalMediaImport/index.tsx';
          import '/src/style.css';
          function Fixture() {
            const [timeline, setTimeline] = useState(emptyTimeline);
            const [assets, setAssets] = useState({});
            const [editing, setEditing] = useState({ captions: [] });
            const [page, setPage] = useState('edit');
            const [autoAppend, setAutoAppend] = useState(false);
            const editorProject = useEditorProject('offline', { timeline, assets, editing, subtitles: false, transcript: '', paramsText: '{}', profile: 'balanced' }, next => { setAssets(next.assets); setTimeline(next.timeline); }, new Map());
            const app = { assets, editing, timeline, timelineBook:{activeId:'main',tabs:[{id:'main'}]},editorProject, setEditing, setTimeline,
              setAssets: next => { window.updates++; setAssets(next); }, page, timelineActive: true,
              setError: message => window.errors.push(message), withLocalFiles: action => action(),
              setSubtitles: () => {}, setTranscript: () => {}, setParamsText: () => {}, setAiSource: () => {} };
            const history = useMultitrackHistory(app, { command: () => {} }, false, false);
            const controller = useLocalMediaImport(app, history, '', autoAppend);
            window.save = () => editorProject.save();
            window.reopen = () => editorProject.open('saved');
            window.inspect = () => [Object.keys(assets).length, timeline.clips.length, editorProject.dirty, window.updates];
            window.setAutoAppend = setAutoAppend;
            window.edit = () => setEditing({ captions: [{ start: 0, end: 1, text: '新字幕' }] });
            window.leave = () => setPage('home');
            return React.createElement(React.Fragment, null, React.createElement(LocalMediaButton, { controller }),
              React.createElement(LocalMediaImport, { controller, projectName: '长工程名称'.repeat(32) }));
          }
          createRoot(document.body).render(React.createElement(Fixture));
        `;
        },
      },
    ],
  });
  context.after(() => server.close());
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => {
    console.error(error);
    errors.push(error.message);
  });
  page.setDefaultTimeout(4500);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(origin).origin) return route.abort();
    if (url.pathname === '/test') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    return route.continue();
  });
  await page.goto(origin + 'test');
  await page.evaluate(async () => {
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => (type) => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    window.errors = [];
    window.updates = 0;
    window.calls = [];
    window.samples = [1, 2, 1];
    const grantId = crypto.randomUUID();
    window.__TAURI__ = {
      event: { listen: async () => () => {} },
      core: {
        invoke: async (command, args) => {
          window.calls.push(command);
          if (command === 'save_editor_project') {
            window.saved = args.draft;
            return { id: 'saved', revision: 'version', updated_at: Date.now(), speech_incomplete: false };
          }
          if (command === 'open_editor_project') {
            const assets = Object.fromEntries(
              Object.entries(window.saved.assets).map(([slot, asset]) => [
                slot,
                { ...asset, path: '/managed/' + asset.asset_id, sha256: asset.asset_id.slice(0, 64) },
              ])
            );
            return { id: 'saved', revision: 'version', assets, draft: window.saved, missing_slots: [] };
          }
          if (command === 'bind_local_media_context') return crypto.randomUUID();
          if (command === 'select_local_media')
            return {
              selectionId: crypto.randomUUID(),
              locations: ['/' + '长目录'.repeat(45)],
              ...args.scope,
            };
          if (command === 'approve_local_media') return grantId;
          if (command === 'local_media_grant_status')
            return {
              lifetime: 'session',
              grantId,
              remainingMs: 1700000,
              remainingFiles: 95,
              remainingBytes: 100000000,
            };
          if (command === 'prepare_local_media') {
            if (window.hold)
              await new Promise((resolve) => {
                window.finish = resolve;
              });
            if (window.noSpace) {
              window.noSpace = false;
              throw Error('工作磁盘空间不足');
            }
            if (window.failOnce) {
              window.failOnce = false;
              window.failedId = crypto.randomUUID();
              return {
                batchId: crypto.randomUUID(),
                total: 1,
                candidates: [],
                inspected: 1,
                ignored: 0,
                failures: [{ candidateId: window.failedId, name: '原文件4.mp4', message: '读取中断' }],
              };
            }
            if (args.retryIds && !window.retried) {
              window.retried = true;
              throw Error('工作磁盘空间不足');
            }
            if (args.retryIds) window.retryIds = args.retryIds;
            window.rows = (args.retryIds ? [4] : window.samples).map((index) => ({
              kind: 'video',
              candidateId: crypto.randomUUID(),
              sha256: String(index).padStart(64, '0'),
              duration: 4,
              hasAudio: true,
              name: '原文件' + index + '.mp4',
            }));
            return {
              batchId: crypto.randomUUID(),
              total: window.rows.length,
              candidates: window.rows,
              failures: [],
              inspected: 7,
              ignored: 1,
            };
          }
          if (command === 'commit_local_media')
            return {
              failures: [],
              files: args.candidateIds.map((candidateId) => {
                const item = window.rows.find((row) => row.candidateId === candidateId);
                return {
                  candidateId,
                  asset: {
                    kind: item.kind,
                    name: item.name,
                    duration: 4,
                    has_audio: true,
                    missing: false,
                    asset_id: item.sha256 + '.mp4',
                    sha256: item.sha256,
                    path: '/media/' + item.sha256 + '.mp4',
                  },
                };
              }),
            };
          if (
            !['revoke_local_media_grant', 'clear_local_media_context', 'stop_local_media_batch'].includes(
              command
            )
          )
            throw Error(command);
        },
      },
    };
    await import('/local-test.js');
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('自动添加本地素材').click();
  const dialog = page.locator('dialog');
  const beforeCheckboxChange = await dialog.boundingBox();
  assert.equal(await dialog.locator('.ui-dialog-footer').count(), 0);
  await page.getByRole('checkbox', { name: '图片', exact: true }).check();
  await page.getByRole('checkbox', { name: '音频', exact: true }).check();
  await page.getByRole('checkbox', { name: '包含子目录', exact: true }).check();
  const afterCheckboxChange = await dialog.boundingBox();
  assert.ok(beforeCheckboxChange && afterCheckboxChange);
  assert.equal(Math.round(afterCheckboxChange.height), Math.round(beforeCheckboxChange.height));
  assert.equal(Math.round(afterCheckboxChange.y), Math.round(beforeCheckboxChange.y));
  assert.deepEqual(await page.getByRole('checkbox').evaluateAll((rows) => rows.map((row) => row.checked)), [
    true,
    true,
    true,
    true,
  ]);
  await button('选择文件夹').click();
  await button('允许本工程本次会话').waitFor();
  for (const theme of ['light', 'sunrise', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const [width, height] of [
      [1180, 640],
      [1062, 956],
    ]) {
      await page.setViewportSize({ width, height });
      assert.equal(
        await page
          .locator('dialog')
          .evaluate(
            (element) =>
              element.scrollWidth <= element.clientWidth + 1 &&
              element.getBoundingClientRect().bottom <= innerHeight &&
              [...element.querySelectorAll('footer button')].every(
                (button) => button.getBoundingClientRect().right <= innerWidth
              )
          ),
        true
      );
    }
  }
  await button('允许本工程本次会话').click();
  await page.getByText(/新增 2 个，重复 1 个/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.inspect()), [2, 0, true, 1]);
  await page.evaluate(() => {
    window.setAutoAppend(true);
    window.samples.push(3);
  });
  await button('再次扫描').click();
  await page.getByText(/新增 1 个，重复 3 个/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.inspect().slice(0, 3)), [4, 1, true]);
  await button('撤销本批').click();
  await page.getByText(/已撤销本批/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.inspect().slice(0, 3)), [2, 0, true]);
  await page.evaluate(() => {
    window.samples.pop();
    window.setAutoAppend(false);
  });
  await button('再次扫描').click();
  await page.getByText(/全部重复/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.inspect()), [2, 0, true, 3]);
  await page.evaluate(() => window.samples.push(3));
  await button('再次扫描').click();
  await page.getByText(/新增 1 个，重复 3 个/).waitFor();
  await button('撤销本批').click();
  await page.getByText(/已撤销本批/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.inspect()), [2, 0, true, 5]);
  await button('再次扫描').click();
  await button('撤销本批').waitFor();
  await page.evaluate(() => window.edit());
  await button('撤销本批').waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    window.hold = true;
  });
  await button('再次扫描').click();
  await page.waitForFunction(() => !!window.finish);
  await button('停止本批').click();
  await page.evaluate(() => window.finish());
  await page.getByText(/本批已停止/).waitFor();
  await page.evaluate(() => {
    window.hold = false;
    window.failOnce = true;
  });
  await button('再次扫描').click();
  await page.getByText(/读取中断/).waitFor();
  await page.evaluate(() => {
    window.noSpace = true;
  });
  await button('再次扫描').click();
  await page.getByText(/工作磁盘空间不足/).waitFor();
  await button('仅重试失败项').click();
  await page.getByText(/工作磁盘空间不足/).waitFor();
  await button('仅重试失败项').click();
  await page.getByText(/新增 1 个，重复 0 个/).waitFor();
  assert.equal(
    await page.evaluate(() => window.retryIds.length === 1 && window.retryIds[0] === window.failedId),
    true
  );
  await button('撤销授权').click();
  await page.getByText(/已撤销授权/).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.inspect()), [4, 0, true, 7]);
  await page.evaluate(() => window.save());
  const saved = await page.evaluate(() => window.saved);
  assert.deepEqual(
    Object.values(saved.assets).map((item) => item.name),
    ['原文件1.mp4', '原文件2.mp4', '原文件3.mp4', '原文件4.mp4']
  );
  assert.doesNotMatch(JSON.stringify(saved), /长目录|grantId|candidateId|\/media\//);
  await page.evaluate(() => window.reopen());
  await page.waitForFunction(() => !window.inspect()[2]);
  assert.deepEqual(await page.evaluate(() => window.inspect().slice(0, 2)), [4, 0]);
  assert.equal(
    await page.evaluate(() => window.calls.filter((name) => name === 'select_local_media').length),
    1
  );
  assert.deepEqual(errors, []);
});

test('已有片段引用的空槽位不能被新素材占用', () => {
  const timeline = { ...emptyTimeline(), clips: [{ asset: 'lib_1' }] };
  const result = finish({}, [candidate(2)], timeline);
  assert.equal(result.assets.lib_1, undefined);
  assert.equal(result.assets.lib_2.name, '原名.mp4');
});
test('从空镜直接重连保留旧库条目和显示名，同一素材所有缺失引用一起恢复', () => {
  const original = file(12, '本地视频 01');
  const changed = relinkLibraryAsset({ lib_1: original }, 'lib_1', file(13), emptyTimeline());
  assert.equal(changed.lib_1.sha256, digest(13));
  const later = appendImportedMedia(emptyTimeline(), changed, [file(12, '原名.mp4')]);
  assert.equal(later.assets[later.timeline.clips[0].asset].name, '本地视频 01');
  const missing = { ...original, path: '', missing: true };
  const restored = relinkLibraryAsset(
    { asset_1: missing, lib_1: missing },
    'asset_1',
    file(12, '原名.mp4'),
    emptyTimeline()
  );
  assert.ok(Object.values(restored).every((item) => !item.missing && item.name === original.name));
});
test('满 1024 个槽位后手动上轨不会产生无法保存的第 1025 个槽位', () => {
  const assets = Object.fromEntries(Array.from({ length: 1023 }, (_, i) => ['asset_' + i, file(1)]));
  assets.lib_1 = file(2);
  const next = appendImportedMedia(emptyTimeline(), assets, [file(2)]);
  assert.ok(Object.keys(next.assets).length <= 1024);
});

test('旧模板关联也避开空片段槽位，满槽重连原 ID 仍可保存', () => {
  const timeline = { ...emptyTimeline(), clips: [{ asset: 'lib_1' }] };
  const retained = retainMedia({ main: file(1) }, timeline);
  assert.equal(retained.lib_1, undefined);
  assert.equal(retained.lib_2.sha256, digest(1));
  const previous = { ...file(1, '本地视频 01'), missing: true, path: '' };
  const full = Object.fromEntries(Array.from({ length: 1022 }, (_, i) => ['asset_' + i, previous]));
  full.main = previous;
  full.lib_2 = previous;
  const next = relinkLibraryAsset(full, 'main', file(1), timeline);
  assert.equal(Object.keys(next).length, 1024);
  assert.ok(Object.values(next).every((item) => item.name === previous.name && !item.missing));
  assert.throws(() => relinkLibraryAsset(full, 'main', file(3), timeline));
});
