// 只用内存工程验证模板目录、预览隔离和返回多轨，不启动桌面渲染。
import assert from 'node:assert/strict';
import { findPackageJSON, registerHooks } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const source = new URL('src/', pathToFileURL(findPackageJSON('./', import.meta.url)));
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const path = name.slice(2) + (name === '@/templates' ? '.ts' : '/index.ts');
    return { shortCircuit: true, url: new URL(path, source).href };
  },
});
const { localTemplates, returnToMultitrack, templateSession } = await import('./index.ts').finally(() =>
  hooks.deregister()
);

function fixture(changes = {}) {
  const calls = [];
  const app = {
    templateChosen: true,
    analysisActivity: { active: false },
    storage: { changing: false },
    timeline: {
      clips: [{ asset: 'asset_original' }],
      inactiveMode: { subtitles: true },
    },
    assets: {
      main: { kind: 'video', name: '模板视频' },
      asset_original: { kind: 'video', name: '原片' },
    },
    renderMode: 'preview',
    activeTask: 'task-1',
    previewKey: 'new',
    previewLoadedKey: 'new',
    previewAttempt: 'new',
    previewUrl: 'preview',
    previewProblem: '',
    closePreview: async (resume) => calls.push(['close', resume]),
    setTimeline: (timeline) => calls.push(['timeline', timeline]),
    setTimelineActive: (active) => calls.push(['active', active]),
    setNotice: (notice) => calls.push(['notice', notice]),
    ...changes,
  };
  return { app, calls };
}

test('本地模板保留清单和包版本，同时支持视频与无主素材模板', () => {
  assert.ok(localTemplates.some(({ manifest }) => manifest.slots.some((slot) => !slot.optional)));
  assert.ok(localTemplates.some(({ manifest }) => manifest.slots.every((slot) => slot.optional)));
  for (const entry of localTemplates) {
    assert.equal(entry.id, entry.manifest.id);
    assert.ok(entry.hash);
    assert.equal(entry.hash, entry.manifest.package_hash);
  }
});

test('仅展示当前模板已加载的预览，切换素材、导出或失去任务归属时丢弃旧地址', () => {
  const { app } = fixture();
  assert.equal(templateSession(app, 'editor').previewUrl, 'preview');
  for (const changes of [
    { templateChosen: false },
    { activeTask: '' },
    { previewLoadedKey: 'old' },
    { previewProblem: '缺少素材' },
    { previewKey: '' },
    { renderMode: 'export' },
  ]) {
    assert.equal(templateSession({ ...app, ...changes }, 'editor').previewUrl, '');
  }
  assert.equal(templateSession(app, 'other').previewUrl, '');
  assert.equal(templateSession(app, 'other').locked, true);
});

test('预览启动、文件读写或导出提交期间暂缓返回，已启动的导出允许返回', () => {
  for (const changes of [
    { previewStarting: true },
    { busy: true },
    { localFilesBusy: true },
    { renderMode: 'export', activeTask: '' },
  ])
    assert.equal(templateSession(fixture(changes).app, 'editor').pending, true);
  const session = templateSession(fixture({ renderMode: 'export' }).app, 'editor');
  assert.equal(session.pending, false);
  assert.equal(session.locked, true);
});

test('先释放预览再返回，已有多轨内容与素材不变，空轨不自动填入主视频', async () => {
  for (const changes of [{}, { timeline: { clips: [] } }]) {
    const { app, calls } = fixture(changes);
    const snapshot = structuredClone([app.timeline, app.assets]);
    await returnToMultitrack(app, 'editor');
    assert.deepEqual(calls, [
      ['close', true],
      ['active', true],
    ]);
    assert.deepEqual([app.timeline, app.assets], snapshot);
  }
});

test('首次选模直接返回时，允许原多轨预览重新加载', async () => {
  const { app, calls } = fixture({
    templateChosen: false,
    renderMode: '',
    activeTask: '',
    previewAttempt: 'timeline',
  });
  await returnToMultitrack(app, '');
  assert.deepEqual(calls, [
    ['close', true],
    ['active', true],
  ]);
});

test('返回不取消导出，也不释放其他模块的媒体任务', async () => {
  const exporting = fixture({ renderMode: 'export' });
  await returnToMultitrack(exporting.app, 'editor');
  assert.deepEqual(
    exporting.calls.map(([name]) => name),
    ['active', 'notice']
  );
  const external = fixture();
  await returnToMultitrack(external.app, 'other');
  assert.deepEqual(external.calls, [['active', true]]);
});

test('预览关闭失败时不切换工程状态', async () => {
  const { app, calls } = fixture({
    closePreview: async () => {
      throw Error('关闭失败');
    },
  });
  await assert.rejects(returnToMultitrack(app, 'editor'), /关闭失败/);
  assert.deepEqual(calls, []);
});

test('没有时间线的旧模板工程返回时创建空轨', async () => {
  const { app, calls } = fixture({
    timeline: undefined,
    renderMode: '',
    previewAttempt: '',
  });
  await returnToMultitrack(app, '');
  assert.equal(calls[0][0], 'timeline');
  assert.deepEqual(calls[0][1].clips, []);
  assert.deepEqual(calls[1], ['active', true]);
});
