// 普通多轨预览单独更新字幕层。候选、工程修订和导出仍使用完整编辑数据。
import type { Editing } from '../../../../packages/renderer/runtime/editing';

export function previewProcessKey(job: {
  kind?: string;
  timeline?: unknown;
  editing?: Editing;
  subtitles?: boolean;
  assets: object;
  template_id?: string;
  template_hash?: string;
  output?: object;
}, generation: number, candidateId?: string): string {
  if (job.kind !== 'timeline') {
    return JSON.stringify({ generation, template: job.template_id, hash: job.template_hash, assets: job.assets, canvas: job.output });
  }
  const media = { generation, timeline: job.timeline, assets: job.assets };
  if (candidateId) return JSON.stringify({ ...media, candidateId, editing: job.editing, subtitles: job.subtitles });
  return JSON.stringify({ ...media, automation: job.editing?.automation });
}
export function shouldAutoPreview(key: string, attempted: string, enabled: boolean, blocked: boolean): boolean {
  return enabled && !blocked && Boolean(key) && key !== attempted;
}
