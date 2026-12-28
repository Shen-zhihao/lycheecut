import { request } from '@/api';
import type { Asset } from '@/api';
import type { CharacterRecord } from '@/library';
import type { SharedRole, SharedSummary, Submission } from '@/domain/sharedCharacters';

export function readSharedAsset(base: string, token: string, id: string) { return request<Asset>(base, token, '/library/shared-assets/' + encodeURIComponent(id)); }
export function sharedCharacters(base: string, token: string, admin: boolean, page: number) {
  const path = admin ? '/admin/shared-characters' : `/library/shared?page=${page}&page_size=8`;
  return request<{ items: SharedSummary[]; page?: number; pages?: number; total?: number ;}>(base, token, path);
}
export function sharedSubmissions(base: string, token: string, admin: boolean, page?: number) {
  const path = admin ? '/admin/shared-submissions' : '/library/shared-submissions' + (page === undefined ? '' : `?page=${page}&page_size=8`);
  return request<{ items: Submission[]; page?: number; pages?: number }>(base, token, path);
}
export function readSharedRole(base: string, token: string, id: string) { return request<SharedRole>(base, token, '/library/shared/' + encodeURIComponent(id)); }
export function submitSharedRole(base: string, token: string, input: { character_id: string; revision: number; contributor: string; description: string; shared_id?: string; base_version?: number ;}) {
  return request<Submission>(base, token, '/library/shared-submissions', input, 'POST', crypto.randomUUID());
}
export function setSharedPublication(base: string, token: string, id: string, input: { hidden: boolean; version: number; publication_revision: number ;}) {
  return request<SharedRole>(base, token, '/admin/shared-characters/' + encodeURIComponent(id) + '/publication', input, 'PUT');
}
export function reviewSharedSubmission(base: string, token: string, id: string, approve: boolean, note: string) { return request<Submission>(base, token, '/admin/shared-submissions/' + encodeURIComponent(id) + '/review', { approve, note }); }
export function copySharedRole(base: string, token: string, id: string, version: number) { return request<CharacterRecord>(base, token, '/library/shared/' + encodeURIComponent(id) + '/copy', { version }, 'POST', crypto.randomUUID()); }
