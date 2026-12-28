import { request } from '@/api';

export async function setCharacterPinned(base: string, token: string, id: string, pinned: boolean) {
  const result = await request<{ character_id: string; pinned: boolean; }>(base, token, `/library/characters/${encodeURIComponent(id)}/pin`, { pinned }, 'PUT');
  if (result?.character_id !== id || typeof result.pinned !== 'boolean') throw Error('置顶状态响应不完整，请刷新角色库后查看。');
  return result;
}
