// 主窗口按工作区读取多轨导出队列，后台刷新只发出列表查询。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invoke, isDesktop } from '@/native';
import {
  parseQueueSnapshot,
  queueControl,
  queueRequest,
  type QueueAction,
  type QueueRequest,
  type QueueSnapshot,
} from '@/domain/exportQueue';

type Command =
  | { name: 'list_export_queue'; silent?: boolean }
  | { name: 'control_export_queue'; action: QueueAction; id?: string }
  | { name: 'enqueue_exports'; request: QueueRequest };

const empty: QueueSnapshot = { items: [], paused: false, parallelism: 2 };
const initial = { snapshot: empty, loading: false, busy: false, readError: '', writeError: '' };

export function useExportQueue(workspaceId: string, visible: boolean) {
  const scope = useMemo(() => ({ workspaceId }), [workspaceId]);
  const session = useRef<{ scope: typeof scope; pending?: Command } | null>(null);
  const [state, setState] = useState({ ...initial, scope });
  const { snapshot, loading, busy, readError, writeError } = state.scope === scope ? state : initial;

  const run = useCallback(
    async (command: Command) => {
      const current = session.current;
      if (!current || current.scope !== scope) return false;
      const read = command.name === 'list_export_queue';
      // 不排队重放写入。允许用户操作取代正在等待的查询，旧查询不能覆盖新回执。
      if (current.pending && (read || current.pending.name !== 'list_export_queue')) return false;
      current.pending = command;
      const ownsRequest = () => session.current === current && current.pending === command;
      if (!read || !command.silent) {
        setState((previous) => ({ ...previous, loading: read, busy: !read, readError: '', writeError: '' }));
      }
      try {
        const args =
          command.name === 'enqueue_exports'
            ? { request: queueRequest(command.request) }
            : command.name === 'control_export_queue'
              ? queueControl(command.action, command.id)
              : {};
        const result = await invoke<unknown>(command.name, { workspaceId: scope.workspaceId, ...args });
        if (!ownsRequest()) return false;
        if (result === null && command.name === 'enqueue_exports') {
          setState((previous) => ({ ...previous, busy: false }));
          return false;
        }
        const next = parseQueueSnapshot(result);
        setState((previous) => ({ ...previous, snapshot: next, loading: false, busy: false, readError: '' }));
        return true;
      } catch (reason) {
        // 仅向界面传递稳定的本机业务提示，未知回执保持结果未知，等待用户主动刷新。
        const known = [
          '队列最多同时保留 48 个未完成任务。',
          '每批请选择 1 至 24 个导出任务。',
          '已有一批任务正在准备。',
          '工作区已变化，请重新选择导出任务。',
          '输出文件已移动或更改，请核对保存位置。',
          '文件已存在或任务副本已失效，请重新导出。',
          '素材内容已变化，请重新关联并确认工程后再导出。',
          '导出任务内容过大，请缩小工程或分批导出。',
          '工程已在其他窗口更改，请重新打开后操作。',
          '任务状态已变化，请刷新队列。',
          '请先导入素材或打开对应工程。',
        ];
        const message =
          typeof reason === 'string' && known.includes(reason)
            ? reason
            : '未能确认导出队列操作结果，请先刷新队列查看。';
        if (ownsRequest()) {
          setState((previous) => ({
            ...previous,
            loading: false,
            busy: false,
            ...(read ? { readError: '无法读取导出队列，请稍后刷新。' } : { writeError: message }),
          }));
        }
        return false;
      } finally {
        if (ownsRequest()) current.pending = undefined;
      }
    },
    [scope]
  );

  const refresh = useCallback(() => {
    void run({ name: 'list_export_queue' });
  }, [run]);
  const action = useCallback(
    (action: QueueAction, id?: string) => {
      void run({ name: 'control_export_queue', action, id });
    },
    [run]
  );
  const enqueue = useCallback((request: QueueRequest) => run({ name: 'enqueue_exports', request }), [run]);

  useLayoutEffect(() => {
    if (!isDesktop || !scope.workspaceId) return;
    const current = { scope };
    session.current = current;
    setState({ ...initial, scope, loading: true });
    // 严格模式会立即卸载并重挂，只让最后一次挂载读取。
    void Promise.resolve().then(() => {
      if (session.current === current) refresh();
    });
    return () => {
      session.current = null;
    };
  }, [scope, refresh]);

  const poll =
    visible ||
    snapshot.items.some(({ status }) =>
      ['queued', 'running', 'pausing', 'paused', 'cancelling'].includes(status)
    );
  useEffect(() => {
    if (!isDesktop || !workspaceId || !poll) return;
    const timer = window.setInterval(() => {
      void run({ name: 'list_export_queue', silent: true });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [workspaceId, poll, run]);

  return { snapshot, loading, busy, error: writeError || readError, refresh, action, enqueue };
}
