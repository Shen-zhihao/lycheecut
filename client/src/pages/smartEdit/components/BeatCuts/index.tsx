// 音乐卡点只分析主动选择的配乐，确认后通过编辑器历史写入时间线。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Icon, Popover, ProgressBar, Selector } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import { isDesktop } from '@/native';
import { load } from '@/pages/smartEdit/components/MediaVisuals';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import BeatReview from '@/pages/smartEdit/components/BeatCuts/components/BeatReview';
import { analyzeBeats, musicSource, type Beat } from '@/pages/smartEdit/components/BeatCuts/lib/beatAnalysis';
import './style.css';

type Analysis =
  | { state: 'idle' }
  | { state: 'running'; progress: number }
  | { state: 'ready'; beats: Beat[] }
  | { state: 'failed'; message: string };

const idle: Analysis = { state: 'idle' };

export default function BeatCuts({
  app,
  editing,
  request,
  locked,
}: {
  app: EditorController;
  editing: MultitrackEditing;
  request?: { clipId: string };
  locked: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [sourceId, setSourceId] = useState('');
  const [analysis, setAnalysis] = useState<Analysis>(idle);
  const timeline = editing.t;
  const blocked =
    locked || !app.timelineActive || app.timeline !== timeline || Boolean(editing.draft || editing.ripple);

  function reset() {
    active.current?.abort();
    active.current = null;
    setAnalysis(idle);
  }
  function close() {
    reset();
    setOpen(false);
  }

  useLayoutEffect(() => {
    setOpen(false);
    setAnalysis(idle);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [
    blocked,
    app.editorProject.workspaceId,
    app.editorProject.generation,
    app.editorProject.revision,
    app.editorRevision,
    app.timelineBook.activeId,
    timeline,
    app.assets,
    editing.selected,
  ]);

  useLayoutEffect(() => {
    if (request && !blocked) {
      reset();
      setSourceId(request.clipId);
      setOpen(true);
    }
  }, [request]);

  if (!app.timelineActive) return null;
  const sources = open
    ? timeline.tracks
        .filter((track) => track.kind === 'audio')
        .flatMap((track) =>
          timeline.clips
            .filter((clip) => clip.track === track.id)
            .map((clip) => ({
              value: clip.id,
              label:
                track.name +
                ' · ' +
                frameTime(
                  Math.round(app.timeMap.toOutput(clip.start / timeline.fps) * timeline.fps),
                  timeline.fps
                ) +
                ' · ' +
                (app.assets[clip.asset]?.name || '缺失素材'),
            }))
        )
    : [];
  const source = open && sourceId ? musicSource(timeline, app.assets, sourceId) : undefined;
  const running = analysis.state === 'running';

  async function analyze() {
    if (blocked || !isDesktop || !open || !source || typeof source === 'string' || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setAnalysis({ state: 'running', progress: 0 });
    try {
      const beats = await analyzeBeats(timeline, app.assets, sourceId, load, controller.signal, (progress) =>
        setAnalysis({ state: 'running', progress })
      );
      if (!controller.signal.aborted) setAnalysis({ state: 'ready', beats });
    } catch (error) {
      if (!controller.signal.aborted)
        setAnalysis({
          state: 'failed',
          message: String(error).includes('预览正在处理中')
            ? '素材预览正忙，请稍后重试。'
            : '无法读取本地波形，请检查配乐是否可用后重试。',
        });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        variant="ghost"
        icon={<Icon name="volume" size={15} />}
        label="音乐卡点"
        className="timeline-beats"
        title="音乐卡点"
        aria-label="音乐卡点"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={blocked}
        onClick={() => {
          if (open) return close();
          const clip = editing.clip;
          setSourceId(
            clip && timeline.tracks.some((track) => track.kind === 'audio' && track.id === clip.track)
              ? clip.id
              : ''
          );
          setOpen(true);
        }}
      />
      <Popover
        open={open && !blocked}
        anchor={anchor}
        onClose={close}
        label="音乐卡点"
        width={392}
        maxHeight={530}
        initialFocus='[role="combobox"]'
      >
        <section className="beat-cuts" data-editor-shortcuts="off">
          <header>
            <strong>音乐卡点</strong>
            <span>仅分析本地原始波形</span>
          </header>
          {!isDesktop ? (
            <p>请在桌面版中分析配乐。</p>
          ) : !sources.length ? (
            <p>请先把配乐加入音频轨。</p>
          ) : (
            <>
              <div className="beat-source">
                <Selector
                  label="音频片段"
                  hideLabel
                  size="sm"
                  placeholder="选择音频轨上的配乐"
                  options={sources}
                  value={sourceId}
                  onChange={(id) => {
                    reset();
                    setSourceId(id);
                  }}
                />
                {running ? (
                  <Button size="sm" onClick={reset}>
                    取消分析
                  </Button>
                ) : (
                  <Button size="sm" disabled={!source || typeof source === 'string'} onClick={analyze}>
                    {analysis.state === 'failed' ? '重试' : '分析鼓点'}
                  </Button>
                )}
              </div>
              {typeof source === 'string' && <p role="status">{source}</p>}
              {analysis.state === 'running' && (
                <ProgressBar label="正在读取波形" value={analysis.progress * 100} hasValueLabel />
              )}
              {analysis.state === 'failed' && <p role="alert">{analysis.message}</p>}
              {analysis.state === 'ready' &&
                (analysis.beats.length === 0 ? (
                  <p role="status">没有检测到明显鼓点，请换一段节奏更清晰的配乐。</p>
                ) : (
                  <BeatReview
                    app={app}
                    timeline={timeline}
                    sourceId={sourceId}
                    beats={analysis.beats}
                    onApply={(next, notice) => {
                      if (blocked || !open) return;
                      app.setTimeline((current) => (current === timeline ? next : current));
                      app.setNotice(notice);
                      close();
                      anchor.current?.focus({ preventScroll: true });
                    }}
                  />
                ))}
            </>
          )}
        </section>
      </Popover>
    </>
  );
}
