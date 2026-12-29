import { beginUpload, updateUpload, finishUpload } from './uploadState';
export interface LocalAsset {
  path: string;
  name: string;
  kind: 'video' | 'image' | 'audio';
  sha256?: string;
  duration?: number;
  has_audio?: boolean;
  asset_id?: string;
  missing?: boolean;
}
export interface TranscriptPart {
  start: number;
  end: number;
  text: string;
}
export interface RenderEvent {
  type: string;
  task_id?: string;
  progress?: number;
  percent?: number;
  speed?: number;
  remainingSeconds?: number;
  message?: string;
  stage?: string;
  backend?: string;
  url?: string;
  output?: string;
  path?: string;
  error?: string;
  code?: number;
  resume_job?: string;
  completed_chunks?: number;
  total_chunks?: number;
  reused_chunks?: number;
  language?: string;
  words?: TranscriptPart[];
  captions?: TranscriptPart[];
  text?: string;
  duration?: number;
  verifiedFrames?: number;
  quality?: unknown;
}
export function segmentProgress(event: RenderEvent) {
  const { completed_chunks: completed, total_chunks: total, reused_chunks: reused } = event;
  if (
    typeof completed !== 'number' ||
    !Number.isSafeInteger(completed) ||
    completed < 0 ||
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total < 1 ||
    completed > total
  )
    return;
  return {
    completed,
    total,
    reused:
      typeof reused === 'number' && Number.isSafeInteger(reused) && reused >= 0 && reused <= total
        ? reused
        : undefined,
  };
}
export interface ComposeTask {
  editing?: import('../../packages/renderer/runtime/editing').Editing;
  schema_version: 1;
  template_id: string;
  template_hash?: string;
  renderer_version: '0.1.0';
  resume_from?: string;
  assets: Record<string, Pick<LocalAsset, 'path' | 'kind' | 'sha256' | 'asset_id'>>;
  params: Record<string, unknown>;
  output: {
    path: string;
    width: number;
    height: number;
    fps: number;
  };
  options: {
    subtitles: boolean;
    watermark: {
      display: false;
      metadata: false;
    };
    profile: 'light' | 'balanced' | 'fast';
  };
}
export function rendererAssets(assets: Record<string, LocalAsset>) {
  return Object.fromEntries(
    Object.entries(assets).map(([slot, asset]) => [
      slot,
      {
        path: asset.path,
        kind: asset.kind,
        ...(asset.asset_id ? { asset_id: asset.asset_id } : {}),
        ...(asset.sha256 ? { sha256: asset.sha256 } : {}),
      },
    ])
  );
}
declare global {
  interface Window {
    __TAURI__?: {
      core: {
        convertFileSrc(path: string, protocol?: string): string;
        invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
        invoke<T>(
          command: string,
          bytes: ArrayBuffer,
          options: { headers: Record<string, string> }
        ): Promise<T>;
      };
      event: {
        listen<T>(name: string, handler: (event: { payload: T }) => void): Promise<() => void>;
      };
      window: {
        getCurrentWindow(): {
          minimize(): Promise<void>;
          toggleMaximize(): Promise<void>;
          close(): Promise<void>;
          startDragging(): Promise<void>;
          onCloseRequested(
            handler: (event: { preventDefault: () => void }) => void | Promise<void>
          ): Promise<() => void>;
        };
      };
    };
  }
}
export const isDesktop = Boolean(window.__TAURI__);
export const isMac = /Mac/i.test(navigator.platform);
export const isWindows = /Win/i.test(navigator.platform);
export function windowAction(action: 'minimize' | 'toggleMaximize' | 'close' | 'startDragging') {
  return window.__TAURI__?.window.getCurrentWindow()[action]() ?? Promise.resolve();
}
export function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!window.__TAURI__)
    return Promise.reject(
      new Error('本地文件和视频导出请在桌面应用中使用。浏览器模式可编辑参数和连接接口服务。')
    );
  if (command === 'upload_analysis' || command === 'upload_finished_output')
    return (async () => {
      const id = beginUpload(
        command === 'upload_analysis' ? '智能剪辑分析素材' : '本地成片',
        String(args?.operationId || crypto.randomUUID())
      );
      let stop: (() => void) | undefined;
      try {
        stop = await window.__TAURI__!.event.listen<{
          operation_id: string;
          stage: string;
          bytes_sent?: number;
          total_bytes?: number;
        }>(command === 'upload_analysis' ? 'analysis-progress' : 'upload-progress', (e) => {
          if (e.payload.operation_id === id)
            updateUpload(id, {
              stage:
                e.payload.stage === 'upload-confirming'
                  ? '上传完成，正在处理'
                  : e.payload.stage.startsWith('uploading')
                    ? '正在上传'
                    : '正在准备分析素材',
              sent: e.payload.bytes_sent,
              total: e.payload.total_bytes,
            });
        });
        const result = await window.__TAURI__!.core.invoke<T>(command, args);
        finishUpload(id);
        return result;
      } catch (e) {
        finishUpload(id, '上传未完成，请检查素材或连接。');
        throw e;
      } finally {
        stop?.();
      }
    })();
  return window.__TAURI__.core.invoke<T>(command, args).catch((error) => {
    if (
      ['choose_media', 'select_local_media', 'choose_work_directory'].includes(command) &&
      /permission|denied|not allowed|capability|dialog/i.test(String(error))
    )
      throw Error(
        '文件选择器权限未启用，请重启应用后重试。若仍无法打开，请在系统设置中允许本应用访问文件与文件夹。'
      );
    throw error;
  });
}
export const listenRender = (handler: (event: RenderEvent) => void) =>
  window.__TAURI__?.event.listen<RenderEvent>('render-event', (event) => handler(event.payload)) ??
  Promise.resolve(() => {});
