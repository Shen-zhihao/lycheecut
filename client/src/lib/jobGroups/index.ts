// 任务归组：把同一项目的底层任务收成一组，避免一次生成在列表里刷出十几条同名记录。
export interface GroupableJob {
  id: string;
  kind: string;
  status: string;
  stage?: string;
  created_at?: string;
  updated_at?: string;
  payload?: Record<string, unknown>;
}

export interface JobGroupSummary {
  total: number;
  active: number;
  paused: number;
  review: number;
  failed: number;
  done: number;
}

export type JobGroupStatus = 'running' | 'paused' | 'review' | 'failed' | 'done' | 'mixed';

export interface JobGroup {
  key: string;
  projectId?: string;
  jobs: GroupableJob[];
  summary: JobGroupSummary;
  status: JobGroupStatus;
  latest: string;
  first: string;
}

const activeStates = ['queued', 'submitting', 'submitted', 'running', 'cancelling'];
const reviewStates = ['unknown', 'uncertain', 'needs_review'];
const doneStates = ['completed', 'succeeded'];
// 展开后按流水线顺序排列，先规划再分段，拼接在最后。
const kindOrder = ['talking-auto', 'talking-analysis', 'talking-speech', 'voice-asr', 'voice-tts', 'talking-generation', 'talking-image', 'talking-broll', 'talking-concat'];

/** 只有口播流水线和语音子任务按项目归组；超清、灵感等即使带 project_id 也单独成行。 */
function belongsToProject(job: GroupableJob, projectId: string): boolean {
  return Boolean(projectId) && (job.kind.startsWith('talking-') || job.kind.startsWith('voice-'));
}

export function projectIdOf(job: GroupableJob): string {
  const value = job.payload?.project_id;
  return typeof value === 'string' ? value : '';
}

function segmentIndex(job: GroupableJob): number {
  const value = job.payload?.segment_index;
  return typeof value === 'number' ? value : Number.MAX_SAFE_INTEGER;
}

function pipelineOrder(job: GroupableJob): number {
  const index = kindOrder.indexOf(job.kind);
  return index < 0 ? kindOrder.length : index;
}

function timestamp(job: GroupableJob, field: 'created_at' | 'updated_at'): number {
  const value = Date.parse((field === 'created_at' ? job.created_at : job.updated_at) || job.created_at || '');
  return Number.isNaN(value) ? 0 : value;
}

export function summarize(jobs: readonly GroupableJob[]): JobGroupSummary {
  const summary: JobGroupSummary = { total: jobs.length, active: 0, paused: 0, review: 0, failed: 0, done: 0 };
  for (const job of jobs) {
    if (job.stage === 'paused')
      summary.paused++;
    else if (activeStates.includes(job.status))
      summary.active++;
    else if (job.status === 'failed')
      summary.failed++;
    else if (reviewStates.includes(job.status))
      summary.review++;
    else if (doneStates.includes(job.status))
      summary.done++;
  }
  return summary;
}

export function groupStatus(summary: JobGroupSummary): JobGroupStatus {
  if (summary.active)
    return 'running';
  if (summary.paused)
    return 'paused';
  if (summary.review)
    return 'review';
  if (summary.failed)
    return 'failed';
  if (summary.done === summary.total)
    return 'done';
  return 'mixed';
}

/** 按项目归组并按最近活动倒序；组内按段号、再按创建时间正序，便于对照第几段。 */
export function groupJobs(jobs: readonly GroupableJob[]): JobGroup[] {
  const groups = new Map<string, JobGroup>();
  for (const job of jobs) {
    const projectId = projectIdOf(job);
    const key = belongsToProject(job, projectId) ? `project:${projectId}` : `job:${job.id}`;
    const group = groups.get(key);
    if (group) {
      group.jobs.push(job);
      continue;
    }
    groups.set(key, {
      key,
      ...(key.startsWith('project:') ? { projectId } : {}),
      jobs: [job],
      summary: { total: 0, active: 0, paused: 0, review: 0, failed: 0, done: 0 },
      status: 'mixed',
      latest: '',
      first: '',
    });
  }
  const list = [...groups.values()];
  for (const group of list) {
    group.jobs.sort((left, right) => pipelineOrder(left) - pipelineOrder(right) || segmentIndex(left) - segmentIndex(right) || timestamp(left, 'created_at') - timestamp(right, 'created_at') || left.id.localeCompare(right.id));
    group.summary = summarize(group.jobs);
    group.status = groupStatus(group.summary);
    const stamps = group.jobs.map(job => timestamp(job, 'updated_at') || timestamp(job, 'created_at'));
    group.latest = new Date(Math.max(...stamps)).toISOString();
    group.first = new Date(Math.min(...stamps)).toISOString();
  }
  return list.sort((left, right) => Date.parse(right.latest) - Date.parse(left.latest) || left.key.localeCompare(right.key));
}

/** 首页「最近项目」用：取某个项目当前的流水线分组状态。 */
export function groupOfProject(jobs: readonly GroupableJob[], projectId: string): JobGroup | undefined {
  return groupJobs(jobs).find(group => group.projectId === projectId);
}

/** 组内进度：有分段生成时按段统计，否则退回按任务条数。 */
export function groupProgress(group: JobGroup): string {
  const generations = group.jobs.filter(job => job.kind === 'talking-generation');
  const scope = generations.length ? generations : group.jobs;
  const unit = generations.length ? ' 段' : ' 条';
  const done = scope.filter(job => doneStates.includes(job.status)).length;
  const failed = scope.filter(job => job.status === 'failed').length;
  const review = scope.filter(job => reviewStates.includes(job.status)).length;
  const parts = [`${done}/${scope.length}${unit}完成`];
  if (failed)
    parts.push(`${failed}${unit}失败`);
  if (review)
    parts.push(`${review}${unit}待核对`);
  return parts.join(' · ');
}
