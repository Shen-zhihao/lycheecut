// 在文稿中试剪指定句后的停顿，试听使用工作台现有的副本预览。
import type { OnApplied } from '@/pages/smartEdit/lib/editCursors';
import { useLayoutEffect, useRef, useState } from 'react';
import { safeMessage } from '@/api';
import { useConfirm } from '@/components/Confirm';
import { Button } from '@/components/ui';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import { invoke, isDesktop } from '@/native';
import { runScopedMedia } from '@/lib/scopedMedia';
import type { TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { pauseJob, readPauseTrial, type PauseTrial } from '@/pages/smartEdit/lib/pauseTrial';

export default function PauseTrialPanel({
  app,
  playback,
  selectedId,
  disabled,
  busy,
  preview,
  previewed,
  onSelect,
  onApplied,
}: {
  onApplied: OnApplied;
  app: EditorController;
  playback: EditorPlayback;
  selectedId: string;
  disabled: boolean;
  busy: boolean;
  preview: (plan?: TimelinePlan) => void;
  previewed?: TimelinePlan;
  onSelect: (id: string) => void;
}) {
  const confirm = useConfirm();
  const [trial, setTrial] = useState<PauseTrial>();
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | undefined>(undefined);
  const generation = useRef(0);
  const captions = app.editing.captions;
  const index = captions.findIndex((caption) => caption.id === selectedId);
  const next = captions[index + 1];
  const gap =
    index >= 0 && next ? app.timeMap.toOutput(next.start) - app.timeMap.toOutput(captions[index].end) : 0;
  const candidate = trial?.plan;
  const previewing = !!candidate && candidate === previewed;
  const previousCandidate = useRef<TimelinePlan | undefined>(undefined);

  const ready = Boolean(
    candidate && previewing && playback.mediaReady && app.renderMode === 'preview' && app.activeTask && !busy
  );
  const currentPreview = useRef<{ plan: TimelinePlan } | undefined>(undefined);
  useLayoutEffect(() => {
    // 预览中断后即使同一候选恢复可播，也需要重新确认。
    currentPreview.current = ready && candidate ? { plan: candidate } : undefined;
  }, [candidate, ready, playback.url, app.activeTask]);

  useLayoutEffect(() => {
    setTrial(undefined);
    setError('');
    setProgress('');
    return () => {
      generation.current++;
      active.current?.abort();
      active.current = undefined;
    };
  }, [
    app.editorRevision,
    app.editorProject.revision,
    app.editorProject.workspaceId,
    app.token,
    app.apiBase,
    selectedId,
    disabled,
    app.page,
  ]);

  useLayoutEffect(() => {
    if (!candidate && previewed && previewed === previousCandidate.current) preview();
    previousCandidate.current = candidate;
  }, [previewed, candidate, preview]);

  useLayoutEffect(() => {
    if (previewing && trial?.plan && playback.url && playback.state.ready)
      playback.seek(Math.max(0, trial.start - 18));
  }, [trial, previewing, playback.url, playback.state.ready]);

  async function start() {
    if (active.current || disabled || busy || previewed || index < 0 || !next) return;
    setError('');
    const turn = generation.current;
    const request = pauseJob(app, index);
    playback.command('pause');
    const approved = await confirm(
      `请先试听第 ${index + 1}、${index + 2} 句，确认字幕时间已对齐，且中间没有需要保留的留白。仅在本机副本试剪，目标保留 0.4 秒。确认已核对并试剪？`
    );
    if (!approved || turn !== generation.current || active.current) return;
    setTrial(undefined);
    setProgress('正在准备试剪…');
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    try {
      await app.withLocalFiles(async () => {
        await app.closePreview(true);
        if (signal.aborted) return;
        const result = await runScopedMedia(request.job, signal, ({ stage }) =>
          setProgress(stage === 'pause-repair' ? '调整切点，再次核对原声…' : '正在试剪并核对原声…')
        );
        if (turn !== generation.current || signal.aborted) return;
        const checked = readPauseTrial(app, request, result);
        setTrial(checked);
        if (checked.plan) preview(checked.plan);
      });
    } catch (reason) {
      if (turn === generation.current) setError(safeMessage(reason));
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setProgress('');
      }
    }
  }

  async function apply() {
    const reviewed = currentPreview.current;
    if (!reviewed || reviewed.plan !== candidate || !ready) return;
    const turn = generation.current;
    playback.command('pause');
    if (!(await confirm('应用试听中的停顿修改？后续画面和字幕将同步前移，原素材不变，修改可一步撤销。')))
      return;
    if (turn !== generation.current || currentPreview.current !== reviewed) return;
    const { workspaceId, id, revision } = app.editorProject;
    await invoke('check_editor_revision', { workspaceId, id, revision });
    if (turn !== generation.current || currentPreview.current !== reviewed) return;
    preview();
    app.setTimeline(candidate.timeline);
    app.setEditing(candidate.editing);
    if (trial) {
      const start = trial.start;
      const end = start + Math.round((app.sourceDuration - candidate.sourceDuration) * 30);
      onApplied(candidate, { cuts: [{ start, end, outputFrame: start }] });
    }
    onSelect('');
    setTrial(undefined);
    app.setNotice('已压缩一处停顿，可撤销。');
  }

  if (!isDesktop || disabled || captions.length < 2) return null;
  return (
    <section aria-label="句间停顿">
      {progress ? (
        <div className="transcript-heading">
          <span role="status">{progress}</span>
          <Button size="sm" label="取消试剪" onClick={() => active.current?.abort()} />
        </div>
      ) : candidate && trial ? (
        <>
          <p className="helper" role="status">
            {trial.message}
          </p>
          <div className="transcript-heading">
            <Button
              size="sm"
              disabled={busy || (!!previewed && !previewing)}
              label={previewing ? '对照原片' : '试听候选'}
              onClick={() => preview(previewing ? undefined : candidate)}
            />
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              label="放弃"
              onClick={() => {
                if (previewing) preview();
                setTrial(undefined);
              }}
            />
            <Button
              size="sm"
              variant="primary"
              label="应用试剪"
              disabled={!ready}
              onClick={() => void apply().catch((reason) => setError(safeMessage(reason)))}
            />
          </div>
        </>
      ) : (
        <>
          <div className="transcript-heading">
            <span>
              {index < 0
                ? '点选停顿前的一句'
                : !next
                  ? '最后一句没有后续台词'
                  : '句间停顿 ' + Math.max(0, gap).toFixed(2) + ' 秒'}
            </span>
            <Button
              size="sm"
              label="试剪停顿"
              disabled={gap <= 0.4 + 1e-8 || busy || !!previewed}
              onClick={() => void start().catch((reason) => setError(safeMessage(reason)))}
            />
          </div>
          {trial && (
            <p className="helper" role="status">
              {trial.message}
            </p>
          )}
          {index >= 0 && next && gap <= 0.4 + 1e-8 && <p className="helper">只试剪超过 0.4 秒的停顿。</p>}
        </>
      )}
      {error && (
        <p className="notice err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
