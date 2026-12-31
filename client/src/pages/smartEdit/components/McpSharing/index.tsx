// 共享当前选区。整片工具与台词正文需单独授权，切换工程、账号或选区后失效。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { cursorAgent } from '@/pages/smartEdit/lib/editCursors';
import type { ProjectActions } from '@/components/EditorProjectBar';
import type { McpActivity } from '@/domain/editorControl';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { invoke, isDesktop, isMac, isWindows } from '@/native';
import type { EditScope } from '@/pages/smartEdit/lib/editProposal';
import { captureMcpSelection } from '@/pages/smartEdit/lib/mcpSelection';
import { localAgentMode, localAgentScope } from '@/pages/smartEdit/lib/mcpLocalAccess';
import {
  createEditingSession,
  createOperationReceiptSession,
} from '@/pages/smartEdit/lib/wholeEdit/commands';
import type { LocalMediaController } from '@/pages/smartEdit/hooks/useLocalMediaImport';
import type { WholeEditor } from '@/pages/smartEdit/hooks/useWholeEdit';
import { useHeadlessHandoff } from '@/pages/smartEdit/hooks/useHeadlessHandoff';
import AgentConnections from '@/pages/smartEdit/components/McpSharing/components/AgentConnections';
import {
  readInstallPreferences,
  type McpInstallPreferences,
} from '@/pages/smartEdit/components/McpSharing/lib/installPreferences';
import { Button, FormDialog } from '@/components/ui';
import './style.css';

const PAIRING_EXPIRED_MESSAGE = '配对已过期，请重新生成配置。';

function connectionConfig(input: unknown, argument: string) {
  if (
    !input ||
    typeof input !== 'object' ||
    !('command' in input) ||
    typeof input.command !== 'string' ||
    !input.command ||
    !('serverName' in input) ||
    typeof input.serverName !== 'string' ||
    !input.serverName ||
    !('args' in input) ||
    !Array.isArray(input.args) ||
    input.args.length !== 2 ||
    input.args[0] !== '--stdio' ||
    input.args[1] !== argument
  )
    throw Error('未能生成连接配置。');
  return JSON.stringify(
    { mcpServers: { [input.serverName]: { command: input.command, args: input.args } } },
    null,
    2
  );
}

type ProjectView = {
  editorRevision: string;
  draft: string;
  projectId: string | null;
  revision: string | null;
  assets: EditorController['assets'];
};
function projectView(app: EditorController): ProjectView {
  return {
    editorRevision: app.editorRevision,
    draft: app.editorProject.draftFingerprint,
    projectId: app.editorProject.id,
    revision: app.editorProject.revision,
    assets: app.assets,
  };
}
function matchesProjectView(next: ProjectView, expected: Omit<ProjectView, 'editorRevision'>) {
  // draftFingerprint 已包含素材引用和时间线。避免仅因 React 产生了新的
  // assets 对象就重置 MCP 快照。
  return (
    next.projectId === expected.projectId &&
    next.revision === expected.revision &&
    next.draft === expected.draft
  );
}
function hasHiddenClips(app: EditorController) {
  return app.timeline?.clips.some(
    (clip) => !app.timeline?.tracks.some((track) => track.id === clip.track && !track.hidden)
  );
}

type Pairing = {
  fixed: boolean;
  commands?: {
    call: (request: unknown) => unknown;
    close: () => void;
    refresh: (snapshot: string, selection: ReturnType<typeof captureMcpSelection>, project: string) => void;
  };
  id: string;
  selection: ReturnType<typeof captureMcpSelection>;
  view: ProjectView;
  snapshot?: string;
  update?: {
    expected?: Omit<ProjectView, 'editorRevision'>;
    finished?: boolean;
    submitting?: boolean;
    retrying?: boolean;
    confirmation?: { resolve: () => void; reject: () => void };
  };
  stop: () => void;
  config?: string;
  expiresAt?: number;
  peer?: { host: string; pid: number };
  approved?: boolean;
};
export default function McpSharing({
  app,
  scope,
  previewing,
  editor,
  blocked,
  projectActions,
  localMedia,
}: {
  editor: WholeEditor;
  blocked: boolean;
  app: EditorController;
  scope: EditScope;
  previewing: boolean;
  projectActions?: RefObject<ProjectActions | null>;
  localMedia?: LocalMediaController;
}) {
  const editBusy = blocked || Boolean(localMedia?.open && !localMedia.externalView);
  const context = useRef({ app, editor, busy: editBusy, confirm: async () => true, localMedia });
  useLayoutEffect(() => {
    context.current = { app, editor, busy: editBusy, confirm: async () => true, localMedia };
  });
  const [pairing, setPairing] = useState<Pairing>();
  const [shownConfig, setShownConfig] = useState<string>();
  const [windowsConfig, setWindowsConfig] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [mcpPreferences, setMcpPreferences] = useState<McpInstallPreferences>();
  const [, checkUpdate] = useState(0);
  const { operationReceipts } = app;
  const current = useRef<Pairing | undefined>(undefined);
  const generation = useRef(0);
  const reconnectTimer = useRef<number | undefined>(undefined);
  const refreshTimer = useRef<number | undefined>(undefined);
  const refreshAttempts = useRef(0);
  const windowsSession = useRef<
    { id: string; snapshot: string; commands: ReturnType<typeof createEditingSession> } | undefined
  >(undefined);
  const windowsSync = useRef<(() => Promise<void>) | undefined>(undefined);
  // 只有原本已按整片绑定的本机编辑连接才忽略界面选区变化，选段或手动共享仍随选区失效。
  const fixedProject =
    localAgentMode &&
    mcpPreferences?.mcp_edit &&
    (isWindows || (pairing?.fixed && pairing.selection.kind === 'all'));
  const scopeKey = JSON.stringify(fixedProject ? localAgentScope() : scope);
  const { workspaceId, generation: projectGeneration } = app.editorProject;
  // Windows 桥接也要保留本会话自己的候选，其他预览仍按原授权边界关闭连接。
  const previewOwner = isWindows
    ? windowsSession.current?.commands.ownsCandidate(editor.result?.id)
    : current.current?.commands;
  const active = app.page === 'edit' && (!previewing || Boolean(editor.active && previewOwner));

  useHeadlessHandoff(
    app,
    (ownFiles) =>
      previewing ||
      !!localMedia?.open ||
      !!editor.progress ||
      !!editor.result ||
      !!current.current?.update ||
      !!(pairing?.peer && !pairing.approved) ||
      (blocked && !(ownFiles && app.localFilesBusy))
  );

  useEffect(() => {
    if (!isDesktop) return;
    let live = true;
    void readInstallPreferences(() => invoke('get_install_preferences')).then((value) => {
      if (live) setMcpPreferences(value);
    });
    return () => {
      live = false;
    };
  }, []);

  function clear() {
    const session = current.current;
    current.current = undefined;
    app.setMcpActivity(undefined);
    session?.update?.confirmation?.reject();
    session?.commands?.close();
    if (session) context.current.localMedia?.disconnect(session.id);
    session?.stop();
    if (reconnectTimer.current !== undefined) {
      window.clearTimeout(reconnectTimer.current);
      reconnectTimer.current = undefined;
    }
    if (refreshTimer.current !== undefined) {
      window.clearTimeout(refreshTimer.current);
      refreshTimer.current = undefined;
    }
    refreshAttempts.current = 0;
    if (session)
      void invoke('close_mcp', { sessionId: session.id }).catch(() =>
        app.setError('关闭共享失败，请退出应用后重新打开。')
      );
  }

  function failPairing(message: string) {
    generation.current++;
    clear();
    setPairing(undefined);
    setBusy(false);
    app.setError(message);
  }

  function retrySnapshotRefresh(session: Pairing) {
    if (refreshTimer.current !== undefined) return;
    const delay = Math.min(250 * 2 ** Math.min(refreshAttempts.current, 3), 2000);
    refreshAttempts.current += 1;
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = undefined;
      if (current.current !== session || !session.approved || session.update?.retrying !== true) return;
      session.update = undefined;
      checkUpdate((value) => value + 1);
    }, delay);
  }

  function keepSessionAfterUpdateFailure(session: Pairing, message: string) {
    if (current.current !== session) return;
    const snapshot = session.snapshot;
    session.update?.confirmation?.reject();
    session.update = { retrying: true };
    if (snapshot) {
      void invoke('abort_mcp_update', { sessionId: session.id, snapshotId: snapshot }).catch(() => undefined);
    }
    app.setNotice(message);
    retrySnapshotRefresh(session);
  }

  useLayoutEffect(() => {
    setWindowsConfig(undefined);
    setPairing(undefined);
    app.setMcpActivity(undefined);
    setBusy(false);
    return () => {
      generation.current++;
      clear();
    };
  }, [app.token, app.apiBase, projectGeneration, workspaceId, scopeKey, app.setMcpActivity]);

  useLayoutEffect(() => {
    const session = current.current;
    if (!session) return;
    const view = projectView(app);
    const unchanged =
      matchesProjectView(view, session.view) && view.editorRevision === session.view.editorRevision;
    const update = session.update;
    const expected = update?.expected;
    const confirmed = expected !== undefined && matchesProjectView(view, expected);
    if (!unchanged && !confirmed) {
      if (session.approved && session.commands) refreshAfterDesktopChange(session, view);
      else close();
      return;
    }
    if (!update?.finished || update.submitting || update.retrying) return;
    if (update.confirmation && unchanged && !confirmed) return;
    const snapshotId = session.snapshot;
    if (!confirmed || !snapshotId || !session.commands) {
      keepSessionAfterUpdateFailure(session, '工程仍在变化，MCP 会在稳定后自动同步快照。');
      return;
    }
    try {
      if (hasHiddenClips(app)) throw Error('共享范围已变化。');
      const selection = captureMcpSelection(
        app,
        session.fixed && session.selection.kind === 'all' ? localAgentScope() : scope
      );
      const nextSnapshotId = crypto.randomUUID();
      const install = () => {
        if (current.current !== session || session.update !== update || !session.commands) return;
        const latest = projectView(context.current.app);
        if (!matchesProjectView(latest, view) || latest.editorRevision !== view.editorRevision) {
          keepSessionAfterUpdateFailure(session, '工程仍在变化，MCP 会在稳定后自动同步快照。');
          return;
        }
        session.commands.refresh(nextSnapshotId, selection, app.editorProject.receiptProject);
        session.snapshot = nextSnapshotId;
        session.view = view;
        session.selection = selection;
        session.update = undefined;
        update.confirmation?.resolve();
      };
      update.submitting = true;
      if (!update.confirmation) install();
      void invoke('finish_mcp_update', {
        sessionId: session.id,
        snapshotId,
        nextSnapshotId,
        selection,
        projectId: view.projectId,
        revision: view.revision,
      })
        .then(() => {
          if (update.confirmation) install();
        })
        .catch(() => {
          keepSessionAfterUpdateFailure(session, '工程正在保存，MCP 连接保持有效，快照将在保存完成后同步。');
        });
    } catch {
      keepSessionAfterUpdateFailure(session, '工程正在保存，MCP 连接保持有效，快照将在保存完成后同步。');
    }
  });

  function close() {
    generation.current++;
    clear();
    setPairing(undefined);
  }

  function refreshAfterDesktopChange(session: Pairing, view: ProjectView) {
    if (!session.commands || session.update || !session.snapshot) return;
    const latestView = projectView(context.current.app);
    if (!matchesProjectView(latestView, view) || latestView.editorRevision !== view.editorRevision) {
      session.update = { retrying: true };
      retrySnapshotRefresh(session);
      return;
    }
    const nextSnapshotId = crypto.randomUUID();
    const latestApp = context.current.app;
    const selection = captureMcpSelection(
      latestApp,
      session.fixed && session.selection.kind === 'all' ? localAgentScope() : scope
    );
    session.update = { submitting: true };
    void invoke('begin_mcp_update', {
      sessionId: session.id,
      snapshotId: session.snapshot,
      saving: false,
      projectId: latestView.projectId,
      revision: latestView.revision,
    })
      .then(() =>
        invoke('finish_mcp_update', {
          sessionId: session.id,
          snapshotId: session.snapshot,
          nextSnapshotId,
          selection,
          projectId: latestView.projectId,
          revision: latestView.revision,
        })
      )
      .then(() => {
        if (current.current !== session || !session.commands) return;
        const currentView = projectView(context.current.app);
        if (
          !matchesProjectView(currentView, latestView) ||
          currentView.editorRevision !== latestView.editorRevision
        ) {
          keepSessionAfterUpdateFailure(session, '工程仍在变化，MCP 会在稳定后自动同步快照。');
          return;
        }
        session.commands.refresh(nextSnapshotId, selection, context.current.app.editorProject.receiptProject);
        session.snapshot = nextSnapshotId;
        session.selection = selection;
        session.view = currentView;
        session.update = undefined;
        refreshAttempts.current = 0;
        app.setNotice('桌面改动已同步，MCP 连接保持有效。');
        checkUpdate((value) => value + 1);
      })
      .catch(() => {
        keepSessionAfterUpdateFailure(session, '工程正在保存，MCP 连接保持有效，快照将在保存完成后同步。');
      });
  }

  function scheduleLocalReconnect() {
    if (!localAgentMode || !active || reconnectTimer.current !== undefined) return;
    reconnectTimer.current = window.setTimeout(() => {
      reconnectTimer.current = undefined;
      if (current.current || busy || !active || !app.timeline) return;
      void begin(true);
    }, 250);
  }

  async function handleCommand(session: Pairing, callId: string, request: unknown) {
    if (!session.commands || !session.approved) return;
    const identity = { sessionId: session.id, callId };
    let claim: unknown;
    try {
      claim = await invoke<unknown>('claim_mcp', identity);
    } catch {
      // 过期、重复或已撤销的事件没有执行权，宿主由原生层直接应答。
      return;
    }
    if (
      current.current !== session ||
      !claim ||
      typeof claim !== 'object' ||
      !('checkOperation' in claim) ||
      typeof claim.checkOperation !== 'boolean'
    )
      return;
    let result: unknown;
    try {
      result = session.commands.call(request);
    } catch {
      result = { code: claim.checkOperation ? 'operation_unconfirmed' : 'not_ready' };
    }
    try {
      await invoke('reply_mcp', { ...identity, result });
    } catch {
      if (current.current === session)
        app.setError(
          claim.checkOperation
            ? '工具回执未送达，请按原操作号或任务号核对，勿重复提交。'
            : '本次查询结果未送达，请检查桌面连接。'
        );
    }
  }

  async function begin(fixed = false) {
    if (!active || current.current || busy) return;
    const events = window.__TAURI__?.event;
    if (!events) return;
    const turn = ++generation.current;
    setBusy(true);
    try {
      const selection = captureMcpSelection(app, scope);
      const view = projectView(app);
      const id = crypto.randomUUID();
      const stop = await events.listen<unknown>('mcp-' + id, ({ payload }) => {
        const session = current.current;
        if (
          !session ||
          session.id !== id ||
          !payload ||
          typeof payload !== 'object' ||
          !('status' in payload)
        )
          return;
        if (
          payload.status === 'command' &&
          'callId' in payload &&
          typeof payload.callId === 'string' &&
          'request' in payload
        ) {
          void handleCommand(session, payload.callId, payload.request);
        } else if (payload.status === 'closed') {
          const expiredBeforeApproval =
            session.config !== undefined &&
            !session.approved &&
            session.expiresAt !== undefined &&
            Date.now() >= session.expiresAt;
          if (session.config !== undefined && !session.approved) {
            failPairing(
              session.fixed
                ? '本轮等待已结束，请重新点「等待连接」。'
                : expiredBeforeApproval
                  ? PAIRING_EXPIRED_MESSAGE
                  : '宿主连接已关闭。可重新生成配置后再试。'
            );
          } else {
            close();
            if ('failed' in payload && payload.failed === true) app.setError('MCP 连接已中断，请重新配对。');
            else app.setNotice('MCP 连接已关闭或过期。');
            scheduleLocalReconnect();
          }
        } else if (
          payload.status === 'pending' &&
          !session.approved &&
          !session.peer &&
          'pid' in payload &&
          typeof payload.pid === 'number' &&
          Number.isSafeInteger(payload.pid) &&
          payload.pid > 0 &&
          'host' in payload &&
          typeof payload.host === 'string'
        ) {
          const peer = { pid: payload.pid, host: payload.host };
          current.current = { ...session, peer };
          setPairing(current.current);
        }
      });
      if (turn !== generation.current) {
        stop();
        return;
      }
      const latest = projectView(context.current.app);
      if (!matchesProjectView(latest, view) || latest.editorRevision !== view.editorRevision) {
        stop();
        failPairing('工程已变化，请重新开启 MCP 共享。');
        return;
      }
      current.current = { id, selection, stop, fixed, view };
      const config = await invoke<unknown>('open_mcp', {
        workspaceId,
        revision: view.revision,
        projectId: view.projectId,
        sessionId: id,
        fixed,
      });
      if (current.current?.id !== id) {
        await invoke('close_mcp', { sessionId: id });
        return;
      }
      const json = connectionConfig(config, fixed ? '--pair' : id);
      if (
        !config ||
        typeof config !== 'object' ||
        !('pairingExpiresAt' in config) ||
        typeof config.pairingExpiresAt !== 'string' ||
        !Number.isFinite(Date.parse(config.pairingExpiresAt))
      )
        throw Error('未能生成连接配置。');
      current.current = { ...current.current, config: json, expiresAt: Date.parse(config.pairingExpiresAt) };
      setPairing(current.current);
    } catch (reason) {
      if (turn === generation.current)
        failPairing(reason instanceof Error ? reason.message : 'MCP 连接失败。');
    } finally {
      if (turn === generation.current) setBusy(false);
    }
  }

  async function approve() {
    if (!pairing?.peer || current.current !== pairing || busy) return;
    if (pairing.expiresAt !== undefined && pairing.expiresAt <= Date.now()) {
      failPairing(pairing.fixed ? '等待已过期，请重新点「等待连接」。' : PAIRING_EXPIRED_MESSAGE);
      return;
    }
    setBusy(true);
    try {
      const enabled = mcpPreferences?.mcp_edit === true;
      const allowHistory = mcpPreferences?.mcp_history === true;
      const scriptEnabled = mcpPreferences?.mcp_script === true;
      if ((enabled || allowHistory) && hasHiddenClips(app))
        throw Error('工程包含隐藏片段，请先调整轨道后再授权整片操作或历史核对。');
      const approval = await invoke<unknown>('approve_mcp', {
        sessionId: pairing.id,
        pid: pairing.peer.pid,
        selection: pairing.selection,
        automation: enabled,
        script: scriptEnabled,
        history: allowHistory,
        persistent: localAgentMode && pairing.fixed,
      });
      if (
        !approval ||
        typeof approval !== 'object' ||
        !('snapshotId' in approval) ||
        typeof approval.snapshotId !== 'string' ||
        !('caller' in approval) ||
        (approval.caller !== null && typeof approval.caller !== 'string')
      )
        throw Error('共享授权未生效。');
      const snapshot = approval.snapshotId;
      if (current.current !== pairing) return;
      const installed: Pairing = { ...pairing, approved: true, snapshot };
      const authorized = () => current.current === installed;
      // 首条命令可能先于 ready_mcp 回包。就绪时显示实际阶段，避免覆盖刚到的确认请求。
      let activity: McpActivity = 'connected';
      let ready = false;
      const onActivity = (next: McpActivity) => {
        activity = next;
        if (ready && authorized()) app.setMcpActivity(next);
      };
      const historyAccess = {
        receipts: operationReceipts,
        workspace: workspaceId,
        project: app.editorProject.receiptProject,
      };
      const editingCommands = enabled
        ? createEditingSession(snapshot, () => context.current, authorized, {
            ...historyAccess,
            agentName: cursorAgent(pairing.peer?.host),
            sessionId: installed.id,
            script: scriptEnabled,
            direct: localAgentMode && pairing.fixed,
            onActivity,
            caller: approval.caller ?? pairing.id,
            clips: pairing.selection.clips,
            check: () =>
              invoke<void>('check_mcp', { sessionId: installed.id, snapshotId: installed.snapshot }),
            requestLocalMedia:
              localMedia &&
              ((request) => {
                const controller = context.current.localMedia;
                if (
                  !authorized() ||
                  !controller ||
                  request.snapshotId !== installed.snapshot ||
                  installed.selection.kind !== 'all'
                )
                  return Promise.reject(Error('共享已失效。'));
                return controller.request(request, installed.peer?.pid);
              }),
            requestProject:
              projectActions &&
              ((action, options) =>
                projectActions.current?.request(action, options) ?? Promise.resolve(false)),
            update: {
              async begin(saving) {
                if (!authorized() || installed.update) throw Error('共享已结束或仍在更新。');
                const update = {};
                installed.update = update;
                const view = projectView(context.current.app);
                try {
                  await invoke('begin_mcp_update', {
                    sessionId: installed.id,
                    snapshotId: installed.snapshot,
                    saving,
                    projectId: view.projectId,
                    revision: view.revision,
                  });
                  if (!authorized()) throw Error('共享已结束。');
                } catch (reason) {
                  if (installed.update === update) installed.update = undefined;
                  throw reason;
                }
              },
              expect(change, saved) {
                if (!authorized() || !installed.update) return;
                const app = context.current.app;
                const view = projectView(app);
                if (
                  !matchesProjectView(view, installed.view) ||
                  view.editorRevision !== installed.view.editorRevision
                ) {
                  keepSessionAfterUpdateFailure(
                    installed,
                    '工程已变化，本次操作已停止。MCP 连接保持有效，请重新获取快照后再试。'
                  );
                  throw Error('工程已变化，请重新获取快照后再试。');
                }
                installed.update.expected = {
                  draft: app.editorProject.draftFingerprintFor(change),
                  assets: change.assets ?? app.assets,
                  projectId: saved?.id ?? installed.view.projectId,
                  revision: saved?.revision ?? installed.view.revision,
                };
              },
              abort() {
                if (!authorized() || !installed.update) return;
                const snapshot = installed.snapshot;
                installed.update.confirmation?.reject();
                installed.update = { retrying: true };
                void invoke('abort_mcp_update', { sessionId: installed.id, snapshotId: snapshot }).catch(
                  () => undefined
                );
                app.setNotice('本次修改未完成核对，MCP 连接保持有效。');
                retrySnapshotRefresh(installed);
              },
              finishAndWait() {
                const update = installed.update;
                if (!authorized() || !update?.expected || update.finished)
                  return Promise.reject(Error('本次修改未获确认。'));
                return new Promise<void>((resolve, reject) => {
                  const timer = window.setTimeout(() => {
                    if (authorized() && installed.update === update) {
                      keepSessionAfterUpdateFailure(
                        installed,
                        '共享快照核对超时，请先查询原操作结果。MCP 连接保持有效。'
                      );
                    }
                  }, 15000);
                  update.confirmation = {
                    resolve() {
                      window.clearTimeout(timer);
                      resolve();
                    },
                    reject() {
                      window.clearTimeout(timer);
                      reject(Error('未能核对共享快照。'));
                    },
                  };
                  update.finished = true;
                  checkUpdate((turn) => turn + 1);
                });
              },
              finish() {
                if (!authorized() || !installed.update) return;
                installed.update.finished = true;
                checkUpdate((turn) => turn + 1);
              },
            },
          })
        : undefined;
      const historyCommands = allowHistory
        ? createOperationReceiptSession(authorized, historyAccess)
        : undefined;
      installed.commands =
        editingCommands || historyCommands
          ? {
              call(request: unknown) {
                const name =
                  request &&
                  typeof request === 'object' &&
                  'name' in request &&
                  typeof request.name === 'string'
                    ? request.name
                    : '';
                return name === 'get_operation_receipt'
                  ? (historyCommands?.call(request) ?? { code: 'permission_denied' })
                  : (editingCommands?.call(request) ?? { code: 'permission_denied' });
              },
              refresh(snapshot, selection, project) {
                historyAccess.project = project;
                editingCommands?.refresh(snapshot, selection.clips, project);
              },
              close() {
                editingCommands?.close();
                historyCommands?.close();
              },
            }
          : undefined;
      // 原生层发出第一条命令时，处理器必须已经属于本轮会话。
      current.current = installed;
      if (installed.commands) await invoke('ready_mcp', { sessionId: pairing.id, snapshotId: snapshot });
      if (current.current !== installed) return;
      ready = true;
      app.setMcpActivity(activity);
      setPairing(current.current);
      app.setNotice('本机 Agent 已接入当前工程。');
    } catch (reason) {
      if (current.current?.id === pairing.id) {
        const expired =
          reason === PAIRING_EXPIRED_MESSAGE ||
          (pairing.expiresAt !== undefined && Date.now() >= pairing.expiresAt);
        failPairing(
          expired ? PAIRING_EXPIRED_MESSAGE : reason instanceof Error ? reason.message : 'MCP 连接失败。'
        );
      }
    } finally {
      if (current.current?.id === pairing.id) setBusy(false);
    }
  }

  useEffect(() => {
    if (
      !localAgentMode ||
      !isDesktop ||
      !isMac ||
      !mcpPreferences?.mcp_enabled ||
      !active ||
      !app.timeline ||
      current.current ||
      busy
    )
      return;
    void begin(true);
  }, [active, app.timeline, mcpPreferences?.mcp_enabled, projectGeneration, workspaceId, scopeKey]);

  useEffect(() => {
    if (
      !localAgentMode ||
      !isDesktop ||
      !isWindows ||
      !mcpPreferences?.mcp_enabled ||
      !active ||
      !app.timeline
    )
      return;
    const sessionId = crypto.randomUUID();
    const authorized = () => windowsSession.current?.id === sessionId;
    const historyAccess = {
      receipts: operationReceipts,
      workspace: workspaceId,
      project: app.editorProject.receiptProject,
    };
    const history = mcpPreferences.mcp_history
      ? createOperationReceiptSession(authorized, historyAccess)
      : undefined;
    let revision = 0;
    const sync = async () => {
      const session = windowsSession.current;
      if (!session || session.id !== sessionId) return;
      const currentApp = context.current.app;
      const turn = ++revision;
      session.snapshot = '';
      try {
        if ((mcpPreferences.mcp_edit || mcpPreferences.mcp_history) && hasHiddenClips(currentApp))
          throw Error('请先检查隐藏的片段。');
        const selection = captureMcpSelection(currentApp, localAgentScope());
        const nextSnapshot = crypto.randomUUID();
        await invoke('bind_mcp_windows', {
          sessionId,
          selection,
          workspaceId: currentApp.editorProject.workspaceId,
          projectId: currentApp.editorProject.id,
          revision: currentApp.editorProject.revision,
          snapshotId: nextSnapshot,
        });
        if (!authorized() || turn !== revision) return;
        historyAccess.project = currentApp.editorProject.receiptProject;
        session.commands.refresh(nextSnapshot, selection.clips, historyAccess.project);
        session.snapshot = nextSnapshot;
      } catch (reason) {
        if (authorized() && turn === revision) {
          await invoke('unbind_mcp_windows', { sessionId });
          context.current.localMedia?.disconnect(sessionId);
        }
        throw reason;
      }
    };
    const refresh = () =>
      sync().catch(() => {
        if (authorized()) app.setNotice('当前工程暂时无法共享，请检查时间线和本机 MCP 连接。');
      });
    const check = async () => {
      if (!authorized() || !windowsSession.current?.snapshot || !mcpPreferences.mcp_edit)
        throw Error('当前工程未授权编辑。');
    };
    const commands = createEditingSession(crypto.randomUUID(), () => context.current, authorized, {
      ...historyAccess,
      sessionId,
      caller: 'windows-local-agent',
      script: mcpPreferences.mcp_script,
      direct: true,
      clips: [],
      check,
      requestLocalMedia:
        localMedia &&
        ((request) => {
          const controller = context.current.localMedia;
          if (!authorized() || !controller || request.snapshotId !== windowsSession.current?.snapshot)
            return Promise.reject(Error('共享已失效。'));
          return controller.request(request);
        }),
      requestProject:
        projectActions &&
        ((action, options) => projectActions.current?.request(action, options) ?? Promise.resolve(false)),
      update: {
        begin: check,
        expect() {},
        finish() {
          void refresh();
        },
        finishAndWait: sync,
        abort() {},
      },
    });
    windowsSession.current = { id: sessionId, snapshot: '', commands };
    windowsSync.current = refresh;
    const listener = window.__TAURI__?.event.listen<unknown>('mcp-windows-command', ({ payload }) => {
      if (
        !authorized() ||
        !payload ||
        typeof payload !== 'object' ||
        !('callId' in payload) ||
        typeof payload.callId !== 'string' ||
        !('request' in payload)
      )
        return;
      const request = payload.request;
      const name = request && typeof request === 'object' && 'name' in request ? request.name : undefined;
      const denied = { code: 'permission_denied' };
      const result =
        !windowsSession.current?.snapshot ||
        !('sessionId' in payload) ||
        payload.sessionId !== sessionId ||
        !('snapshotId' in payload) ||
        payload.snapshotId !== windowsSession.current.snapshot
          ? { code: 'snapshot_stale' }
          : name === 'get_operation_receipt'
            ? (history?.call(request) ?? denied)
            : mcpPreferences.mcp_edit
              ? commands.call(request)
              : denied;
      void invoke('reply_mcp_windows', { callId: payload.callId, result }).catch(() => {
        if (authorized()) app.setNotice('MCP 回执发送失败，请用原操作号核对结果。');
      });
    });
    return () => {
      windowsSync.current = undefined;
      windowsSession.current = undefined;
      commands.close();
      history?.close();
      context.current.localMedia?.disconnect(sessionId);
      void listener?.then((stop) => stop()).catch(() => app.setNotice('MCP 监听已失效。'));
      void invoke('unbind_mcp_windows', { sessionId }).catch(() =>
        app.setNotice('请检查本机 MCP 连接状态。')
      );
    };
  }, [active, app.editorProject.receiptProject, mcpPreferences, projectGeneration, workspaceId]);

  useEffect(() => {
    if (isWindows) void windowsSync.current?.();
  }, [
    active,
    app.editorRevision,
    app.editorProject.id,
    app.editorProject.revision,
    app.editorProject.receiptProject,
    mcpPreferences,
    projectGeneration,
    workspaceId,
  ]);

  useEffect(() => {
    if (!localAgentMode || !pairing?.fixed || !pairing.peer || pairing.approved || busy) return;
    void approve();
  }, [pairing?.id, pairing?.peer?.pid, pairing?.approved, busy]);

  if (!isDesktop || (!isMac && !isWindows)) return null;
  const config = isWindows ? windowsConfig : pairing?.config;
  const fixed = isWindows || pairing?.fixed;
  function hideConfig() {
    if (isWindows) setWindowsConfig(undefined);
    else if (pairing?.fixed) setShownConfig(undefined);
    else close();
  }
  async function showWindowsConfig() {
    const turn = generation.current;
    setBusy(true);
    try {
      const settings = await invoke<unknown>('mcp_config');
      if (turn === generation.current) setWindowsConfig(connectionConfig(settings, '--pair'));
    } catch {
      if (turn === generation.current) app.setError('无法读取桌面 MCP 配置，请检查安装时的 MCP 设置。');
    } finally {
      if (turn === generation.current) setBusy(false);
    }
  }
  function copyConfig(json: string) {
    void navigator.clipboard
      .writeText(json)
      .then(() => app.setNotice('MCP 配置已复制，可粘贴到支持 stdio 的 Agent。'))
      .catch(() => app.setError('无法复制 MCP 配置，请选择配置文本手动复制。'));
  }
  return (
    <>
      <AgentConnections app={app} blocked={previewing || editBusy || !!editor.result}>
        {mcpPreferences?.mcp_enabled && (
          <Button
            size="sm"
            variant={pairing?.approved ? 'primary' : 'ghost'}
            title="桌面 MCP，仅连接当前工程"
            disabled={busy || !active}
            data-cursor-origin="mcp"
            label={
              isWindows
                ? '桌面 MCP'
                : pairing?.approved
                  ? 'MCP 已连接'
                  : config
                    ? '复制 MCP 配置'
                    : '连接通用 Agent'
            }
            onClick={() => {
              if (isWindows) {
                void showWindowsConfig();
                return;
              }
              if (!config) {
                void begin(false);
                return;
              }
              if (pairing?.fixed) setShownConfig(pairing.id);
              copyConfig(config);
            }}
          />
        )}
      </AgentConnections>
      {config && (isWindows || (pairing?.fixed ? shownConfig === pairing.id : !pairing?.approved)) && (
        <FormDialog
          title="通用 Agent MCP"
          size="compact"
          onClose={hideConfig}
          trackChanges={false}
          actions={
            <>
              <Button variant="ghost" label={fixed ? '关闭' : '关闭连接'} onClick={hideConfig} />
              <Button variant="primary" label="复制 JSON 配置" onClick={() => copyConfig(config)} />
            </>
          }
        >
          <p>把下面的 JSON 粘贴到本机 MCP 客户端。请选择标准 stdio 连接，并在荔剪中打开要编辑的工程。</p>
          <pre className="mcp-config-preview">{config}</pre>
          <p className="helper">
            {fixed
              ? '固定配置可以重复使用，切换工程后请重新检查连接状态。'
              : '一次性配对过期后请重新生成配置。'}
            工程读写和素材导入仍由本机授权控制。
          </p>
        </FormDialog>
      )}
    </>
  );
}
