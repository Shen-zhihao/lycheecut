import { request } from '@/api';
import type { Paged } from '@/components/Pagination';
import type { SavedVoice } from '@/domain/voiceLibrary';

export function listSavedVoices(base: string, token: string, page: number, query: string) {
  return request<Paged<SavedVoice>>(base, token, `/voice/library?page=${page}&page_size=8&q=${encodeURIComponent(query)}`);
}

export function createSavedVoice(base: string, token: string, name: string) {
  return request<SavedVoice>(base, token, '/voice/library', { name });
}

export function renameSavedVoice(base: string, token: string, voice: SavedVoice) {
  return request(base, token, `/voice/library/${voice.id}`, { name: voice.name, version: voice.version || 0 }, 'PUT');
}

export function deleteSavedVoice(base: string, token: string, voice: SavedVoice) {
  return request(base, token, `/voice/library/${voice.id}`, { version: voice.version || 0 }, 'DELETE');
}

export function discardVoiceUpload(base: string, token: string, id: string) {
  return request(base, token, `/library/uploads/${id}`, {}, 'DELETE');
}

export function reconcileVoiceSample(base: string, token: string, jobId: string) {
  return request(base, token, `/voice/jobs/${jobId}/reconcile`, {});
}
