import { request } from '@/api';
import type { AdminModelCatalogEntry, AdminModelConfig } from '@/domain/adminModels';

const modelPath = (id: string) => '/admin/models/' + encodeURIComponent(id);

export function listAdminModels(base: string, token: string) {
  return request<{ items: AdminModelConfig[] }>(base, token, '/admin/models');
}

export function readAdminModelCatalog(base: string, token: string) {
  return request<{ items: AdminModelCatalogEntry[] }>(base, token, '/admin/model-catalog');
}

export function saveAdminModel(base: string, token: string, config: AdminModelConfig) {
  const { id, model, label, type, functions, route, request_defaults, timeout_seconds, max_output_tokens } = config;
  return request(base, token, modelPath(id), {
    model, label, type, functions, route, request_defaults, timeout_seconds, max_output_tokens, enabled: true,
  }, 'PUT');
}

export function deleteAdminModel(base: string, token: string, id: string) {
  return request(base, token, modelPath(id), {}, 'DELETE');
}
