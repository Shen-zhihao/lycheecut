// 在挂载工作区前确定账号；旧工作区的异步清理不能清除新会话。
import { useEffect, useRef, useState } from 'react';
import { invoke, isDesktop, isMac } from '@/native';
import { sessionBase, sessionRepository, usableSession, type LoginSession } from '@/sessionPolicy';

const repository = sessionRepository({
  load: () => (isDesktop ? invoke<unknown>('load_login_session') : Promise.resolve(null)),
  save: (session) => (isDesktop ? invoke<void>('save_login_session', { session }) : Promise.resolve()),
  clear: () => (isDesktop ? invoke<void>('clear_login_session') : Promise.resolve()),
});

interface WorkspaceSession {
  id: string;
  owner: string;
  userId: string | null;
  session: LoginSession | null;
  message: string;
}

async function activate(
  base: string,
  session: LoginSession | null,
  account?: string
): Promise<WorkspaceSession> {
  const result: unknown = isDesktop
    ? await invoke('activate_workspace', { base, token: session?.token ?? null })
    : {
        id: crypto.randomUUID(),
        owner: JSON.stringify([base, 'lycheecut', 'lycheecut', account ?? null]),
        userId: account ?? null,
      };
  if (
    !result ||
    typeof result !== 'object' ||
    !('id' in result) ||
    typeof result.id !== 'string' ||
    !result.id ||
    !('owner' in result) ||
    typeof result.owner !== 'string' ||
    !result.owner ||
    !('userId' in result) ||
    !(typeof result.userId === 'string' || result.userId === null) ||
    Boolean(session) !== Boolean(result.userId) ||
    (account && result.userId !== account)
  ) {
    throw Error('无法确认本机工作区所属账号，请重新登录。');
  }
  return { id: result.id, owner: result.owner, userId: result.userId, session, message: '' };
}

export function useLoginSession(apiBase: string) {
  const base = sessionBase(apiBase);
  const [workspace, setWorkspace] = useState<WorkspaceSession>();
  const [failure, setFailure] = useState('');
  const current = useRef<WorkspaceSession>(undefined);
  const commit = (next: WorkspaceSession) => {
    current.current = next;
    setWorkspace(next);
  };

  useEffect(() => {
    let live = true;
    async function restore() {
      // 只有经原生确认的本次受信交接可恢复已有登录。普通启动不读取钥匙串。
      let message = '';
      if (isDesktop && isMac) {
        try {
          const owner = await invoke<unknown>('desktop_handoff', { action: 'startup', workspaceId: '' });
          if (!live) return;
          if (typeof owner === 'string' && /^[a-f0-9]{64}$/.test(owner)) {
            const saved = await repository.load();
            if (!live) return;
            if (!usableSession(saved, base)) throw Error('登录已过期。');
            const restored = await activate(base, saved);
            if (!live) return;
            if (restored.owner !== owner) throw Error('账号已变化。');
            commit(restored);
            return;
          }
        } catch {
          message = '未能恢复桌面交接，已进入访客工作区。请在本机核对登录和授权。';
        }
      }
      if (!live) return;
      const guest = await activate(base, null);
      if (live) commit({ ...guest, message });
    }
    void restore().catch(() => {
      if (live) setFailure('无法打开本机工作区，请关闭正在处理的本机任务后重启。');
    });
    return () => {
      live = false;
    };
  }, [base]);

  async function accept(value: Omit<LoginSession, 'base'>, userId: string) {
    const session = { ...value, base };
    if (!usableSession(session, base) || typeof userId !== 'string' || !userId.trim())
      throw Error('服务返回的登录会话无效，请重新登录。');
    if (current.current !== workspace) return;
    const next = await activate(base, session, userId);
    try {
      await repository.save(session);
    } catch {
      next.message = '本次已登录，但系统未能保存登录状态，下次启动仍需登录。';
    }
    commit(next);
  }

  async function clear(message = '') {
    if (current.current !== workspace) return;
    const guest = await activate(base, null);
    guest.message = message;
    try {
      await repository.clear();
    } catch {
      guest.message = '系统登录记录未能清除，下次启动仍会校验服务端有效性。';
    }
    commit(guest);
  }

  const session = workspace?.session;
  return {
    workspace,
    failure,
    token: session?.token ?? '',
    restoring: !workspace,
    accept,
    clear,
    expired: () => Boolean(session && !usableSession(session, base)),
  };
}

export type ActiveLogin = ReturnType<typeof useLoginSession> & { workspace: WorkspaceSession };
