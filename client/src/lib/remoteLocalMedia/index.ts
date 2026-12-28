import type {
  Kind,
  ImportSummary,
} from "@/pages/smartEdit/lib/localMediaImport";

export type RemoteLocalMediaCatalog = {
  requestId: string;
  items: {
    candidateId: string;
    name: string;
    relativePath: string;
    kind: Kind;
    sizeBytes: number;
    duration: number | null;
    hasAudio: boolean | null;
  }[];
};
export type PreparedRemoteLocalMedia = {
  catalog: RemoteLocalMediaCatalog;
  commit: (candidateIds: string[]) => Promise<ImportSummary | null>;
  cancel: () => Promise<void>;
};

export type RemoteLocalMediaRequest = {
  text: string;
  deviceId: string;
  sessionId: string;
  snapshotId: string;
  operationId: string;
  kinds: Kind[];
  signal: AbortSignal;
  running: () => void;
  progress: (label: string) => void;
  beforeStart: () => void;
  revoke: () => void;
};

type Handler = (
  request: RemoteLocalMediaRequest,
) => Promise<ImportSummary | null>;
type PrepareHandler = (
  request: RemoteLocalMediaRequest,
) => Promise<PreparedRemoteLocalMedia>;
export type RemoteLocalMediaHandler = {
  available: () => boolean;
  prepare: PrepareHandler;
  matches: (text: string) => boolean;
  run: Handler;
};

let handler: RemoteLocalMediaHandler | undefined;
let currentDeviceId: string | undefined;

export function registerRemoteLocalMediaHandler(next: RemoteLocalMediaHandler) {
  handler = next;
  return () => {
    if (handler === next) handler = undefined;
  };
}

export function setRemoteLocalMediaDeviceId(deviceId: string | undefined) {
  currentDeviceId = deviceId;
}

export function remoteLocalMediaDeviceId() {
  return currentDeviceId;
}

export function canHandleRemoteLocalMedia(text: string) {
  return handler?.matches(text) === true;
}

export function canPrepareRemoteLocalMedia() {
  return handler?.available() === true;
}

export function prepareRemoteLocalMedia(request: RemoteLocalMediaRequest) {
  if (!handler || !handler.available())
    return Promise.reject(Error("本机远程素材目录不可用。"));
  return handler.prepare(request);
}

export function requestRemoteLocalMedia(request: RemoteLocalMediaRequest) {
  if (!handler || !handler.matches(request.text))
    return Promise.reject(Error("手机消息没有引用已授权的远程素材目录。"));
  return handler.run(request);
}
