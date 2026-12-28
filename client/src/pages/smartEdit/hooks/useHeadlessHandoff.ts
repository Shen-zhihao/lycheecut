// 一个登录工作区只监听一次桌面交接。工程代次切换重挂检查器时保留正在等提交的回执。
import { useLayoutEffect } from 'react';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';
import { getMediaOwner } from '@/mediaTasks';
import { invoke, isDesktop, isMac } from '@/native';
import { listenForHandoff } from '@/pages/smartEdit/components/McpSharing/lib/headlessHandoff';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

type BusyCheck = (ownFiles: boolean) => boolean;
interface Receiver {
  app: EditorController;
  busy?: BusyCheck;
  mounts: number;
  inbox?: ReturnType<typeof listenForHandoff>;
}

// operationReceipts 在登录或工作区变化时重建。只使用其对象身份，不向回执表增写内容。
const receivers = new WeakMap<EditorController['operationReceipts'], Receiver>();

export function useHeadlessHandoff(app: EditorController, busy?: BusyCheck) {
  const ownerDocument = useWorkspaceDocument();
  const key = app.operationReceipts;
  const workspaceId = app.editorProject.workspaceId;
  useLayoutEffect(() => {
    const events = window.__TAURI__?.event;
    if (!isDesktop || !isMac || !events || !workspaceId || !app.token) return;
    const receiver: Receiver = receivers.get(key) ?? { app, mounts: 0 };
    receiver.mounts++;
    if (!receiver.inbox) {
      receivers.set(key, receiver);
      receiver.inbox = listenForHandoff({
        current: () => receiver.app,
        blocked: (ownFiles) => {
          const owner = getMediaOwner();
          return (
            !receiver.busy ||
            receiver.busy(ownFiles) ||
            Boolean(owner && (owner !== 'editor' || receiver.app.renderMode !== 'preview')) ||
            !!ownerDocument.querySelector('dialog[open],[data-popup-layer],[role="alertdialog"]')
          );
        },
        invoke: (args) => invoke('desktop_handoff', args),
        listen: (wake) => events.listen<unknown>('desktop-project-request', wake),
      });
    }
    return () => {
      receiver.mounts--;
      // 同一次 React 提交会先清理旧代次，再挂载新代次。只有实际退出工作区才关闭收件箱。
      queueMicrotask(() => {
        if (receiver.mounts) return;
        receiver.inbox?.close();
        receivers.delete(key);
      });
    };
  }, [workspaceId, key, app.token, ownerDocument]);
  useLayoutEffect(() => {
    const receiver = receivers.get(key);
    if (!receiver) return;
    receiver.app = app;
    if (busy) receiver.busy = busy;
    receiver.inbox?.committed();
    return () => {
      if (busy && receiver.busy === busy) receiver.busy = undefined;
    };
  });
}
