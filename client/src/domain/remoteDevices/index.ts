export type RemoteDevice = {
  chatSync?: boolean;
  deviceId: string;
  deviceLabel: string;
  online: boolean;
  busy: boolean;
  paidEnabled: boolean;
};

export type RemotePairingCode = { code: string; expiresAt: string; };
export type RemoteDevicePoll = { device: RemoteDevice | null; pendingId: string | null; };
export type RemoteClaim = {
  requestId: string;
  conversationId: string;
  text: string;
  paidEnabled: boolean;
  approvalRevision: number;
};

const pairingLifetimeMs = 300_000;
const pairingClockSkewMs = 1_000;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function validDeviceLabel(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const label = value.trim();
  return label.length >= 1 && label.length <= 40 && !/[/\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label);
}

export function parseRemotePairingCode(value: unknown): RemotePairingCode {
  if (!record(value) || typeof value.code !== 'string' || !/^\d{8}$/.test(value.code) ||
    typeof value.expiresAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value.expiresAt)) {
    throw Error('被控码无效。');
  }
  const now = Date.now();
  const remaining = Date.parse(value.expiresAt) - now;
  if (!(remaining > 0 && remaining <= pairingLifetimeMs + pairingClockSkewMs)) throw Error('被控码无效或已过期。');
  return {
    code: value.code,
    expiresAt: remaining > pairingLifetimeMs ? new Date(now + pairingLifetimeMs).toISOString() : value.expiresAt,
  };
}

export function parseRemoteDevicePoll(value: unknown): RemoteDevicePoll {
  if (!record(value) || !(value.pendingId === null || uuid(value.pendingId))) throw Error('无法核对待接消息。');
  const { device, pendingId } = value;
  if (device === null && pendingId === null) return { device, pendingId };
  if (!record(device) || !uuid(device.deviceId) || !validDeviceLabel(device.deviceLabel) ||
    typeof device.online !== 'boolean' || typeof device.busy !== 'boolean' || typeof device.paidEnabled !== 'boolean') {
    throw Error('无法核对远程控制状态。');
  }
  const { deviceId, deviceLabel, online, busy, paidEnabled } = device;
  return { device: { deviceId, deviceLabel, online, busy, paidEnabled, ...(device.chatSync === true ? { chatSync: true } : {}) }, pendingId };
}

export function parseRemoteClaim(value: unknown, requestId: string): RemoteClaim {
  if (!record(value) || !uuid(value.requestId) || value.requestId !== requestId || !uuid(value.conversationId) ||
    typeof value.text !== 'string' || !value.text.trim() || value.text.includes('\0') || Array.from(value.text.trim()).length > 4000 ||
    typeof value.paidEnabled !== 'boolean' || typeof value.approvalRevision !== 'number' ||
    !Number.isSafeInteger(value.approvalRevision) || value.approvalRevision < (value.paidEnabled ? 1 : 0)) {
    throw Error('远程消息或授权信息无效。');
  }
  return {
    requestId, conversationId: value.conversationId, text: value.text.trim(),
    paidEnabled: value.paidEnabled, approvalRevision: value.approvalRevision,
  };
}
