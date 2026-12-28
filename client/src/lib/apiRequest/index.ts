import { recordUIIssue } from '@/uiDiagnostics';

export function apiUrl(base: string, path: string): string {
  const url = new URL(base);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('接口地址须为不含账号、查询参数的 HTTP(S) 地址。');
  const prefix = url.toString().replace(/\/$/, '').replace(/\/api\/v1$/, '');
  return `${prefix}/api/v1${path}`;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export async function request<T>(
  base: string, token: string, path: string, data?: unknown, method?: string, idempotencyKey?: string, signal?: AbortSignal,
  options?: { cache?: RequestCache; expectedStatus?: number; },
): Promise<T> {
  const timeout = AbortSignal.timeout(path.startsWith('/tools/upscale') ? 1_800_000 : 15_000);
  const response = await fetch(apiUrl(base, path), {
    method: method ?? (data === undefined ? 'GET' : 'POST'),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(options?.cache ? { cache: options.cache } : {}),
  });
  if (options?.expectedStatus !== undefined && response.status !== options.expectedStatus) {
    throw new ApiError('请求未完成，请核对最新状态。', response.status);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(typeof body?.error === 'string' ? body.error : body?.error?.message ?? body?.message ?? `接口请求失败 (${response.status})`,
      response.status, typeof body?.error?.code === 'string' ? body.error.code : undefined);
  }
  if (response.status === 204) return undefined as T;
  try {
    return await response.json() as T;
  } catch (error) {
    recordUIIssue('response-incomplete', error);
    throw new ApiError('服务响应未完整接收，请查看最新状态。', response.status);
  }
}
