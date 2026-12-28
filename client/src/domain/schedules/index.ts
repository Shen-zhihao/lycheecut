// 核心定时计划的契约类型、响应解析与展示文案；HTTP 请求在 api/schedules。
export type ScheduleStatus = 'draft' | 'active' | 'paused' | 'ended';
export type ScheduleExecutionStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'skipped'
  | 'needs_reconciliation'
  | 'cancelled';
export type ScheduleTrigger =
  | { kind: 'once'; at: string }
  | { kind: 'daily'; time: string; timeZone: string }
  | { kind: 'weekly'; time: string; timeZone: string; weekdays: number[] };
export type ScheduleDraft = {
  name?: string;
  workflow: string;
  workflowVersion: number;
  trigger: ScheduleTrigger;
  source?: Record<string, unknown>;
  role?: Record<string, unknown>;
  output?: Record<string, unknown>;
  params?: Record<string, unknown>;
  billingMode?: 'confirm_each_execution' | 'auto_within_budget';
};
export type ScheduleExecutionCounts = { succeeded: number; failed: number; skipped: number; needsReconciliation: number };
export type ScheduleExecutionSummary = {
  id: string;
  planId: string;
  status: ScheduleExecutionStatus;
  scheduledFor: string;
  startedAt: string | null;
  finishedAt: string | null;
  reasonCode: string | null;
  counts: ScheduleExecutionCounts;
};
export type ScheduleView = {
  revisionMissing?: boolean;
  id: string;
  name: string;
  status: ScheduleStatus;
  workflow: string;
  workflowVersion: number;
  draft: ScheduleDraft;
  trigger: ScheduleTrigger;
  timeZone: string;
  revision: number;
  confirmedRevision: number | null;
  nextFireAt: string | null;
  lastExecution: ScheduleExecutionSummary | null;
  createdAt: string;
  updatedAt: string;
};
export type ScheduleStep = {
  stepKey: string;
  itemKey: string;
  status: string;
  operationId: string | null;
  externalJobId: string | null;
  resultRef: unknown;
  errorCode: string | null;
};
export type ScheduleExecutionView = ScheduleExecutionSummary & {
  planRevision: number;
  triggerTimeZone: string;
  steps: ScheduleStep[];
};
export type SchedulePreview = {
  summary: string;
  firstFireAt: string | null;
  nextFireAt: string | null;
  issues: { code: string; message: string }[];
};
export type SchedulePage<T> = { items: T[]; nextCursor: string | null };

const scheduleStatuses: ScheduleStatus[] = ['draft', 'active', 'paused', 'ended'];
const executionStatuses: ScheduleExecutionStatus[] = [
  'queued', 'running', 'succeeded', 'partial', 'failed', 'skipped', 'needs_reconciliation', 'cancelled',
];

function invalid(): never {
  throw new Error('定时计划响应格式无效，请刷新后重试。');
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== 'string') invalid();
  return value;
}

function optionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return text(value);
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid();
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) invalid();
  return value as T;
}

function optionalObject(value: unknown): Record<string, unknown> | undefined {
  return value === undefined ? undefined : record(value);
}

export function parseScheduleTrigger(value: unknown): ScheduleTrigger {
  const row = record(value);
  if (row.kind === 'once') return { kind: 'once', at: text(row.at) };
  if (row.kind === 'daily') return { kind: 'daily', time: text(row.time), timeZone: text(row.timeZone) };
  if (row.kind === 'weekly') {
    if (!Array.isArray(row.weekdays)) invalid();
    const weekdays = row.weekdays.map(day => {
      if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 7) invalid();
      return day;
    });
    return { kind: 'weekly', time: text(row.time), timeZone: text(row.timeZone), weekdays };
  }
  return invalid();
}

export function parseScheduleDraft(value: unknown): ScheduleDraft {
  const row = record(value);
  const billingMode = row.billingMode === undefined ? undefined : oneOf(row.billingMode, ['confirm_each_execution', 'auto_within_budget']);
  return {
    name: row.name === undefined ? undefined : text(row.name),
    workflow: text(row.workflow),
    workflowVersion: revision(row.workflowVersion),
    trigger: parseScheduleTrigger(row.trigger),
    source: optionalObject(row.source),
    role: optionalObject(row.role),
    output: optionalObject(row.output),
    params: optionalObject(row.params),
    billingMode,
  };
}

export function parseExecutionSummary(value: unknown): ScheduleExecutionSummary {
  const row = record(value);
  const counts = record(row.counts);
  return {
    id: text(row.id),
    planId: text(row.planId),
    status: oneOf(row.status, executionStatuses),
    scheduledFor: text(row.scheduledFor),
    startedAt: optionalText(row.startedAt),
    finishedAt: optionalText(row.finishedAt),
    reasonCode: optionalText(row.reasonCode),
    counts: {
      succeeded: count(counts.succeeded),
      failed: count(counts.failed),
      skipped: count(counts.skipped),
      needsReconciliation: count(counts.needsReconciliation),
    },
  };
}

export function parseScheduleView(value: unknown): ScheduleView {
  const row = record(value);
  return {
    id: text(row.id),
    name: text(row.name),
    status: oneOf(row.status, scheduleStatuses),
    workflow: text(row.workflow),
    workflowVersion: revision(row.workflowVersion),
    draft: parseScheduleDraft(row.draft),
    trigger: parseScheduleTrigger(row.trigger),
    timeZone: text(row.timeZone),
    revision: revision(row.revision),
    revisionMissing: row.revisionMissing === true,
    confirmedRevision: row.confirmedRevision === null ? null : revision(row.confirmedRevision),
    nextFireAt: optionalText(row.nextFireAt),
    lastExecution: row.lastExecution === null ? null : parseExecutionSummary(row.lastExecution),
    createdAt: text(row.createdAt),
    updatedAt: text(row.updatedAt),
  };
}

export function parseExecutionView(value: unknown): ScheduleExecutionView {
  const row = record(value);
  if (!Array.isArray(row.steps)) invalid();
  return {
    ...parseExecutionSummary(row),
    planRevision: revision(row.planRevision),
    triggerTimeZone: text(row.triggerTimeZone),
    steps: row.steps.map(item => {
      const step = record(item);
      return {
        stepKey: text(step.stepKey),
        itemKey: text(step.itemKey),
        status: text(step.status),
        operationId: optionalText(step.operationId),
        externalJobId: optionalText(step.externalJobId),
        resultRef: step.resultRef,
        errorCode: optionalText(step.errorCode),
      };
    }),
  };
}

export function parseSchedulePreview(value: unknown): SchedulePreview {
  const row = record(value);
  if (!Array.isArray(row.issues)) invalid();
  return {
    summary: text(row.summary),
    firstFireAt: optionalText(row.firstFireAt),
    nextFireAt: optionalText(row.nextFireAt),
    issues: row.issues.map(item => {
      const issue = record(item);
      return { code: text(issue.code), message: text(issue.message) };
    }),
  };
}

export function parseSchedulePage<T>(value: unknown, parseItem: (item: unknown) => T): SchedulePage<T> {
  const row = record(value);
  if (!Array.isArray(row.items)) invalid();
  return { items: row.items.map(parseItem), nextCursor: optionalText(row.nextCursor) };
}

export const scheduleStatusText: Record<ScheduleStatus, { label: string; variant: 'neutral' | 'info' | 'success' | 'warning' | 'error' }> = {
  draft: { label: '草稿', variant: 'neutral' },
  active: { label: '已启用', variant: 'success' },
  paused: { label: '已暂停', variant: 'warning' },
  ended: { label: '已结束', variant: 'neutral' },
};

export const executionStatusText: Record<ScheduleExecutionStatus, { label: string; variant: 'neutral' | 'info' | 'success' | 'warning' | 'error' }> = {
  queued: { label: '排队中', variant: 'info' },
  running: { label: '执行中', variant: 'info' },
  succeeded: { label: '成功', variant: 'success' },
  partial: { label: '部分成功', variant: 'warning' },
  failed: { label: '失败', variant: 'error' },
  skipped: { label: '跳过', variant: 'neutral' },
  needs_reconciliation: { label: '待核对', variant: 'warning' },
  cancelled: { label: '已取消', variant: 'neutral' },
};

const failureText: Record<string, string> = {
  runner_lost: '原设备执行中断，未开始的制作已跳过',
  insufficient_balance: '账户余额或额度不足',
  billing_unavailable: '计费通道或凭据不可用',
  model_unavailable: '模型不可用或未配置',
  content_rejected: '内容未通过平台审核',
  provider_failed: '供应商生成失败',
  auth_expired: '登录已过期，请重新登录',
  composition_cancelled: '本机拼接已取消',
  composition_timeout: '本机拼接等待超时',
  draft_unconfirmed: '文案结果待核对',
  draft_timeout: '文案生成等待超时',
  submission_failed: '提交失败',
  step_timeout: '等待结果超时',
  submission_unconfirmed: '提交结果待核对',
  production_unconfirmed: '制作提交待核对',
  composition_failed: '本机拼接失败',
  composition_unconfirmed: '本机成片结果待核对',
  production_failed: '制作未完成',
  tool_conflict: '连接状态或操作冲突',
  draft_failed: '文案生成失败',
};

const reasonText: Record<string, string> = {
  missed_grace: '到点时未能执行，已跳过',
  previous_in_flight: '上一轮仍在执行，本轮跳过',
  in_flight_timeout: '执行超时，待核对',
  lease_expired: '执行中断，等待重新领取',
  runner_offline: '到点时客户端未在线，已跳过',
  plan_missing: '计划已不存在',
  workflow_unavailable: '暂不支持该计划流程',
  integration_unavailable: '工具连接不可用',
  capability_disabled: '所需能力未启用',
  credentials_unavailable: '工具凭据不可用',
  scheduled_read_failed: '读取热榜失败',
  no_topics: '没有可用热点，本轮跳过',
  item_unconfirmed: '条目结果待核对',
  items_failed: '有条目制作失败',
  schedule_paused: '计划已暂停或结束，未开始新的制作',
};

export function scheduleReasonText(code: string | null): string {
  if (!code) return '—';
  return failureText[code] ?? reasonText[code] ?? code;
}

const stepStatusText: Record<string, string> = {
  pending: '等待',
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  skipped: '跳过',
  needs_reconciliation: '待核对',
  cancelled: '已取消',
};

export function scheduleStepStatusText(status: string): string {
  return stepStatusText[status] ?? status;
}

export function scheduleStepErrorText(code: string | null): string {
  if (!code) return '—';
  return failureText[code] ?? code;
}

const weekdayText = ['一', '二', '三', '四', '五', '六', '日'];

export function scheduleTime(value: string | null, timeZone?: string) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false, ...(timeZone ? { timeZone } : {}) });
}

export function scheduleTriggerText(trigger: ScheduleTrigger) {
  if (trigger.kind === 'once') return `单次 ${scheduleTime(trigger.at)}`;
  if (trigger.kind === 'daily') return `每天 ${trigger.time}（${trigger.timeZone}）`;
  const days = [...trigger.weekdays].sort((a, b) => a - b).map(day => weekdayText[day - 1]).join('、');
  return `每周${days} ${trigger.time}（${trigger.timeZone}）`;
}
