// 事件只提示收件箱有变化。工程标识、修订和操作号只接受原生 claim 的回执。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

interface HandoffBridge {
  current: () => EditorController;
  blocked: (ownFiles: boolean) => boolean;
  invoke: (args: Record<string, unknown>) => Promise<unknown>;
  listen: (wake: () => void) => Promise<() => void>;
}

function uuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000'
  );
}

function available(app: EditorController, ownFiles: boolean) {
  const project = app.editorProject;
  return (
    app.page === 'edit' &&
    app.timelineActive &&
    !!app.timeline &&
    !!app.token &&
    !project.dirty &&
    !project.saving &&
    !project.saveError &&
    !app.editAssistantDirty &&
    !app.busy &&
    !app.storage.changing &&
    !app.analysisActivity.active &&
    !app.transcribing &&
    !app.previewStarting &&
    app.renderMode !== 'export' &&
    (!app.activeTask || app.renderMode === 'preview') &&
    (!app.mcpActivity || app.mcpActivity === 'connected') &&
    (ownFiles || !app.localFilesBusy)
  );
}

export function listenForHandoff({ current, blocked, invoke, listen }: HandoffBridge) {
  let closed = false;
  let running = false;
  let signalled = false;
  let unlisten: (() => void) | undefined;
  let committed: (() => void) | undefined;

  async function receive() {
    const initial = current();
    const project = initial.editorProject;
    const { workspaceId, generation, id, revision } = project;
    const initialRevision = initial.editorRevision;
    const token = initial.token;
    const ready = available(initial, false) && !blocked(false);
    const validSession = (app: EditorController) =>
      !closed &&
      !!token &&
      app.token === token &&
      app.apiBase === initial.apiBase &&
      app.editorProject.workspaceId === workspaceId;
    function unchanged(ownFiles: boolean) {
      const app = current();
      const latest = app.editorProject;
      return (
        ready &&
        validSession(app) &&
        latest.generation === generation &&
        latest.id === id &&
        latest.revision === revision &&
        app.editorRevision === initialRevision &&
        available(app, ownFiles) &&
        !blocked(ownFiles)
      );
    }

    const claim = await invoke({ action: 'claim', workspaceId });
    if (claim === null) return;
    if (!claim || typeof claim !== 'object' || !('operationId' in claim) || !uuid(claim.operationId))
      throw Error('桌面交接请求无效。');
    const operation = { workspaceId, operationId: claim.operationId };
    const reject = () => invoke({ ...operation, action: 'reject' });
    if (
      !('id' in claim) ||
      !uuid(claim.id) ||
      !('revision' in claim) ||
      typeof claim.revision !== 'string' ||
      !/^[0-9a-f]{64}$/.test(claim.revision) ||
      !unchanged(false)
    ) {
      await reject();
      return;
    }
    const target = { id: claim.id, revision: claim.revision };
    const same = id === target.id && revision === target.revision;
    let checked = false;
    let expired = false;
    async function check(ownFiles: boolean) {
      if (!unchanged(ownFiles)) throw Error('工程已变化。');
      if (ownFiles && current().renderMode === 'preview') await current().closePreview();
      if (!validSession(current())) throw Error('工作区已变化。');
      if ((await invoke({ ...operation, action: 'check' })) !== true) {
        // 原生端已按断线、修订过期或撤权应答，不要把它改报为忙碌。
        expired = true;
        throw Error('授权或工程版本已变化。');
      }
      if (!unchanged(ownFiles)) throw Error('工程已变化。');
      checked = true;
    }
    try {
      if (same) {
        await check(false);
      } else {
        await initial.withLocalFiles(() => project.open(target.id, () => check(true), target.revision));
      }
    } catch {
      if (checked) {
        if (!closed) current().setError('工程载入结果尚未确认，请核对当前工程。');
      } else if (!expired) await reject();
      return;
    }

    // open 只排入了 React 更新。跨越工作区重挂，等真正提交后再允许聚焦。
    if (!same && !closed && current().editorProject.generation === generation) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          committed = undefined;
          resolve();
        };
        const timer = setTimeout(finish, 25000);
        committed = () => {
          if (closed || !validSession(current()) || current().editorProject.generation !== generation)
            finish();
        };
      });
    }
    const expectedGeneration = same ? generation : generation + 1;
    const showingTarget = (app: EditorController) =>
      validSession(app) &&
      app.editorProject.generation === expectedGeneration &&
      app.editorProject.id === target.id &&
      app.editorProject.revision === target.revision &&
      app.timelineActive &&
      !!app.timeline &&
      !app.editorProject.dirty;
    if (!checked || !showingTarget(current())) {
      if (!closed) current().setError('未能确认目标工程已载入，请核对当前版本。');
      return;
    }
    const opened = await invoke({ ...operation, action: 'loaded', target: 'main' });
    if (!showingTarget(current())) return;
    if (opened === true) current().setNotice('已在桌面打开指定版本的工程。');
    else current().setError('未能确认桌面交接结果，请核对当前工程。');
  }

  async function drain() {
    if (closed) return;
    signalled = true;
    if (running) return;
    running = true;
    try {
      while (!closed && signalled) {
        signalled = false;
        try {
          await receive();
        } catch {
          if (!closed) current().setError('桌面交接未获确认，请核对当前工程和原操作结果。');
        }
      }
    } finally {
      running = false;
    }
  }

  void listen(() => void drain())
    .then((stop) => {
      if (closed) return stop();
      unlisten = stop;
      // 冷启动的通知可能早于页面挂载。先订阅，再检查已有请求。
      void drain();
    })
    .catch(() => {
      if (!closed) current().setError('未能监听桌面交接请求，请重新打开 LycheeCut。');
    });

  return {
    committed: () => committed?.(),
    close() {
      if (closed) return;
      closed = true;
      unlisten?.();
      committed?.();
    },
  };
}
