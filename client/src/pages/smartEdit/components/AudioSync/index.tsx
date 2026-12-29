// 右键选择参考录音，主动分析后先展示时差，确认时只移动当前独立音频。
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Icon } from '@/components/ui';
import type { TimelineClip } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import { matchWaveforms, type WaveformMatch } from '@/pages/smartEdit/lib/audioWorkbench';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  planSync,
  syncSources,
  type SyncSource,
} from '@/pages/smartEdit/components/AudioSync/lib/syncPlacement';
import './style.css';

type AudioSyncProps = {
  app: EditorController;
  clip: TimelineClip;
  locked: boolean;
  close: () => void;
};

type Analysis =
  | { state: 'idle' }
  | { state: 'reading' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; source: SyncSource; match: WaveformMatch };

export default function AudioSync({ app, clip, locked, close }: AudioSyncProps) {
  const fps = app.timeline?.fps ?? 30;
  const [referenceId, setReferenceId] = useState('');
  const [analysis, setAnalysis] = useState<Analysis>({ state: 'idle' });
  const active = useRef<AbortController | null>(null);
  const source = useMemo(
    () => syncSources(app, clip, locked, referenceId),
    [
      app.timeline,
      fps,
      app.timelineActive,
      app.assets,
      app.editing.automation,
      app.editorRevision,
      app.editorProject.generation,
      app.editorProject.workspaceId,
      app.timelineBook.activeId,
      clip,
      locked,
      referenceId,
    ]
  );
  const scope = typeof source === 'string' ? undefined : source.scope;
  useLayoutEffect(() => {
    setAnalysis({ state: 'idle' });
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [scope, app.timeline, app.assets]);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setAnalysis({ state: 'idle' });
  }

  async function analyze() {
    if (locked || active.current || typeof source === 'string') return;
    const current = syncSources(app, clip, locked, source.reference.id);
    if (typeof current === 'string' || current.scope !== source.scope) {
      setAnalysis({
        state: 'failed',
        message: typeof current === 'string' ? current : '参考片段已变化，请重新选择。',
      });
      return;
    }
    const task = new AbortController();
    active.current = task;
    setAnalysis({ state: 'reading' });
    try {
      const match = await matchWaveforms(app, current.reference.id, clip.id, task.signal);
      if (!task.signal.aborted) setAnalysis({ state: 'ready', source: current, match });
    } catch (reason) {
      if (!task.signal.aborted)
        setAnalysis({
          state: 'failed',
          message: reason instanceof Error ? reason.message : '无法匹配两段录音，请换一个参考片段。',
        });
    } finally {
      if (active.current === task) active.current = null;
    }
  }

  if (typeof source === 'string')
    return (
      <p className="context-note" role="status">
        {source}
      </p>
    );
  const review = analysis.state === 'ready' && analysis.source.scope === source.scope ? analysis : undefined;
  const position = review && source.reference.start + review.match.offsetFrames;
  const reading = analysis.state === 'reading';
  let issue = '';
  if (review) {
    try {
      planSync(app, clip, locked, review.source, review.match);
    } catch (reason) {
      issue = reason instanceof Error ? reason.message : '请重新核对同步位置。';
    }
  }

  function confirm() {
    if (locked || !review || issue) return;
    try {
      const next = planSync(app, clip, locked, review.source, review.match);
      if (next === app.timeline) return;
      app.setTimeline(next);
      close();
    } catch (reason) {
      setAnalysis({
        state: 'failed',
        message: reason instanceof Error ? reason.message : '请重新分析同步位置。',
      });
    }
  }

  return (
    <section className="audio-sync" aria-label="按波形同步">
      <p className="context-note">
        选取含同一段录音的参考片段。确认后只移动「{app.assets[clip.asset].name}」。
      </p>
      <div className="audio-sync-references" role="group" aria-label="参考片段">
        {source.references.map((item) => {
          const name = app.assets[item.asset].name;
          const track = app.timeline?.tracks.find((track) => track.id === item.track);
          const selected = item.id === source.reference.id;
          return (
            <Button
              key={item.id}
              variant="ghost"
              size="sm"
              role="menuitemradio"
              aria-checked={selected}
              title={name}
              onClick={() => {
                if (selected) return;
                cancel();
                setReferenceId(item.id);
              }}
            >
              <span>
                <strong>{name}</strong>
                <small>
                  {track?.name} · {frameTime(item.start, fps)}
                </small>
              </span>
              {selected && <Icon name="check" size={14} />}
            </Button>
          );
        })}
      </div>
      {reading && (
        <p className="context-note" role="status">
          正在本机比较两段录音…
        </p>
      )}
      {analysis.state === 'failed' && (
        <p className="context-note" role="alert">
          {analysis.message}
        </p>
      )}
      {review && (
        <div className="context-note" role="status">
          <div>
            相对参考起点 {review.match.offsetFrames > 0 ? '+' : ''}
            {review.match.offsetFrames} 帧
          </div>
          <div>
            置信度 {(review.match.confidence * 100).toFixed(1)}% · 有效匹配{' '}
            {(review.match.matchedFrames / fps).toFixed(2)} 秒
          </div>
          {!issue &&
            position !== undefined &&
            (position === clip.start ? (
              <div>当前已对齐，无需移动。</div>
            ) : (
              <div>
                起点 {frameTime(clip.start, fps)} → {frameTime(position, fps)}
              </div>
            ))}
        </div>
      )}
      {issue && (
        <p className="context-note" role="alert">
          {issue}
        </p>
      )}
      {clip.detachedFrom && review && !issue && position !== clip.start && (
        <p className="context-note">分离原声将单独移动，画面和字幕保持原位，请复核字幕时间。</p>
      )}
      <div className="audio-sync-actions">
        {reading ? (
          <Button size="sm" onClick={cancel}>
            取消分析
          </Button>
        ) : (
          <>
            <Button size="sm" onClick={close}>
              取消
            </Button>
            {review && !issue && position !== clip.start ? (
              <Button size="sm" variant="primary" onClick={confirm}>
                确认移动
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={analyze}>
                {analysis.state === 'idle' ? '分析波形' : '重新分析'}
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
