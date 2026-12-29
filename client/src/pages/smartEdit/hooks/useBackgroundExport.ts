// 提交时冻结工程和输出选项。切换工程后由原生队列继续执行，不占用前台媒体任务。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { safeMessage } from '@/api';
import type { QueueInput } from '@/domain/exportQueue';
import { composeBatch, planBatch } from '@/pages/smartEdit/components/BatchExport/lib/batchPlan';
import type { useDelivery } from '@/pages/smartEdit/components/DeliveryControls/hooks/useDelivery';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { useExportQueue } from './useExportQueue';

type Sheet = 'queue' | 'history' | 'batch';
export function useBackgroundExport(app: EditorController, delivery: ReturnType<typeof useDelivery>) {
  const [sheet, setSheet] = useState<Sheet>();
  const [preparing, setPreparing] = useState(false);
  const [issue, setIssue] = useState('');
  const submitting = useRef(false);
  const { workspaceId, generation, draftFingerprint, name } = app.editorProject;
  const current = useRef({ generation, workspaceId, draftFingerprint });
  useLayoutEffect(() => {
    current.current = { generation, workspaceId, draftFingerprint };
    return () => {
      current.current = { generation, workspaceId: '', draftFingerprint: '' };
    };
  }, [generation, workspaceId, draftFingerprint]);
  const queue = useExportQueue(workspaceId, sheet === 'history' || sheet === 'queue');
  const active = queue.snapshot.items.filter((item) =>
    ['queued', 'running', 'paused', 'pausing', 'cancelling'].includes(item.status)
  );
  const failed = queue.snapshot.items.filter(
    (item) => item.status === 'failed' || item.status === 'interrupted'
  ).length;
  const previous = useRef<{ workspace: string; ids: Set<string> } | undefined>(undefined);
  const { setNotice } = app;
  useEffect(() => {
    const last = previous.current;
    const entries = queue.snapshot.items;
    previous.current = {
      workspace: workspaceId,
      ids: new Set(
        entries
          .filter((item) => ['queued', 'running', 'pausing', 'paused', 'cancelling'].includes(item.status))
          .map((item) => item.id)
      ),
    };
    if (!last || last.workspace !== workspaceId || sheet) return;
    const finished = entries.filter((item) => last.ids.has(item.id));
    if (finished.some((item) => item.status === 'failed'))
      setNotice('有后台导出未完成，请在导出历史中查看。');
    else if (finished.some((item) => item.status === 'completed') && !previous.current.ids.size)
      setNotice('后台导出已完成，可在导出历史中定位文件。');
  }, [queue.snapshot, workspaceId, sheet, setNotice]);
  const busy = preparing || queue.busy;
  const open = (next: Sheet) => {
    setIssue('');
    setSheet(next);
    if (next !== 'batch') queue.refresh();
  };
  const close = () => {
    if (sheet !== 'batch' || !busy) setSheet(undefined);
  };
  async function submit(items: QueueInput[]) {
    if (submitting.current || busy) return;
    submitting.current = true;
    setPreparing(true);
    setIssue('');
    try {
      const snapshot = structuredClone(items);
      const project = app.editorProject;
      const saved =
        project.dirty || !project.id || !project.revision
          ? await project.save()
          : { id: project.id, revision: project.revision };
      if (
        current.current.generation !== generation ||
        current.current.workspaceId !== workspaceId ||
        current.current.draftFingerprint !== draftFingerprint
      )
        throw Error('工程已改变，请核对后再加入队列。');
      const added = await queue.enqueue({
        requestId: crypto.randomUUID(),
        projectId: saved.id,
        revision: saved.revision,
        projectName: name.trim() || '未命名工程',
        items: snapshot,
      });
      if (added && current.current.workspaceId === workspaceId) setSheet('queue');
    } catch (error) {
      if (current.current.workspaceId === workspaceId) setIssue(safeMessage(error));
    } finally {
      submitting.current = false;
      setPreparing(false);
    }
  }
  function single() {
    if (busy || submitting.current) return;
    const plan = planBatch(app, delivery, [app.timelineBook.activeId], ['current']);
    if (plan.problem) {
      setIssue(plan.problem);
      return;
    }
    try {
      void submit(composeBatch(app, plan.tasks));
    } catch (error) {
      setIssue(safeMessage(error));
    }
  }
  return {
    sheet,
    open,
    close,
    queue,
    single,
    submit,
    busy,
    issue: issue || queue.error,
    count: active.length,
    failed,
  };
}
