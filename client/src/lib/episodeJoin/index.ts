import { parseEpisodeAccess, parseEpisodeResult, type EpisodeAccess, type EpisodeRange } from '@/domain/episodeJoin';
import { invoke } from '@/native';

let running: string | undefined;

export async function stopEpisodeJoin() {
  if (running) await invoke('cancel_episode_join', { operationId: running });
}

export function episodeJoinActive() {
  return !!running;
}

export function episodeAccess(workspaceId: string, action: 'choose' | 'status' | 'revoke' | 'allowPhone' | 'stopPhone', deviceId?: string, generation?: string) {
  return invoke<unknown>('episode_access', { workspaceId, action, deviceId, generation }).then(parseEpisodeAccess);
}

export function joinError(reason: unknown) {
  const detail = reason instanceof Error ? reason.message : reason;
  return typeof detail === 'string' && /^[\u3400-\u9fff 0-9，。、。]+$/u.test(detail)
    ? detail : '拼接未确认，请检查本机工程和目标目录。';
}

export async function joinFromPhone(workspaceId: string, requestId: string, deviceId: string, range: EpisodeRange,
  signal: AbortSignal, progress: (stage: string) => void, verify: () => Promise<void>) {
  const access = await episodeAccess(workspaceId, 'status');
  signal.throwIfAborted();
  if (!access || access.phone !== deviceId) throw Error('请在电脑的拼接目录中允许当前手机拼接。');
  if (!window.__TAURI__) throw Error('请在桌面端运行。');
  const off = await window.__TAURI__.event.listen<unknown>('episode-join-check', async ({ payload }) => {
    if (!payload || typeof payload !== 'object' || !('operationId' in payload) || payload.operationId !== requestId ||
      !('challenge' in payload) || typeof payload.challenge !== 'string') return;
    let allowed = false;
    try {
      signal.throwIfAborted();
      await verify();
      allowed = !signal.aborted;
    } catch {
      progress('手机连接已变化，正在停止拼接');
    }
    await invoke('confirm_episode_join', { challenge: payload.challenge, allowed }).catch(() => progress('手机授权核对已过期'));
  });
  try {
    return await joinEpisodes(workspaceId, requestId, range, access, signal, progress, deviceId);
  } finally {
    off();
  }
}

export async function joinEpisodes(workspaceId: string, operationId: string, range: EpisodeRange, access: EpisodeAccess,
  signal: AbortSignal, progress: (stage: string) => void, deviceId?: string) {
  const { first, last, parent, source } = range;
  if (running) throw Error('本机正在拼接。');
  if (source && source !== access.source && source !== access.source.split('/').at(-1)) throw Error('素材目录与指令不符，请重新授权。');
  let stop: (() => void) | undefined;
  const cancel = () => {
    void invoke('cancel_episode_join', { operationId }).catch(() => progress('取消结果待核对'));
  };
  running = operationId;
  try {
    stop = await window.__TAURI__?.event.listen<unknown>('episode-join-progress', ({ payload }) => {
      if (!signal.aborted && payload && typeof payload === 'object' && 'operationId' in payload && payload.operationId === operationId &&
        'stage' in payload && typeof payload.stage === 'string') progress(payload.stage);
    });
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    const request = { first, last, parent, sameFolder: range.sameFolder === true, generation: access.generation, operationId, deviceId };
    return parseEpisodeResult(await invoke<unknown>('join_episodes', { workspaceId, request }));
  } finally {
    running = undefined;
    signal.removeEventListener('abort', cancel);
    stop?.();
  }
}
