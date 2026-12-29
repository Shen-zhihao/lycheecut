// 本机审片只占用当前版本的媒体任务，换工程、换选区或换候选时丢弃旧结果。
import { useLayoutEffect, useRef, useState } from 'react';
import { safeMessage } from '@/api';
import { useConfirm } from '@/components/Confirm';
import { isDesktop } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditScope, TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import {
  prepareReview,
  reviewTimeline,
  requestReviewPriority,
  type ReviewReport,
} from '@/pages/smartEdit/lib/skillReview';

type ReviewState =
  | { phase: 'running'; message: string }
  | { phase: 'complete'; report: ReviewReport; scope: EditScope }
  | { phase: 'failed'; message: string };

type PriorityState =
  | { phase: 'confirming' | 'sending' | 'unavailable' | 'failed' }
  | Extract<Awaited<ReturnType<typeof requestReviewPriority>>, { phase: 'done' }>;

export function useTimelineReview(
  app: EditorController,
  plan: TimelinePlan | undefined,
  candidateId: string | undefined,
  selection: EditScope,
  blocked: boolean
) {
  const confirm = useConfirm();
  const [state, setState] = useState<ReviewState>();
  const [priority, setPriority] = useState<PriorityState>();
  const current = useRef<AbortController | undefined>(undefined);
  const reviewable = useRef<ReviewReport | undefined>(undefined);
  const scopeKey = JSON.stringify(selection);
  useLayoutEffect(() => {
    setState(undefined);
    setPriority(undefined);
    return () => {
      current.current?.abort();
      current.current = undefined;
      reviewable.current = undefined;
    };
  }, [
    app.page,
    app.apiBase,
    app.token,
    app.editorProject.workspaceId,
    app.editorProject.generation,
    app.editorProject.id,
    app.editorProject.revision,
    app.timelineBook.activeId,
    app.editorRevision,
    app.captionProblem,
    app.editorProject.speechSources,
    app.speech,
    plan,
    candidateId,
    scopeKey,
  ]);

  const disabled =
    !isDesktop ||
    blocked ||
    (!app.timeline?.clips.length && !app.timeline?.graphics?.length && !app.timeline?.nested?.length) ||
    (app.mcpActivity !== undefined && app.mcpActivity !== 'connected');
  const prioritizing = priority?.phase === 'confirming' || priority?.phase === 'sending';
  useLayoutEffect(() => {
    if (disabled && priority?.phase === 'confirming') {
      current.current?.abort();
      setPriority(undefined);
    }
  }, [disabled, priority?.phase]);

  async function start(scope: EditScope = selection) {
    if (disabled || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    reviewable.current = undefined;
    setPriority(undefined);
    const { signal } = controller;
    setState({ phase: 'running', message: '正在准备审片副本…' });
    try {
      const input = prepareReview(app, plan, scope);
      const report = await app.withLocalFiles(async () => {
        await app.closePreview(true);
        signal.throwIfAborted();
        return reviewTimeline(input, signal, (message) => {
          if (!signal.aborted) setState({ phase: 'running', message });
        });
      });
      if (!signal.aborted) {
        reviewable.current = report;
        setState({ phase: 'complete', report, scope });
      }
    } catch (reason) {
      if (!signal.aborted) setState({ phase: 'failed', message: safeMessage(reason) });
    } finally {
      if (current.current === controller) current.current = undefined;
    }
  }
  async function prioritize() {
    if (disabled || current.current || state?.phase !== 'complete' || reviewable.current !== state.report)
      return;
    const task = new AbortController();
    current.current = task;
    setPriority({ phase: 'confirming' });
    try {
      const result = await requestReviewPriority(state.report, confirm, task.signal, () => {
        // 一旦交给原生层，失败或未知结果也可能已计费。本次报告不能再次提交。
        reviewable.current = undefined;
        setPriority({ phase: 'sending' });
      });
      if (!task.signal.aborted) setPriority(result.phase === 'cancelled' ? undefined : result);
    } catch {
      if (!task.signal.aborted) setPriority({ phase: reviewable.current ? 'unavailable' : 'failed' });
    } finally {
      if (current.current === task) current.current = undefined;
    }
  }
  function dismiss() {
    current.current?.abort();
    // 原生模型请求可能仍在结算。丢弃回执后即可独立开始新的本机检查。
    if (state?.phase === 'complete') current.current = undefined;
    reviewable.current = undefined;
    setPriority(undefined);
    setState(undefined);
  }
  return { state, disabled: disabled || prioritizing, start, dismiss, priority, prioritize };
}

export type TimelineReviewController = ReturnType<typeof useTimelineReview>;
