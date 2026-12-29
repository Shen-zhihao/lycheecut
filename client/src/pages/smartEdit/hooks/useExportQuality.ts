// 用导出时的成片时钟定位工程画面，文件与工程仍匹配时才允许预览和确认修复。
import { useLayoutEffect, useRef, useState } from 'react';
import { safeMessage } from '@/api';
import type { QualityIssue, QualityReport } from '@/domain/exportQuality';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { createQualityRepair } from '@/pages/smartEdit/lib/qualityRepair';
import type { WholeEditor } from './useWholeEdit';

function projectIssue(report: QualityReport, issue: QualityIssue, end: number, fps: number) {
  if (!report.issues.includes(issue)) return;
  // 覆盖与成片半开区间相交的所有工程输出帧，选区起点沿用工程时基。
  const startFrame = Math.floor((issue.startFrame * fps) / report.fps) + report.offset;
  const endFrame = Math.min(Math.ceil((issue.endFrame * fps) / report.fps) + report.offset, end);
  if (startFrame < endFrame) return { ...issue, startFrame, endFrame };
}

export function useExportQuality(
  app: EditorController,
  playback: EditorPlayback,
  whole: WholeEditor,
  blocked: boolean
) {
  const quality = app.exportQuality;
  const source = quality?.source;
  const [checkingTask, setCheckingTask] = useState<string>();
  const [pending, setPending] = useState<{ taskId: string; key: string; frame: number; action: number }>();
  const candidateTask = useRef<string | undefined>(undefined);
  const live = useRef<{ app: EditorController; whole: WholeEditor; blocked: boolean } | undefined>(undefined);
  useLayoutEffect(() => {
    live.current = { app, whole, blocked };
    return () => {
      live.current = undefined;
    };
  });
  useLayoutEffect(() => {
    if (whole.result?.mode === 'quality' && (!source || source.taskId !== candidateTask.current))
      whole.discard();
  }, [whole.result, source?.taskId]);

  const currentPreview =
    app.renderMode === 'preview' && !!app.activeTask && app.previewAttempt === app.previewKey;
  useLayoutEffect(() => {
    if (!pending || app.previewStarting) return;
    if (
      blocked ||
      !currentPreview ||
      source?.taskId !== pending.taskId ||
      app.previewKey !== pending.key ||
      playback.manualAction.current !== pending.action ||
      playback.state.error ||
      playback.captionError
    ) {
      setPending(undefined);
      return;
    }
    if (app.previewLoadedKey !== pending.key || !playback.mediaReady) return;
    setPending(undefined);
    playback.seek(pending.frame);
  });

  if (!quality || !source || blocked) return {};
  if (checkingTask === source.taskId) return { message: '正在核对成片和工程版本…' };
  if (pending) return { message: '正在加载当前工程预览…' };

  // 文件核验期间可以切换工程或生成其他候选，返回后只处理页面上的同一份报告。
  const current = () => {
    const latest = live.current;
    const result = latest?.app.exportQuality;
    if (result?.report === quality.report && result.source?.taskId === source.taskId) return latest;
  };
  const locate = (issue: QualityIssue) => {
    if (!app.previewKey) return;
    const range = projectIssue(quality.report, issue, source.endFrame, app.timeline?.fps ?? 30);
    if (!range) return;
    setPending({
      taskId: source.taskId,
      key: app.previewKey,
      frame: range.startFrame,
      action: playback.manualAction.current,
    });
    if (!currentPreview || playback.state.error || playback.captionError) {
      void app.startPreview().catch((error) => current()?.app.setError(safeMessage(error)));
    }
  };

  const suggest = async (issue: QualityIssue) => {
    const range = projectIssue(quality.report, issue, source.endFrame, app.timeline?.fps ?? 30);
    if (!range) return;
    const changed = '成片或工程已变化，请重新导出后再修复。';
    setCheckingTask(source.taskId);
    app.setError('');
    try {
      const verified = await source.verify();
      const latest = current();
      if (!latest || latest.blocked) return;
      if (!verified) throw Error(changed);
      const candidate = createQualityRepair(latest.app, range);
      if (!candidate) throw Error('当前疑点没有安全的自动修复方案，请手动核对。');
      latest.whole.propose(candidate, async () => {
        const ready = () => {
          const editor = current()?.whole;
          return editor?.result === candidate && editor.ready;
        };
        if (!ready() || !(await source.verify()) || !ready()) throw Error(changed);
      });
      candidateTask.current = source.taskId;
    } catch (error) {
      current()?.app.setError(safeMessage(error));
    } finally {
      setCheckingTask((task) => (task === source.taskId ? undefined : task));
    }
  };
  return { locate, suggest };
}
