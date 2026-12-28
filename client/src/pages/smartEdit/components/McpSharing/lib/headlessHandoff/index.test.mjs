// 使用模拟收件箱、工程加载和渲染提交，绝不连接真实桌面或访问本机凭据。
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { listenForHandoff } from './index.ts';

const request = {
  operationId: '11111111-1111-4111-8111-111111111111',
  id: '22222222-2222-4222-8222-222222222222',
  revision: 'a'.repeat(64),
};

function fixture(t, cold = false) {
  const calls = [];
  let event;
  let pending = cold ? request : null;
  let check = async () => true;
  let loaded = async () => true;
  let beforeRead = async () => {};
  let commit = true;
  let busy = false;
  const project = {
    workspaceId: 'current',
    generation: 7,
    id: null,
    revision: null,
    dirty: false,
    saving: false,
    saveError: '',
    async open(id, guard, revision) {
      calls.push(['open', id, revision]);
      await beforeRead();
      await guard();
      calls.push(['apply']);
      if (commit) apply();
      return [];
    },
  };
  const app = {
    token: 'synthetic-session',
    apiBase: 'local-test',
    page: 'edit',
    editorRevision: 'initial',
    editorProject: project,
    timelineActive: true,
    timeline: {},
    storage: { changing: false },
    analysisActivity: { active: false },
    mcpActivity: 'connected',
    renderMode: '',
    activeTask: '',
    setError: () => calls.push(['error']),
    setNotice: () => calls.push(['notice']),
    closePreview: async () => {
      calls.push(['pause']);
      app.renderMode = '';
      app.activeTask = '';
    },
    withLocalFiles: async (read) => {
      app.localFilesBusy = true;
      try {
        return await read();
      } finally {
        app.localFilesBusy = false;
      }
    },
  };
  function apply(target = request) {
    app.editorProject = { ...project, id: target.id, revision: target.revision, generation: 8 };
    app.editorRevision = 'changed';
    inbox.committed();
  }
  const inbox = listenForHandoff({
    current: () => app,
    blocked: () => busy,
    listen: async (wake) => {
      calls.push(['listen']);
      event = wake;
      return () => calls.push(['unlisten']);
    },
    invoke: async (args) => {
      const { action, workspaceId, operationId, target } = args;
      assert.equal(workspaceId, 'current');
      calls.push([action, operationId, target]);
      if (action === 'claim') {
        const value = pending;
        pending = null;
        return value;
      }
      assert.equal(operationId, request.operationId);
      if (action === 'check') return check();
      if (action === 'loaded') return loaded();
      assert.equal(action, 'reject');
      return null;
    },
  });
  t.after(() => inbox.close());
  return {
    app,
    project,
    inbox,
    calls,
    apply,
    setBusy: () => {
      busy = true;
    },
    defer: () => {
      commit = false;
    },
    beforeRead: (handler) => {
      beforeRead = handler;
    },
    check: (handler) => {
      check = handler;
    },
    loaded: (handler) => {
      loaded = handler;
    },
    events: () => calls.map(([action]) => action),
    emit(value = request) {
      pending = value;
      event({ payload: { id: 'must-not-be-used' } });
    },
    wake: () => event(),
  };
}

test('冷启动先监听再领取，按真实工程编号和存档修订加载，最后只确认主窗口', async (t) => {
  const task = fixture(t, true);
  await setImmediate();
  assert.deepEqual(task.events().slice(0, 6), ['listen', 'claim', 'open', 'check', 'apply', 'loaded']);
  assert.deepEqual(task.calls[2], ['open', request.id, request.revision]);
  assert.deepEqual(task.calls[5], ['loaded', request.operationId, 'main']);
});

test('热事件重复送达只应用一次，等待新一代 React 确认工程已就绪才发 loaded', async (t) => {
  const task = fixture(t);
  await setImmediate();
  task.defer();
  task.app.renderMode = 'preview';
  task.app.activeTask = 'preview-job';
  task.emit();
  task.wake();
  await setImmediate();
  assert.ok(task.events().includes('pause'));
  assert.ok(!task.events().includes('loaded'));
  task.apply();
  await setImmediate();
  assert.equal(task.events().filter((name) => name === 'apply').length, 1);
  assert.equal(task.events().filter((name) => name === 'loaded').length, 1);
});

test('已打开同一已保存版本只复核并聚焦，不重载，不关闭预览', async (t) => {
  const task = fixture(t);
  await setImmediate();
  Object.assign(task.project, { id: request.id, revision: request.revision });
  task.emit();
  await setImmediate();
  assert.deepEqual(task.events().slice(2, 5), ['claim', 'check', 'loaded']);
});

test('脏草稿、任务、弹窗、模板、失效会话与不合法目标都拒绝交接', async (t) => {
  for (const block of [
    ({ project }) => {
      project.dirty = true;
    },
    ({ project }) => {
      project.saving = true;
    },
    ({ app }) => {
      app.editAssistantDirty = true;
    },
    ({ app }) => {
      app.renderMode = 'export';
    },
    ({ app }) => {
      app.previewStarting = true;
    },
    ({ app }) => {
      app.mcpActivity = 'confirming';
    },
    ({ app }) => {
      app.localFilesBusy = true;
    },
    ({ app }) => {
      app.timelineActive = false;
    },
    ({ app }) => {
      app.analysisActivity.active = true;
    },
    ({ app }) => {
      app.token = '';
    },
    (task) => task.setBusy(),
  ]) {
    const task = fixture(t);
    await setImmediate();
    block(task);
    task.emit();
    await setImmediate();
    assert.ok(task.events().includes('reject'));
    assert.ok(!task.events().includes('open') && !task.events().includes('loaded'));
  }
  const task = fixture(t);
  await setImmediate();
  task.emit({ ...request, revision: 'other' });
  await setImmediate();
  assert.ok(!task.events().includes('open'));
});

test('打开前及核权期间发生变更、权限过期或断线，不应用任何工程', async (t) => {
  for (const prepare of [
    (task) =>
      task.beforeRead(async () => {
        task.app.editorRevision = 'new edit';
      }),
    (task) =>
      task.beforeRead(async () => {
        task.project.dirty = true;
      }),
    (task) =>
      task.check(async () => {
        task.app.token = 'switched';
        return true;
      }),
    (task) =>
      task.check(async () => {
        task.setBusy();
        return true;
      }),
    (task) => task.check(async () => null),
    (task) =>
      task.check(async () => {
        throw Error('lost');
      }),
    (task) =>
      task.check(async () => {
        task.inbox.close();
        return true;
      }),
  ]) {
    const task = fixture(t);
    await setImmediate();
    prepare(task);
    task.emit();
    await setImmediate();
    assert.ok(task.events().includes('open'));
    assert.ok(!task.events().includes('apply') && !task.events().includes('loaded'));
  }
});

test('提交版本不符或回执丢失不伪报成功，也不重试打开和另走桌面配对', async (t) => {
  const stale = fixture(t);
  await setImmediate();
  stale.defer();
  stale.emit();
  await setImmediate();
  stale.apply({ ...request, revision: 'b'.repeat(64) });
  await setImmediate();
  assert.ok(!stale.events().includes('loaded'));
  const lost = fixture(t);
  await setImmediate();
  lost.loaded(async () => {
    throw Error('lost');
  });
  lost.emit();
  await setImmediate();
  assert.equal(lost.events().filter((name) => name === 'open').length, 1);
  assert.equal(lost.events().filter((name) => name === 'loaded').length, 1);
  assert.ok(!lost.events().includes('notice') && !lost.events().includes('reject'));
});

test('监听尚未完成就卸载，晚到的监听器立即清理且不会冷启动领取', async (t) => {
  const task = fixture(t, true);
  task.inbox.close();
  await setImmediate();
  assert.deepEqual(task.events(), ['listen', 'unlisten']);
});

test('关闭普通预览时允许自身短暂的准备标志，原生复核后仍忙则拒绝', async (t) => {
  for (const finished of [false, true]) {
    const task = fixture(t);
    await setImmediate();
    task.app.renderMode = 'preview';
    task.app.closePreview = async () => {
      task.app.previewStarting = true;
    };
    task.check(async () => {
      task.app.previewStarting = !finished;
      return true;
    });
    task.emit();
    await setImmediate();
    assert.equal(task.events().includes('loaded'), finished);
    assert.equal(task.events().includes('apply'), finished);
  }
});

test('窗口聚焦回执到达时已切换工程，旧操作不向新工程报告成功', async (t) => {
  const task = fixture(t);
  await setImmediate();
  task.loaded(async () => {
    task.app.editorProject = { ...task.app.editorProject, generation: 9, id: null, revision: null };
    return true;
  });
  task.emit();
  await setImmediate();
  assert.equal(task.events().filter((name) => name === 'loaded').length, 1);
  assert.ok(!task.events().includes('notice'));
});
