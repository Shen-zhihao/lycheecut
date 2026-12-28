import { request } from '@/api';
import type { User } from '@/api';

export function adminUsers(base: string, token: string) {
  return request<{ items: User[] ;}>(base, token, '/admin/users');
}

export async function changeAdminUserRole(base: string, token: string, id: string, role: 'admin' | 'user') {
  await request(base, token, `/admin/users/${encodeURIComponent(id)}/role`, { role }, 'PUT');
  return request<{ user: User ;}>(base, token, '/auth/me');
}
