// 续渲只对原工作区的同一份工程与失败任务开放，分块内容由渲染器再次校验。
import type { ComposeTask, RenderEvent } from '@/native';
import type { ExportScope } from '@/domain/editReceipts';

export interface TemplateAttempt extends ExportScope {
  taskId: string;
  job: ComposeTask;
}

export function templateResume(attempt: TemplateAttempt | null, failure: RenderEvent | null, current: ExportScope): {
  job?: ComposeTask;
  message: string;
} {
  if (!attempt || !failure || failure.type !== 'error' || !attempt.taskId || failure.task_id !== attempt.taskId) return { message: '' };
  if (attempt.workspaceId !== current.workspaceId || attempt.id !== current.id || attempt.generation !== current.generation) return { message: '' };
  if (!current.revision || attempt.revision !== current.revision || attempt.draft !== current.draft) {
    return { message: '工程或导出设置已变化，请重新导出。' };
  }
  const { resume_job, completed_chunks, total_chunks } = failure;
  if (!attempt.job.template_id || typeof resume_job !== 'string' || !resume_job.trim() || !completed_chunks || !total_chunks ||
    !Number.isSafeInteger(completed_chunks) || !Number.isSafeInteger(total_chunks) ||
    completed_chunks < 1 || completed_chunks > total_chunks) {
    return { message: '本次导出没有可复用的分块，请重新导出。' };
  }
  return {
    message: `上次导出已完成 ${completed_chunks}/${total_chunks} 段。继续时会先核对素材和分块。`,
    job: { ...attempt.job, resume_from: resume_job },
  };
}
