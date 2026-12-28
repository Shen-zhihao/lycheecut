import { request } from '@/api';
import type { Job } from '@/api';

export function latestLookTraining(base: string, token: string, lookId: string) {
  return request<{ job: Job | null; }>(base, token, `/library/looks/${encodeURIComponent(lookId)}/latest-training`);
}

export function lookTrainingJob(base: string, token: string, jobId: string) {
  return request<Job>(base, token, `/jobs/${encodeURIComponent(jobId)}`);
}

export function createLookTraining(base: string, token: string, input: {
  source_asset_ids: string[]; source_asset_id: string; draft_id?: string;
  character_id: string; look_id: string; look_name: string; description: string; model_id: string;
}, key: string) {
  return request<Job>(base, token, '/library/trainings', input, 'POST', key);
}

export function retryLookTraining(base: string, token: string, jobId: string, key: string) {
  return request<Job>(base, token, `/library/trainings/${encodeURIComponent(jobId)}/merge`, {}, 'POST', key);
}

export function restartLookTraining(base: string, token: string, jobId: string, modelId: string, key: string) {
  return request<Job>(base, token, `/library/trainings/${encodeURIComponent(jobId)}/restart`, { model_id: modelId }, 'POST', key);
}
