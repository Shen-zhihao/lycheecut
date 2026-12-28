// 同一份候选供桌面试听和外部工具核对，只有本机用户能决定是否应用。
import { useLayoutEffect, useRef, useState } from 'react';
import type { OnApplied } from '@/pages/smartEdit/lib/editCursors';
import type { TimelineSpeech } from '@/domain/timelineSpeech';
import { comparisonRange } from '@/domain/editReview';
import { semanticComparisonRange } from '@/domain/semanticEdit';
import { safeMessage } from '@/api';
import { useConfirm } from '@/components/Confirm';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import { invoke } from '@/native';
import type { TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { wholeJob, reviewWhole, type WholeResult } from '@/pages/smartEdit/lib/wholeEdit';
import { replanSemantic } from '@/pages/smartEdit/lib/wholeEdit/script';
import { alignedSegments, originalSegments } from '../../../../../packages/renderer/runtime/wholeEdit.js';

export function useWholeEdit(
  app: EditorController,
  playback: EditorPlayback,
  plan: TimelinePlan | undefined,
  preview: (plan?: TimelinePlan) => void,
  busy: boolean,
  show: () => void,
  onApplied?: OnApplied
) {
  const confirm = useConfirm();
  const [result, setResult] = useState<WholeResult>();
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [keep, setKeep] = useState(12);
  const [excluded, setExcluded] = useState<number[]>([]);
  const [selectionChanged, setSelectionChanged] = useState(false);
  const [pendingLoop, setPendingLoop] = useState<{
    report: WholeResult;
    candidate: boolean;
    start: number;
    end: number;
    action: number;
  }>();
  const controller = useRef<AbortController | undefined>(undefined);
  const turn = useRef(0);
  const live = useRef<WholeResult | undefined>(undefined);
  const remoteCheck = useRef<(() => Promise<void>) | undefined>(undefined);
  const active = !!result?.plan && result.plan === plan;
  const semanticAccepted = !result?.semanticProposals || (result.semanticCuts?.length ?? 0) > 0;
  const ready =
    active &&
    !pendingLoop &&
    !selectionChanged &&
    semanticAccepted &&
    playback.mediaReady &&
    !!app.activeTask &&
    app.renderMode === 'preview' &&
    !busy;
  const checked = useRef<{ result: WholeResult } | undefined>(undefined);
  useLayoutEffect(() => {
    checked.current = ready && result ? { result } : undefined;
  }, [result, ready, app.activeTask, playback.url]);
  useLayoutEffect(() => {
    if (result && playback.state.looping) playback.command('pause');
    if (active) preview();
    setPendingLoop(undefined);
    setSelectionChanged(false);
    setExcluded([]);
    setResult(undefined);
    setProgress('');
    setError('');
    return () => {
      turn.current++;
      controller.current?.abort();
      controller.current = undefined;
      live.current = undefined;
    };
  }, [app.editorRevision, app.editorProject.revision, app.editorProject.workspaceId, app.token, app.page]);
  useLayoutEffect(() => {
    if (!result) return;
    const timer = setTimeout(
      () => {
        if (live.current !== result) return;
        live.current = undefined;
        stopLoop();
        setResult(undefined);
        if (active) preview();
        setError('候选已过期，请重新试剪。');
      },
      Math.max(0, result.expires - Date.now())
    );
    return () => clearTimeout(timer);
  }, [result, active]);
  useLayoutEffect(() => {
    if (pendingLoop || playback.state.looping) return;
    if (active && playback.state.ready && playback.url && result) {
      const first = result.rows.find((row) => row.status !== 'preserved');
      if (first) playback.seek(Math.max(0, first.outputFrame - 18));
    }
  }, [active, playback.url, playback.state.ready, result]);

  useLayoutEffect(() => {
    if (!pendingLoop) return;
    if (
      pendingLoop.report !== result ||
      result !== live.current ||
      pendingLoop.candidate !== active ||
      pendingLoop.action !== playback.manualAction.current ||
      playback.state.error ||
      playback.captionError ||
      app.render?.type === 'error' ||
      Date.now() >= result.expires
    ) {
      setPendingLoop(undefined);
      return;
    }
    if (!playback.mediaReady || busy || !app.activeTask || app.renderMode !== 'preview') return;
    setPendingLoop(undefined);
    playback.loop(pendingLoop.start, pendingLoop.end);
  }, [
    active,
    pendingLoop,
    playback.mediaReady,
    playback.url,
    playback.state.target,
    playback.state.error,
    playback.captionError,
    busy,
    result,
    app.activeTask,
    app.renderMode,
    app.render?.type,
  ]);

  function stopLoop() {
    setPendingLoop(undefined);
    playback.command('pause');
  }
  function listen(start: number, end: number, candidate: boolean) {
    if (busy || (candidate && (!result?.plan || result.changes || selectionChanged))) return;
    const range = result?.semanticProposals
      ? semanticComparisonRange(
          result.sourceFrames,
          result.frames,
          result.semanticCuts ?? [],
          start - 18,
          end + 18
        )
      : result && !result.changes
        ? comparisonRange(result, start - 18, end + 18)
        : undefined;
    const map = candidate && result?.plan ? result.plan.timeMap : app.timeMap;
    const [from, to] = range
      ? range[candidate ? 'candidate' : 'original']
      : [Math.max(0, start - 18), Math.min(Math.round(app.sourceDuration * 30), end + 18)];
    const first = Math.round(map.toOutput(from / 30) * 30);
    const last = Math.round(map.toOutput(to / 30) * 30);
    if (last <= first) {
      setError('该区间已被剪除，请试听原片。');
      return;
    }
    if (active === candidate) {
      if (!playback.mediaReady) {
        setError('请等待预览加载完成。');
        return;
      }
      playback.loop(first, last);
    } else {
      if (!result) return;
      preview(candidate ? result.plan : undefined);
      setPendingLoop({
        report: result,
        candidate,
        start: first,
        end: last,
        action: playback.manualAction.current,
      });
    }
  }
  function toggleCut(index: number) {
    if (!result || busy) return;
    checked.current = undefined;
    stopLoop();
    if (result.semanticProposals) {
      const next = excluded.includes(index)
        ? excluded.filter((item) => item !== index)
        : [...excluded, index];
      const selected = result.semanticProposals
        .map((cut) => cut.index)
        .filter((item) => !next.includes(item));
      const planned = replanSemantic(app, result, selected);
      const updated = {
        ...result,
        id: crypto.randomUUID(),
        plan: planned.plan,
        frames: planned.frames,
        semanticCuts: planned.cuts,
      };
      setExcluded(next);
      live.current = updated;
      setResult(updated);
      if (active) preview(planned.plan);
      return;
    }
    if (active) preview();
    setSelectionChanged(true);
    setExcluded((old) => (old.includes(index) ? old.filter((item) => item !== index) : [...old, index]));
  }
  function discard() {
    stopLoop();
    if (active) preview();
    live.current = undefined;
    setSelectionChanged(false);
    setExcluded([]);
    setResult(undefined);
    setError('');
  }
  function cancel() {
    if (controller.current) {
      controller.current.abort();
      app.cancelTranscription();
    }
  }
  async function start(
    keepFrames = keep,
    indices?: number[],
    remote?: () => Promise<void>,
    analysis?: TimelineSpeech
  ) {
    if (busy || controller.current || (plan && !active)) throw Error('请先结束当前预览或媒体任务。');
    if (app.captionProblem) throw Error('请先在文稿中核对字幕时间。');
    const task = new AbortController();
    const generation = turn.current;
    controller.current = task;
    show();
    discard();
    setProgress('检查主轨与字幕…');
    try {
      let captions = app.editing.captions;
      const coarse = originalSegments(captions, app.timeline);
      analysis ??= app.speech;
      if (!captions.length || coarse) {
        setProgress('正在本地识别主轨语音…');
        if (!analysis || analysis.unverified.some((span) => span.reason === 'unavailable'))
          analysis = await app.analyzeSpeech();
        task.signal.throwIfAborted();
        if (!analysis || !analysis.captions.length) throw Error('未获得可用实录，请核对音轨。');
        captions = coarse ? alignedSegments(captions, analysis, app.timeline) : analysis.captions;
      }
      const request = wholeJob(app, captions, keepFrames, indices, analysis);
      if (!remote && !indices) {
        const count = request.list.length;
        if (!count) throw Error('没有可压缩的句间停顿。');
        if (
          !(await confirm(
            '发现 ' +
              count +
              ' 处停顿。将渲染副本，检查切点并自动修正一次。原工程保持不变，应用前请对照试听并保留有意留白。'
          ))
        )
          return;
      }
      task.signal.throwIfAborted();

      const report = await reviewWhole(app, request, task.signal, setProgress);
      if (generation !== turn.current || task.signal.aborted) return;
      remoteCheck.current = remote;
      live.current = report;
      setResult(report);
      setKeep(keepFrames);
      if (report.plan) preview(report.plan);
      return report;
    } catch (reason) {
      if (!task.signal.aborted && turn.current === generation) {
        setError(safeMessage(reason));
        if (remote) throw reason;
      }
    } finally {
      if (controller.current === task) {
        controller.current = undefined;
        setProgress('');
      }
    }
  }
  function propose(candidate: WholeResult, check: () => Promise<void>) {
    if (busy || controller.current || (plan && !active) || !candidate.plan)
      throw Error('请先结束当前预览或媒体任务。');
    discard();
    show();
    remoteCheck.current = check;
    live.current = candidate;
    setResult(candidate);
    preview(candidate.plan);
  }
  async function apply(
    id: string,
    authorized = () => true,
    checkSession?: () => Promise<void>,
    signal?: AbortSignal,
    beforeStart?: (plan: TimelinePlan) => void | Promise<void>,
    direct = false,
    agent?: string
  ) {
    const check = checked.current;
    const report = live.current;
    if (
      !report?.plan ||
      !check ||
      check.result !== report ||
      report.id !== id ||
      report.expires <= Date.now()
    )
      throw Error('请等候当前候选预览就绪，再确认应用。');
    if (report.semanticProposals && !report.semanticCuts?.length) throw Error('请先勾选至少一处语义剪辑。');
    const generation = turn.current;
    const valid = () =>
      authorized() &&
      generation === turn.current &&
      checked.current === check &&
      live.current === report &&
      Date.now() < report.expires;
    stopLoop();
    const selectedSemantic = report.semanticCuts ?? [];
    const semanticText = selectedSemantic
      .slice(0, 3)
      .map((cut) => '「' + cut.text + '」')
      .join('、');
    const message =
      report.mode === 'caption_style'
        ? '应用已预览的字幕样式与显隐修改？本次操作可一步撤销。'
        : report.mode === 'transcript'
          ? '用本轮本地实录更新工程字幕？将替换当前字幕并开启显示。' +
            (report.changes?.some((change) => change.kind === 'caption_style')
              ? '本次同时更新字幕样式。'
              : '') +
            '原稿不变。本次操作可一步撤销。'
          : report.semanticProposals
            ? '应用已勾选的 ' +
              selectedSemantic.length +
              ' 处语义剪辑？将删除' +
              semanticText +
              (selectedSemantic.length > 3 ? ' 等' : '') +
              '及对应音画，并联动全部轨道。本次操作可一步撤销。'
            : report.changes
              ? '应用已预览的 ' +
                report.changes.length +
                ' 项修改？请逐项核对台词、音画和时间线，整句删减会删除对应画面和声音。本次操作可一步撤销。'
              : (report.aligned ? '将按本机实录新增或调整字幕时码。' : '') +
                '应用整片候选？将缩短 ' +
                ((report.sourceFrames - report.frames) / 30).toFixed(2) +
                ' 秒，联动更新主轨和字幕。配乐按新片尾裁齐。本次操作可一步撤销。';
    if (!direct && !(await confirm(message, undefined, signal))) return false;
    if (!valid()) throw Error('候选预览已变化，请重新确认。');
    const { workspaceId, id: projectId, revision } = app.editorProject;
    await invoke('check_editor_revision', { workspaceId, id: projectId, revision });
    await (checkSession ?? remoteCheck.current)?.();
    if (!valid()) throw Error('候选已过期或工程已变化。');
    if (beforeStart) {
      await beforeStart(report.plan);
      if (!valid()) throw Error('候选已过期或工程已变化。');
    }
    discard();
    app.editorProject.confirmCandidate(report.id, report.plan);
    app.setTimeline(report.plan.timeline);
    app.setEditing(report.plan.editing);
    app.setSubtitles(report.plan.subtitles);
    onApplied?.(report.plan, {
      agent,
      transcript: report.mode === 'transcript',
      cuts: report.semanticCuts ?? report.rows.filter((row) => row.status !== 'preserved'),
    });
    app.setNotice(
      report.mode === 'caption_style'
        ? '已应用字幕样式修改，可一次撤销。'
        : report.mode === 'transcript'
          ? '已应用本地转写字幕，可一次撤销。'
          : report.semanticProposals
            ? '已应用语义剪辑，可一次撤销。'
            : '已应用整片精剪，可一次撤销。'
    );
    return true;
  }
  return {
    imported(timeline: NonNullable<EditorController['timeline']>, agent: string) {
      onApplied?.({ timeline, editing: app.editing, subtitles: app.subtitles }, { agent, imported: true });
    },
    excluded,
    toggleCut,
    selectionChanged,
    listen,
    stopLoop,
    looping: Boolean(pendingLoop || playback.state.looping),
    canListen: !pendingLoop && playback.mediaReady,
    propose,
    start,
    cancel,
    apply,
    discard,
    result,
    progress,
    error,
    setError,
    keep,
    setKeep,
    active,
    ready,
    toggle: () => {
      stopLoop();
      if (!selectionChanged) preview(active ? undefined : result?.plan);
    },
    locate: (frame: number) => {
      stopLoop();
      playback.seek(Math.max(0, frame - 18));
    },
  };
}
export type WholeEditor = ReturnType<typeof useWholeEdit>;
