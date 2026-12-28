// 约束模板预览、导出与切回多轨时的任务归属。
import { emptyTimeline } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { bundledTemplates, type TemplateSelection } from '@/templates';

export const localTemplates: TemplateSelection[] = bundledTemplates.map((manifest) => ({
  id: manifest.id,
  hash: manifest.package_hash,
  manifest,
}));

export function templateSession(app: EditorController, owner: string) {
  const exporting = app.renderMode === 'export';
  const otherOwner = Boolean(owner && owner !== 'editor');
  const pending =
    app.busy ||
    app.localFilesBusy ||
    app.previewStarting ||
    app.transcribing ||
    app.analysisActivity.active ||
    app.storage.changing ||
    Boolean(app.mcpActivity && app.mcpActivity !== 'connected') ||
    (exporting && !app.activeTask);
  const locked = pending || exporting || otherOwner;
  const ready = app.templateChosen && Boolean(app.previewKey) && !app.previewProblem;
  const previewing = !otherOwner && app.renderMode === 'preview' && Boolean(app.activeTask);
  const previewUrl = ready && previewing && app.previewLoadedKey === app.previewKey ? app.previewUrl : '';
  return { pending, locked, ready, previewing, previewUrl, exporting };
}

export async function returnToMultitrack(app: EditorController, owner: string) {
  // 直接取消选模时也要清除上次多轨预览的尝试记录，允许原画面重新加载。
  if (
    (!owner || owner === 'editor') &&
    app.renderMode !== 'export' &&
    (app.renderMode === 'preview' || app.previewAttempt)
  ) {
    await app.closePreview(true);
  }
  // 兼容只有模板的旧工程。已有时间线（含空轨）一律原样保留。
  if (!app.timeline) app.setTimeline(emptyTimeline());
  app.setTimelineActive(true);
  if (app.renderMode === 'export') {
    app.setNotice('模板视频仍在导出，可在导出设置中查看进度。');
  }
}
