// AI 和文稿共用候选确认流程，只能提交当前工程中已就绪的同一份预览。
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { safeMessage } from '@/api';
import { useConfirm } from '@/components/Confirm';
import { invoke } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { TimelinePlan } from '@/pages/smartEdit/lib/editProposal';

type PreviewOptions = {
  app: EditorController;
  busy: boolean;
  selectionKey: string;
  preview: (plan?: TimelinePlan) => void;
  previewed?: TimelinePlan;
  previewReady: boolean;
};

type PreviewCandidate = {
  plan?: TimelinePlan;
  selectionKey: string;
};

export function useCandidatePreview<Candidate extends PreviewCandidate>({
  app,
  busy,
  selectionKey,
  preview,
  previewed,
  previewReady,
}: PreviewOptions) {
  const confirm = useConfirm();
  const [error, setError] = useState('');
  const [applying, setApplying] = useState(false);
  const confirmation = useRef<AbortController | undefined>(undefined);
  const { workspaceId, id, revision, generation } = app.editorProject;
  const project = useMemo(
    () => ({
      workspaceId,
      id,
      revision,
      generation,
      editorRevision: app.editorRevision,
      page: app.page,
      token: app.token,
    }),
    [workspaceId, id, revision, generation, app.editorRevision, app.token, app.page]
  );
  const [current, setCurrent] = useState<{ project: typeof project; candidate: Candidate }>();
  const candidate = current?.candidate;
  const ownsPreview = Boolean(candidate?.plan && candidate.plan === previewed);
  const staleProject = current && current.project !== project;
  const staleSelection = candidate && candidate.selectionKey !== selectionKey;
  const ready = ownsPreview && previewReady && !busy && !staleProject && !staleSelection;

  function showCandidate(next: Candidate) {
    // 在调用方仍能报告错误时检查整份候选，避免离线的非主轨素材在渲染期间抛错。
    if (next.plan) app.compose('', next.plan);
    setCurrent({ project, candidate: next });
    if (next.plan || ownsPreview) preview(next.plan);
  }

  function discard() {
    setCurrent(undefined);
    if (ownsPreview) preview();
  }

  useLayoutEffect(() => {
    if (!staleProject && !staleSelection) return;
    discard();
    setError(staleProject ? '工程已变化，请重新生成候选。' : '选区已变化，请重新生成候选。');
  }, [staleProject, staleSelection]);

  // 预览一旦中断，即使随后恢复，也不能沿用先前打开的确认框或版本检查。
  useLayoutEffect(() => {
    setApplying(false);
    return () => {
      confirmation.current?.abort();
      confirmation.current = undefined;
    };
  }, [project, candidate, ready, app.activeTask, app.previewLoadedKey, app.previewUrl]);

  async function apply(message: string, commit: (plan: TimelinePlan) => void) {
    if (!ready || !candidate?.plan || confirmation.current) return;
    const controller = new AbortController();
    confirmation.current = controller;
    setApplying(true);
    setError('');
    const { signal } = controller;
    try {
      if (!(await confirm(message, undefined, signal)) || signal.aborted) return;
      await invoke('check_editor_revision', { workspaceId, id, revision });
      if (signal.aborted) return;
      setCurrent(undefined);
      commit(candidate.plan);
    } catch (reason) {
      if (!signal.aborted) setError(safeMessage(reason));
    } finally {
      if (confirmation.current === controller) {
        confirmation.current = undefined;
        setApplying(false);
      }
    }
  }

  return { project, candidate, showCandidate, ownsPreview, ready, applying, apply, discard, error, setError };
}
