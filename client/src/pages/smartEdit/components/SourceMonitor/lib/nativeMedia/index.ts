// 只向原生读取接口传递工作区和托管素材标识。
import { invoke, type LocalAsset } from '@/native';

const workspacePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const assetPattern = /^[0-9a-f]{64}\.([a-z0-9]+)$/u;
const streamExtensions = {
  video: ['mp4', 'mov', 'mkv', 'webm', 'm4v'],
  audio: ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'],
};
const stillTypes = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
]);
const maxStillBytes = 16 * 1024 * 1024;

export type MonitorSource =
  | { kind: 'video' | 'audio'; url: string }
  | { kind: 'image'; mime: string; workspaceId: string; assetId: string };

export function sourceMonitorMedia(
  workspaceId: string,
  assetId: string,
  kind: LocalAsset['kind']
): MonitorSource | undefined {
  const bridge = window.__TAURI__?.core;
  const extension = assetPattern.exec(assetId)?.[1];
  if (!bridge || !workspacePattern.test(workspaceId) || !extension) return;
  if (kind === 'image') {
    const mime = stillTypes.get(extension);
    if (mime) return { kind, mime, workspaceId, assetId };
  } else if ((kind === 'video' || kind === 'audio') && streamExtensions[kind].includes(extension)) {
    return { kind, url: bridge.convertFileSrc('source', 'talkpreview') + '/' + workspaceId + '/' + assetId };
  }
}

export async function readSourceStill(
  source: Extract<MonitorSource, { kind: 'image' }>,
  signal: AbortSignal
) {
  const { workspaceId, assetId, mime } = source;
  const result = await invoke<unknown>('read_source_monitor_image', { workspaceId, assetId });
  if (signal.aborted) return;
  // Tauri 的 postMessage 回退通过 JSON 返回数字数组。
  const bytes =
    result instanceof ArrayBuffer
      ? result
      : Array.isArray(result) &&
          result.length <= maxStillBytes &&
          result.every(
            (byte) => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte < 256
          )
        ? Uint8Array.from(result).buffer
        : undefined;
  if (!bytes?.byteLength || bytes.byteLength > maxStillBytes) throw Error('静图无法读取。');
  return new Blob([bytes], { type: mime });
}
