export interface LoginSession { base: string; token: string; expires_at: string }
export function sessionBase(value: string): string {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('无效的服务地址');
  return url.toString().replace(/\/+$/, '').replace(/\/api\/v1$/, '');
}
export function usableSession(value: unknown, base: string, now = Date.now()): value is LoginSession {
  if (!value || typeof value !== 'object') return false;
  const session = value as Partial<LoginSession>;
  try {
    return typeof session.base === 'string' && sessionBase(session.base) === sessionBase(base)
      && typeof session.token === 'string' && session.token.length > 0 && session.token.length <= 1024 && !/\s/.test(session.token)
      && typeof session.expires_at === 'string' && Number.isFinite(Date.parse(session.expires_at)) && Date.parse(session.expires_at) > now;
  } catch { return false; }
}
// A single ordered queue prevents a delayed save from restoring a session after logout.
export function sessionRepository(backend: { load(): Promise<unknown>; save(value: LoginSession): Promise<void>; clear(): Promise<void> }) {
  let pending: Promise<unknown> = Promise.resolve();
  function ordered<T>(action: () => Promise<T>): Promise<T> {
    const next = pending.then(action, action); pending = next.catch(() => {}); return next;
  }
  return { load: () => ordered(backend.load), save: (value: LoginSession) => ordered(() => backend.save(value)), clear: () => ordered(backend.clear) };
}
