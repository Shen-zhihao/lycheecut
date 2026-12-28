// 本机审片只占用当前版本的媒体任务，换工程、换选区或换候选时丢弃旧结果。
import { useLayoutEffect, useRef, useState } from 'react';
import { safeMessage } from '@/api';
import { isDesktop } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditScope, TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { prepareReview, reviewTimeline, type ReviewReport } from '@/pages/smartEdit/lib/skillReview';

type ReviewState =
  | { phase: 'running'; message: string }
  | { phase: 'complete'; report: ReviewReport; scope: EditScope }
  | { phase: 'failed'; message: string };

export function useTimelineReview(
  app: EditorController,
  plan: TimelinePlan | undefined,
  candidateId: string | undefined,
  selection: EditScope,
  blocked: boolean
) {
  const [state, setState] = useState<ReviewState>();
  const current = useRef<AbortController | undefined>(undefined);
  const scopeKey = JSON.stringify(selection);
  useLayoutEffect(() => {
    setState(undefined);
    return () => {
      current.current?.abort();
      current.current = undefined;
    };
  }, [
    app.page, app.apiBase, app.token, app.editorProject.workspaceId, app.editorProject.generation,
    app.editorRevision, app.editorProject.speechSources, app.speech, plan, candidateId, scopeKey,
  ]);

  const disabled = !isDesktop || blocked || !app.timeline?.clips.length ||
    (app.mcpActivity !== undefined && app.mcpActivity !== 'connected');
  async function start(scope: EditScope = selection) {
    if (disabled || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setState({ phase: 'running', message: '正在准备审片副本…' });
    try {
      const input = prepareReview(app, plan, scope);
      const report = await app.withLocalFiles(async () => {
        await app.closePreview(true);
        signal.throwIfAborted();
        return reviewTimeline(input, signal, message => {
          if (!signal.aborted) setState({ phase: 'running', message });
        });
      });
      if (!signal.aborted) setState({ phase: 'complete', report, scope });
    } catch (reason) {
      if (!signal.aborted) setState({ phase: 'failed', message: safeMessage(reason) });
    } finally {
      if (current.current === controller) current.current = undefined;
    }
  }
  function dismiss() {
    current.current?.abort();
    setState(undefined);
  }
  return { state, disabled, start, dismiss };
}

export type TimelineReviewController = ReturnType<typeof useTimelineReview>;
