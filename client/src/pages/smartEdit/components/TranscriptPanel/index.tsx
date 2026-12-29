// 文稿精剪中的逐句定位、行内校字、停顿试听与批量删句。
import type { OnApplied } from '@/pages/smartEdit/lib/editCursors';
import ScriptLine from '@/pages/smartEdit/components/ScriptLine';
import TranscriptionDownload from '@/components/TranscriptionDownload';
import { useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { safeMessage } from '@/api';
import { Button, Input } from '@/components/ui';
import { pauseCandidates } from '@/domain/timelineSpeech';
import { transcriptSource } from '@/domain/multitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import { isDesktop } from '@/native';
import { createTimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import PauseTrialPanel from '@/pages/smartEdit/components/PauseTrialPanel';
import { useCandidatePreview } from '@/pages/smartEdit/hooks/useCandidatePreview';
import type { TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { planTranscriptCut } from '@/domain/transcriptEditing';
import './style.css';

type CutCandidate = {
  selectionKey: string;
  revision: string;
  summary: ReturnType<typeof planTranscriptCut>['summary'];
  plan: TimelinePlan;
};

function timeLabel(seconds: number) {
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

export default function TranscriptPanel({
  app,
  playback,
  locked,
  onSelect,
  selectedId,
  visible,
  selected,
  setSelected,
  preview,
  previewed,
  previewReady,
  onApplied,
  busy,
}: {
  preview: (plan?: TimelinePlan) => void;
  previewed?: TimelinePlan;
  previewReady: boolean;
  busy: boolean;
  selected: string[];
  setSelected: Dispatch<SetStateAction<string[]>>;
  app: EditorController;
  playback: EditorPlayback;
  locked: boolean;
  onSelect: (id: string) => void;
  selectedId: string;
  visible: boolean;
  onApplied: OnApplied;
}) {
  const { captions } = app.editing;
  const downloading = app.transcribing && app.render?.stage === 'download-model';
  const source = app.timeline && transcriptSource(app.timeline, app.assets);
  const needsReview = Boolean(app.captionProblem);
  const selectionKey = (ids: string[]) => JSON.stringify([selectedId, [...ids].sort(), needsReview]);
  const {
    candidate: cutCandidate,
    showCandidate,
    ownsPreview,
    ready,
    applying,
    apply,
    discard,
    error,
    setError,
  } = useCandidatePreview<CutCandidate>({
    app,
    busy,
    selectionKey: selectionKey(selected),
    preview,
    previewed,
    previewReady,
  });
  // locked 包含本次预览。普通编辑仍然锁定，只允许调整本次删句的勾选和确认。
  const canSelect = !busy && !applying && (ownsPreview || (!locked && !previewed));
  const outside = captions.find(
    (caption) => caption.start >= app.sourceDuration || caption.end > app.sourceDuration + 0.000001
  );
  const checked = captions.filter((caption) => selected.includes(caption.id));
  const at = (time: number) => app.timeMap.toOutput(time);

  const lines = useRef<HTMLDivElement>(null);
  const playingIndex =
    playback.state.playing && !previewed
      ? captions.findIndex(
          (c) =>
            at(c.start) <= playback.state.frame / playback.state.fps &&
            at(c.end) > playback.state.frame / playback.state.fps
        )
      : -1;
  const currentLine = captions.find((c) => c.id === selectedId) ?? captions[0];
  useEffect(() => {
    if (visible && playingIndex >= 0)
      lines.current?.children[playingIndex]?.scrollIntoView({ block: 'nearest' });
  }, [playingIndex, visible]);
  const pauses = useMemo(
    () => pauseCandidates(captions, app.timeMap, app.speech),
    [captions, app.timeMap, app.speech]
  );
  const pauseByIndex = new Map(pauses.map((item) => [item.index, item]));
  function nextPause() {
    const index = captions.findIndex((item) => item.id === selectedId);
    const pause = pauses.find((item) => item.index > index) ?? pauses[0];
    if (!pause) return;
    const caption = captions[pause.index];
    playback.command('pause');
    playback.seek(Math.round(Math.max(0, at(caption.end) - 0.6) * playback.state.fps));
    onSelect(caption.id);
    lines.current?.children[pause.index]?.scrollIntoView({ block: 'nearest' });
  }

  function prepareRemove(ids: string[]) {
    if (!app.timeline || !ids.length || !canSelect || needsReview) return;
    setError('');
    try {
      const edited = planTranscriptCut({
        timeline: app.timeline,
        editing: app.editing,
        selectedIds: ids,
        expectedRevision: cutCandidate?.revision ?? app.editorRevision,
        actualRevision: app.editorRevision,
      });
      const previewDuration = edited.summary.afterSeconds;
      const previewPlan: TimelinePlan = {
        timeline: { ...edited.timeline, transcriptSource: transcriptSource(edited.timeline, app.assets) },
        editing: edited.editing,
        subtitles: app.subtitles,
        sourceDuration: previewDuration,
        timeMap: createTimeMap(edited.editing.automation, previewDuration),
      };
      playback.command('pause');
      showCandidate({
        summary: edited.summary,
        plan: previewPlan,
        selectionKey: selectionKey(ids),
        revision: app.editorRevision,
      });
    } catch (reason) {
      discard();
      setError(safeMessage(reason));
    }
  }

  function clearSelection() {
    if (!canSelect) return;
    setSelected([]);
    discard();
    setError('');
  }

  function applyRemove() {
    if (!cutCandidate) return;
    const { summary } = cutCandidate;
    void apply(
      `剪掉选中的 ${summary.removedCount} 句？预计时长从 ${summary.beforeSeconds.toFixed(2)} 秒变为 ${summary.afterSeconds.toFixed(2)} 秒。所有轨道同步剪切，原始素材保留。`,
      (plan) => {
        playback.seek(Math.round(Math.max(0, at(summary.start) - 0.6) * playback.state.fps));
        app.setTimeline(plan.timeline);
        app.setEditing(plan.editing);
        onApplied(plan);
        setSelected([]);
        onSelect('');
        preview();
        app.setNotice(`已剪掉 ${summary.removedCount} 句，当前时长 ${summary.afterSeconds.toFixed(2)} 秒。`);
      }
    );
  }

  return (
    <div className="transcript-panel">
      <div className="transcript-selection-summary" hidden={!checked.length} role="status">
        <strong>{checked.length ? `已选 ${checked.length} 句` : '未选择台词'}</strong>
        <span>
          {checked.length
            ? `${timeLabel(at(Math.min(...checked.map((item) => item.start))))} — ${timeLabel(at(Math.max(...checked.map((item) => item.end))))}`
            : '勾选台词后可生成删句候选'}
        </span>
      </div>
      {cutCandidate && (
        <div className="notice info transcript-candidate" role="status">
          <span>
            删句候选 · {cutCandidate.summary.removedCount} 句 ·{' '}
            {cutCandidate.summary.beforeSeconds.toFixed(2)} 秒 →{' '}
            {cutCandidate.summary.afterSeconds.toFixed(2)} 秒 ·{' '}
            {ready ? '预览已就绪' : previewed && !ownsPreview ? '正在预览其他方案' : '等待预览就绪'}
          </span>
          <div>
            <Button
              size="sm"
              variant="ghost"
              label="放弃候选"
              disabled={applying}
              onClick={() => {
                discard();
                setError('');
              }}
            />
            <Button
              size="sm"
              variant="primary"
              label="应用删句"
              disabled={!ready || applying}
              onClick={applyRemove}
            />
          </div>
        </div>
      )}
      <div className="transcript-heading script-heading">
        <strong>文稿</strong>
        <span>
          {captions.length} 句 · {timeLabel(app.timeMap.duration)}
        </span>
        {app.transcribing ? (
          <Button size="sm" label="取消转写" onClick={app.cancelTranscription} />
        ) : (
          app.canTranscribe && (
            <Button
              label="本地转写"
              size="sm"
              disabled={!isDesktop || locked}
              onClick={() => app.run(app.transcribeMain)}
            />
          )
        )}
      </div>
      {app.transcribing && !downloading && (
        <span role="status" className="helper">
          {app.speechProgress || '准备转写…'}
        </span>
      )}
      {app.speechError && (
        <p className="notice warn" role="alert">
          {app.speechError}
        </p>
      )}
      {app.speech?.unverified.some((span) => span.reason === 'alignment_unchecked') && (
        <p className="notice warn" role="status">
          部分对白无法可靠定位，字幕可能有遗漏。请到「审片」试听核对。
        </p>
      )}
      {downloading && <TranscriptionDownload percent={app.render?.percent} />}
      {!captions.length ? (
        !downloading && (
          <>
            <p className="helper">
              {app.canTranscribe
                ? '按主轨转写，重复素材只处理一次。转写后可定位句间停顿。'
                : '请在可见且未静音的主视频轨加入有声视频。'}
            </p>
          </>
        )
      ) : (
        <>
          {needsReview ? (
            <div className="notice warn" role="status">
              {outside ? (
                <>
                  <span>字幕超出片尾，请先调整时间。</span>
                  <Button
                    size="sm"
                    disabled={locked || Boolean(cutCandidate)}
                    label="定位越界字幕"
                    onClick={() => onSelect(outside.id)}
                  />
                </>
              ) : (
                <>
                  <span>主轨已变化。仍可选句校字，请试听后确认时间。</span>
                  <Button
                    size="sm"
                    disabled={locked || Boolean(cutCandidate)}
                    label="已核对时间"
                    onClick={() => app.setTimeline((old) => old && { ...old, transcriptSource: source })}
                  />
                </>
              )}
            </div>
          ) : (
            <p className="helper">
              {captions[0].id.startsWith('segment_')
                ? '按片段定位，可在右侧校正字幕。'
                : '点击台词定位，勾选后可试剪。'}
            </p>
          )}
          {!needsReview && captions.length > 1 && (
            <div className="transcript-heading">
              <span>{pauses.length ? '停顿候选 ' + pauses.length + ' 处' : '无超过 0.4 秒的句间停顿'}</span>
              {pauses.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  label={pauses.length === 1 ? '定位停顿' : '下一处停顿'}
                  disabled={locked || checked.length > 0}
                  onClick={nextPause}
                />
              )}
            </div>
          )}
          {app.speech && app.speech.skipped > 0 && (
            <p className="helper">有 {app.speech.skipped} 段未转写，请人工核对。</p>
          )}
          <div className="transcript-lines" aria-label="时间线文稿" ref={lines}>
            {captions.map((caption, index) => {
              const pause = !needsReview && pauseByIndex.get(index);
              const active = selectedId === caption.id;
              const marked = selected.includes(caption.id);
              return (
                <div
                  key={caption.id}
                  className="transcript-line"
                  data-marked={marked}
                  data-motion-line={caption.id}
                  data-active={active}
                  data-current={caption.id === currentLine?.id}
                  data-playing={playingIndex === index}
                >
                  <Input
                    type="checkbox"
                    checked={marked}
                    disabled={!canSelect}
                    aria-label={`选择第 ${index + 1} 句`}
                    onChange={() => {
                      const next = marked
                        ? selected.filter((id) => id !== caption.id)
                        : [...selected, caption.id];
                      if (!next.length) {
                        clearSelection();
                        return;
                      }
                      setError('');
                      setSelected(next);
                      if (cutCandidate) prepareRemove(next);
                    }}
                  />
                  <Button
                    variant="bare"
                    disabled={locked}
                    aria-pressed={active}
                    onClick={() => {
                      playback.command('pause');
                      playback.seek(Math.round(at(caption.start) * playback.state.fps));
                      onSelect(caption.id);
                    }}
                  >
                    <small title={timeLabel(at(caption.start)) + ' – ' + timeLabel(at(caption.end))}>
                      {timeLabel(at(caption.start))}
                    </small>
                    <span>{caption.text}</span>
                    {pause && (
                      <small>
                        句后 {pause.duration.toFixed(2)} 秒 ·{' '}
                        {pause.measured ? '原声已检测到静音' : '待试听核对'}
                      </small>
                    )}
                  </Button>
                </div>
              );
            })}
          </div>
          {currentLine && <ScriptLine caption={currentLine} app={app} locked={locked || !!previewed} />}
          <PauseTrialPanel
            onApplied={onApplied}
            app={app}
            playback={playback}
            busy={busy}
            preview={preview}
            previewed={previewed}
            disabled={needsReview || checked.length > 0}
            selectedId={selectedId}
            onSelect={onSelect}
          />
          {error && (
            <p className="notice err" role="alert">
              {error}
            </p>
          )}
          <div className="transcript-actions" hidden={!checked.length || !!cutCandidate}>
            <Button
              variant="ghost"
              size="sm"
              disabled={!canSelect || !checked.length}
              label={checked.length ? `清空 (${checked.length})` : '未选择'}
              onClick={clearSelection}
            />
            <Button
              variant="primary"
              size="sm"
              disabled={!canSelect || Boolean(cutCandidate) || needsReview || !checked.length}
              label="剪掉选中"
              onClick={() => prepareRemove(selected)}
            />
          </div>
        </>
      )}
    </div>
  );
}
