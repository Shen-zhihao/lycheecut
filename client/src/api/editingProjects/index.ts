// 仅向工程索引提交本机已保存的工程摘要。
import { request } from '@/api';
import type { EditorProjectList } from '@/hooks/useEditorProject';

export type EditingProjectSyncInput = {
  id: string;
  name: string;
  revision: string;
  local_updated_at: number;
  device_id?: string;
};

export type EditingProjectSummary = EditingProjectSyncInput & {
  synced_at?: string;
};

function editingProjectPath(id?: string) {
  return `/editing/projects${id ? `/${encodeURIComponent(id)}` : ''}`;
}

export async function syncEditingProject(
  base: string,
  token: string,
  input: EditingProjectSyncInput,
) {
  return request<EditingProjectSummary>(
    base,
    token,
    editingProjectPath(input.id),
    input,
    'PUT',
  );
}

export async function syncEditingProjects(
  base: string,
  token: string,
  list: EditorProjectList,
  deviceId: string,
  signal: AbortSignal,
  deletedId?: string,
) {
  const { items, unavailable_roots, unreadable_files } = list;
  if (!Array.isArray(items) || !Number.isSafeInteger(unavailable_roots) || unavailable_roots < 0 ||
    !Number.isSafeInteger(unreadable_files) || unreadable_files < 0) {
    throw Error('本机剪辑工程列表不完整。');
  }
  const summaries = items.flatMap((item): EditingProjectSyncInput[] => {
    if (!item || typeof item !== 'object') return [];
    const { id, name, revision, updated_at } = item;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
      typeof name !== 'string' || !name.trim() || Array.from(name).length > 120 ||
      typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision) ||
      !Number.isSafeInteger(updated_at) || updated_at <= 0) {
      return [];
    }
    return [{ id, name, revision, local_updated_at: updated_at, device_id: deviceId }];
  });
  const incomplete = unavailable_roots > 0 || unreadable_files > 0 || summaries.length !== items.length;
  const limit = 500;
  // 顶层 device_id 会让服务端清除本机缺席项，只有完整单批快照可以携带。
  const replace = !incomplete && summaries.length <= limit;
  if (deletedId && !replace && !summaries.some(item => item.id === deletedId)) {
    // 不完整的扫描不能覆盖整台电脑的索引，只移除本次明确删除的工程。
    await request<void>(base, token, editingProjectPath(deletedId), { device_id: deviceId },
      'DELETE', undefined, signal, { expectedStatus: 204 });
  }
  const count = summaries.length;
  const batches = replace ? 1 : Math.ceil(count / limit);
  for (let page = 0; page < batches; page++) {
    signal.throwIfAborted();
    const batch = summaries.slice(page * limit, (page + 1) * limit);
    const response = await request<unknown>(
      base, token, `${editingProjectPath()}/sync`,
      { items: batch, ...(replace ? { device_id: deviceId } : {}) },
      'POST', undefined, signal, { expectedStatus: 200 },
    );
    const rows: unknown = response && typeof response === 'object' && 'items' in response ? response.items : undefined;
    if (!Array.isArray(rows) || rows.length !== batch.length || !rows.every((row: unknown, index) => {
      if (!row || typeof row !== 'object' || !('id' in row) || !('revision' in row) ||
        !('local_updated_at' in row) || typeof row.local_updated_at !== 'number') return false;
      const sent = batch[index];
      return row.id === sent.id && (row.local_updated_at > sent.local_updated_at ||
        (row.local_updated_at === sent.local_updated_at && row.revision === sent.revision));
    })) {
      throw Error('未能确认剪辑工程列表同步结果。');
    }
  }
  return { incomplete, count };
}

export async function listEditingProjects(
  base: string,
  token: string,
  query = '',
  limit = 50,
) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (query.trim()) params.set('q', query.trim());
  return request<{ items: EditingProjectSummary[] }>(
    base,
    token,
    `${editingProjectPath()}?${params}`,
  );
}
