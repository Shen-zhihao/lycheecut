import { request } from '@/api';
import type { Job } from '@/api';

export function startCharacterPrefill(base: string, token: string, input: { name: string; description: string; asset_ids: string[]; model_id: string; target_character_id: string; target_version: number ;}) {
  return request<Job>(base, token, '/library/character-imports', input, 'POST', crypto.randomUUID());
}
export function removeCharacterPrefillUpload(base: string, token: string, id: string) { return request(base, token, '/library/uploads/' + encodeURIComponent(id), {}, 'DELETE'); }
export function cancelCharacterPrefill(base: string, token: string, id: string) { return request(base, token, `/jobs/${encodeURIComponent(id)}/cancel`, {}); }
export function applyCharacterPrefill(base: string, token: string, id: string, version: number) { return request<Job>(base, token, `/library/character-imports/${encodeURIComponent(id)}/apply`, { version }); }
