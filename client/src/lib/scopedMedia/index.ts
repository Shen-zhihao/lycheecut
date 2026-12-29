// 转写、审片与试剪各自订阅本次操作的进度和终态。原生端释放媒体进程后才返回结果。
import { invoke, type LocalAsset } from '@/native';
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { Editing } from '../../../../packages/renderer/runtime/editing.js';

type SemanticReviewVersion = { timeline: MultitrackTimeline; editing: Editing };
export type SemanticReviewJob = {
  kind: 'semantic-review';
  reviewKey: string;
  workspaceId: string;
  sourceFrames: number;
  cuts: { start: number; end: number }[];
  source: SemanticReviewVersion;
  candidate: SemanticReviewVersion;
  assets: Record<string, LocalAsset>;
};
export type ReviewRange = { startFrame: number; endFrame: number };
export type TimelineReviewJob = {
  schema_version: 1;
  kind: 'review-timeline';
  reviewKey: string;
  workspaceId: string;
  timeline: Pick<
    MultitrackTimeline,
    'version' | 'fps' | 'width' | 'height' | 'tracks' | 'clips' | 'master' | 'adjustments'
  >;
  framing?: true;
  axis?: 'x' | 'y';
  visible?: number;
  editing: Pick<Editing, 'automation'>;
  assets: Record<string, Omit<LocalAsset, 'name'>>;
  coverage: ReviewRange[];
};
type MediaJob =
  | { kind: 'transcribe'; workspaceId: string; asset: Pick<LocalAsset, 'kind' | 'asset_id' | 'path'> }
  | { kind: 'pause-trial'; trialKey: string; workspaceId: string }
  | SemanticReviewJob
  | TimelineReviewJob;
export type MediaProgress = { stage: string; percent?: number };

export async function runScopedMedia(
  job: MediaJob,
  signal: AbortSignal,
  progress: (value: MediaProgress) => void
): Promise<unknown> {
  const bridge = window.__TAURI__;
  if (!bridge) throw Error('请在桌面端处理本地素材。');
  const id =
    job.kind === 'transcribe'
      ? crypto.randomUUID()
      : job.kind === 'pause-trial'
        ? job.trialKey
        : job.reviewKey;
  const key = job.kind === 'transcribe' ? 'requestId' : job.kind === 'pause-trial' ? 'trialKey' : 'reviewKey';
  const resultType = job.kind === 'transcribe' ? 'transcript' : job.kind;
  let taskId: string | undefined;
  let finish: (result: unknown) => void;
  const receipt = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  const stop = await bridge.event.listen<Record<string, unknown>>(resultType + '-' + id, ({ payload }) => {
    if (!payload || typeof payload !== 'object' || payload[key] !== id) return;
    if (payload.type === 'progress') {
      if (!signal.aborted && taskId && payload.task_id === taskId && typeof payload.stage === 'string') {
        const percent =
          typeof payload.percent === 'number' && Number.isFinite(payload.percent)
            ? payload.percent
            : undefined;
        progress({ stage: payload.stage, percent });
      }
    } else if (payload.type === resultType || payload.type === 'error') finish(payload);
  });
  try {
    if (signal.aborted) return;
    const task =
      job.kind === 'transcribe'
        ? { ...job, requestId: id, schema_version: 1, options: { language: 'auto' } }
        : job.kind === 'review-timeline'
          ? job
          : { ...job, schema_version: 1, reviewed: true };
    taskId = await invoke<string>('start_render', { job: task, preview: false });
    const cancel = () => {
      void invoke('cancel_render', { [key]: id }).then(
        () => finish(null),
        () => finish(Error('未能停止本机媒体任务。'))
      );
    };
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
    try {
      const result = await receipt;
      if (result instanceof Error) throw result;
      if (signal.aborted) return;
      if (
        result &&
        typeof result === 'object' &&
        'task_id' in result &&
        result.task_id === taskId &&
        'type' in result
      ) {
        if (result.type === resultType) return result;
        if (job.kind === 'transcribe' && result.type === 'error' && 'modelError' in result) {
          switch (result.modelError) {
            case 'download':
              throw Error('模型下载中断，请检查网络后在「工作区 → 组件管理」重新下载。');
            case 'integrity':
              throw Error('模型文件校验失败，请在「工作区 → 组件管理」重新下载。');
            case 'storage':
              throw Error('无法存取转写模型，请检查磁盘空间和目录权限后重试。');
          }
        }
      }
      if (job.kind === 'review-timeline') throw Error('本机审片未完成，请检查素材后重试。');
      throw Error(
        job.kind === 'pause-trial'
          ? '试剪未完成，请核对字幕与原声。'
          : job.kind === 'semantic-review'
            ? '本机媒体核验未完成，请保留原工程并重试。'
            : '本地转写未完成，请检查音轨、语音模型和可用空间。'
      );
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  } finally {
    stop();
  }
}
