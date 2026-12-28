import { useSyncExternalStore } from 'react';
import { invoke, listenRender } from './native';
import type { RenderEvent } from './native';
let owner = '';
let task = '';
let starting: Promise<string> | undefined;
let listening: Promise<() => void> | undefined;
const updates = new Set<() => void>();
const handlers = new Map<string, (event: RenderEvent) => void>();
const finishedTasks = new Set<string>();
function rememberFinished(id: string) {
  if (id) finishedTasks.add(id);
  if (finishedTasks.size > 32) finishedTasks.delete(finishedTasks.values().next().value!);
}
const emit = () => updates.forEach(fn => fn());
export const getMediaOwner = () => owner;
export const useMediaOwner = () => useSyncExternalStore(fn => { updates.add(fn); return () => updates.delete(fn); }, () => owner);
export function listenOwnedRender(id: string, fn: (event: RenderEvent) => void) { handlers.set(id, fn); return () => { handlers.delete(id); }; }
export async function startOwnedRender(id: string, args: Record<string, unknown>, beforeSubmit?: () => void) {
  if (owner)
    throw new Error('已有本地媒体任务，请先关闭预览或等待导出结束。');
  owner = id;
  task = '';
  emit();
  listening ??= listenRender(event => {
    if (!owner || !event.task_id || finishedTasks.has(event.task_id) || (task && task !== event.task_id))
      return;
    task = event.task_id;
    const current = owner;
    if (['result', 'error', 'exit', 'cancelled'].includes(event.type)) {
      rememberFinished(event.task_id);
      owner = '';
      task = '';
      emit();
    }
    handlers.get(current)?.(event);
  }).catch(error => { listening = undefined; throw error; });
  try {
    await listening;
    if (owner !== id) throw new Error('本地媒体任务已取消。');
    beforeSubmit?.();
    const pending = invoke<string>('start_render', args); starting = pending;
    let result: string;
    try { result = await pending; } finally { if (starting === pending) starting = undefined; }
    if (owner === id)
      task = result;
    return owner === id ? result : '';
  }
  catch (e) {
    if (owner === id) {
      owner = '';
      task = '';
      emit();
    }
    throw e;
  }
}
export async function cancelOwnedRender(id: string) {
  if (owner !== id)
    return;
  // Native creation must finish before cancellation; otherwise a fast template
  // switch could leave a process running after its owner was cleared.
  await starting?.catch(() => { });
  if (owner !== id) return;
  await invoke('cancel_render'); if (owner === id) {
    rememberFinished(task);
    owner = '';
    task = '';
    emit();
  }
}
