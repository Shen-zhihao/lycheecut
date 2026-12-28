const communityFragments = {
  recharge: '#/recharge',
  register: '#/account?from=tool-bind&action=register',
  bind_phone: '#/account?from=tool-bind&action=bind-phone',
} as const;

export type CommunityLinkAction = keyof typeof communityFragments;

export function communityLink(address: string | undefined, action: CommunityLinkAction): string | undefined {
  if (typeof address !== 'string' || !/^https:\/\/[^/@?#]+(?:\/|#|$)/.test(address) || /[\\\x00-\x20\x7f]/.test(address)) return;
  try {
    const url = new URL(address);
    if (url.username || url.password || address.split('#', 1)[0].includes('?') || url.hash !== communityFragments[action]) return;
    return url.href;
  } catch {
    return undefined;
  }
}

export interface CommunityStatus {
  status: 'unconfigured' | 'unavailable' | 'verification_required' | 'unbound' | 'rebind_required' | 'bound';
  masked_phone?: string;
  links?: Partial<Record<CommunityLinkAction, string>>;
}

export interface CommunityBindResult {
  status: 'bound' | 'registration_required' | 'pending' | 'expired' | 'restricted' | 'revoked';
  expires_at?: string;
  masked_phone?: string;
}

interface BindingState {
  restoring?: boolean;
  operationId?: string;
  result?: CommunityBindResult;
  busy?: 'bind' | 'cancel';
  error?: string;
  notice?: string;
}

interface BindingIdentity { origin: string; base: string; token: string; userId: string }
type BindingStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

// The workspace creates a new in-memory session whenever the API, login or user changes.
let nextSessionKey = 0;
export function createCommunitySession() {
  let state: BindingState = { restoring: true };
  let started = false;
  let forgotten = false;
  let storage: BindingStorage | undefined;
  let storageKey: string | undefined;
  const listeners = new Set<() => void>();
  function publish(next: BindingState) {
    state = next;
    for (const listener of listeners) listener();
  }
  function save(operationId?: string) {
    if (!storage || !storageKey) return;
    try {
      if (operationId) storage.setItem(storageKey, operationId);
      else storage.removeItem(storageKey);
    } catch {
      // The current session can still recover a pending operation in memory.
    }
  }
  return {
    key: nextSessionKey++,
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async restore({ origin, base, token, userId }: BindingIdentity, sessionStorage?: BindingStorage) {
      if (started) return;
      started = true;
      let operationId: string | undefined;
      try {
        const bytes = new TextEncoder().encode(JSON.stringify([origin, base, token, userId]));
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
        storage = sessionStorage ?? localStorage;
        storageKey = 'likeai.community-bind.' + fingerprint;
        if (forgotten) { save(); return; }
        const value = storage.getItem(storageKey);
        if (value && /^[A-Za-z0-9_-]{8,128}$/.test(value)) operationId = value;
      } catch {
        // Restoring the saved click does not determine community availability.
      }
      publish({ operationId });
    },
    update(next: BindingState) {
      if (forgotten) return;
      save(next.operationId);
      publish(next);
    },
    forget() {
      forgotten = true;
      save();
      publish({});
    },
  };
}

export type CommunitySession = ReturnType<typeof createCommunitySession>;
