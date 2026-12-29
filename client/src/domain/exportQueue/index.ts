// 定义主窗口多轨导出队列的请求和原生摘要契约。
import type { Delivery } from '@/domain/delivery';
import { parseQuality, type QualityReport } from '@/domain/exportQuality';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

const statuses = [
  'queued',
  'running',
  'pausing',
  'paused',
  'cancelling',
  'cancelled',
  'failed',
  'completed',
  'interrupted',
] as const;
export type QueueItem = {
  id: string;
  batchId: string;
  projectName: string;
  label: string;
  fileName: string;
  status: (typeof statuses)[number];
  stage?: string;
  percent?: number;
  createdAt: number;
  finishedAt?: number;
  bytes?: number;
  backend?: string;
  message?: string;
  retryable: boolean;
  quality?: QualityReport;
};

export type QueueSnapshot = { items: QueueItem[]; paused: boolean; parallelism: number; warning?: string };
const itemActions = ['pause', 'resume', 'cancel', 'retry', 'first', 'reveal'] as const;
const queueActions = ['pauseAll', 'resumeAll', 'clear', 'serial', 'parallel'] as const;
export type QueueAction = (typeof itemActions)[number] | (typeof queueActions)[number];
export type QueueInput = {
  label: string;
  job: Extract<ReturnType<EditorController['compose']>, { kind: 'timeline' }> & { delivery?: Delivery };
};
export type QueueRequest = {
  requestId: string;
  projectId: string;
  revision: string;
  projectName: string;
  items: QueueInput[];
};

const invalid = '导出队列数据异常，请刷新后重试。';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function timestamp(value: unknown): value is number {
  return nonnegative(value) && Number.isFinite(new Date(value).getTime());
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function queueNotice(value: string) {
  // 原生只提供简短中文业务提示，历史记录中的路径、命令或诊断改用通用提示。
  return /^[\p{Script=Han}\d ，。！？、（）]{1,240}$/u.test(value) ? value : '请刷新队列并检查导出任务。';
}

function parseItem(value: unknown): QueueItem {
  if (!record(value)) throw Error(invalid);
  const { id, batchId, projectName, label, fileName, createdAt, retryable, percent, finishedAt, bytes } =
    value;
  const status = statuses.find((entry) => entry === value.status);
  if (
    !text(id) ||
    !text(batchId) ||
    typeof projectName !== 'string' ||
    typeof label !== 'string' ||
    typeof fileName !== 'string' ||
    /[\\/]/.test(fileName) ||
    !status ||
    !timestamp(createdAt) ||
    typeof retryable !== 'boolean'
  )
    throw Error(invalid);
  // 仅复制摘要。原生 Option 可省略或为 null，不能把任务正文和路径带进界面状态。
  const item: QueueItem = { id, batchId, projectName, label, fileName, status, createdAt, retryable };
  for (const key of ['stage', 'backend', 'message'] as const) {
    const field = value[key];
    if (field == null) continue;
    if (typeof field !== 'string') throw Error(invalid);
    item[key] = key === 'message' ? queueNotice(field) : field;
  }
  if (percent != null) {
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100)
      throw Error(invalid);
    item.percent = percent;
  }
  if (finishedAt != null) {
    if (!timestamp(finishedAt)) throw Error(invalid);
    item.finishedAt = finishedAt;
  }
  if (bytes != null) {
    if (!nonnegative(bytes)) throw Error(invalid);
    item.bytes = bytes;
  }
  // 仅保存完成视频的严格质检白名单，未知和不匹配报告不进入摘要。
  const quality =
    status === 'completed' && /\.(mp4|mov)$/i.test(fileName) ? parseQuality(value.quality) : undefined;
  if (quality) item.quality = quality;
  return item;
}

export function parseQueueSnapshot(value: unknown): QueueSnapshot {
  if (!record(value)) throw Error(invalid);
  const { items, paused, parallelism, warning } = value;
  if (!Array.isArray(items) || typeof paused !== 'boolean' || !nonnegative(parallelism) || parallelism < 1)
    throw Error(invalid);
  const rows = items.map(parseItem);
  if (new Set(rows.map((row) => row.id)).size !== rows.length) throw Error(invalid);
  const snapshot: QueueSnapshot = { items: rows, paused, parallelism };
  if (warning != null) {
    if (typeof warning !== 'string') throw Error(invalid);
    snapshot.warning = queueNotice(warning);
  }
  return snapshot;
}

export function queueControl(action: QueueAction, id?: string) {
  if (itemActions.some((entry) => entry === action) && text(id)) return { action, id };
  if (queueActions.some((entry) => entry === action) && id === undefined) return { action };
  throw Error(invalid);
}

export function queueRequest({
  requestId,
  projectId,
  revision,
  projectName,
  items,
}: QueueRequest): QueueRequest {
  if (![requestId, projectId, revision, projectName].every(text) || !Array.isArray(items) || !items.length)
    throw Error(invalid);
  return {
    requestId,
    projectId,
    revision,
    projectName,
    items: items.map(({ label, job }) => {
      const { schema_version, kind, timeline, editing, subtitles, assets, output, delivery } = job;
      if (
        !text(label) ||
        kind !== 'timeline' ||
        schema_version !== 1 ||
        !record(timeline) ||
        !record(editing) ||
        !record(assets) ||
        typeof subtitles !== 'boolean' ||
        output?.path !== '' ||
        Object.keys(output).length !== 1 ||
        (delivery !== undefined && !record(delivery))
      )
        throw Error(invalid);
      return {
        label,
        job: {
          schema_version,
          kind,
          timeline,
          editing,
          subtitles,
          assets,
          output: { path: '' },
          ...(delivery ? { delivery } : {}),
        },
      };
    }),
  };
}
