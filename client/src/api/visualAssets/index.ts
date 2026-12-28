import { request } from '@/api';
import type { LookRecord, SceneRecord } from '@/library';

export function loadVisualAsset<T extends LookRecord | SceneRecord>(base: string, token: string, resource: 'looks' | 'scenes', id: string) {
  return request<T>(base, token, `/library/${resource}/${encodeURIComponent(id)}`);
}

export function saveVisualAsset(base: string, token: string, resource: 'looks' | 'scenes', value: LookRecord | SceneRecord) {
  return request<LookRecord | SceneRecord>(base, token, `/library/${resource}${value.id ? '/' + encodeURIComponent(value.id) : ''}`,
    { ...value, name: value.name.trim() || (resource === 'looks' ? '未命名造型' : '未命名场景') }, value.id ? 'PUT' : 'POST', value.id ? undefined : crypto.randomUUID());
}

export function deleteVisualAsset(base: string, token: string, resource: 'looks' | 'scenes', id: string, version: number) {
  return request(base, token, `/library/${resource}/${encodeURIComponent(id)}`, { version }, 'DELETE');
}

export function deleteVisualUpload(base: string, token: string, id: string) {
  return request(base, token, `/library/uploads/${encodeURIComponent(id)}`, {}, 'DELETE');
}

export function setLookFile(base: string, token: string, id: string, version: number, slot: string, assetId: string) {
  return request<LookRecord>(base, token, `/library/looks/${encodeURIComponent(id)}/file`, { version, slot, asset_id: assetId });
}
