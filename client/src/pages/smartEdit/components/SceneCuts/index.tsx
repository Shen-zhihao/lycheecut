// 在片段菜单中分析本地视频，逐个勾选场景时码，确认前不改变时间线。
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Icon } from '@/components/ui';
import type { TimelineClip } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import { isDesktop } from '@/native';
import { load } from '@/pages/smartEdit/components/MediaVisuals';
import {
  analyzeScenes,
  applyScenes,
  sceneSource,
  type SceneReview,
} from '@/pages/smartEdit/components/SceneCuts/lib/sceneAnalysis';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import './style.css';

interface SceneCutsProps {
  app: EditorController;
  clip: TimelineClip;
  close: () => void;
  locked: boolean;
}

type Analysis =
  | { state: 'running'; progress: number }
  | { state: 'failed' }
  | { state: 'ready'; review: SceneReview };

const pageSize = 8;

export default function SceneCuts({ app, clip, close, locked }: SceneCutsProps) {
  const source = useMemo(
    () => sceneSource(app, clip, locked),
    [
      app.timeline,
      app.timelineActive,
      app.assets,
      app.editing.automation,
      app.editorProject.generation,
      app.timelineBook.activeId,
      app.editorRevision,
      clip,
      locked,
    ]
  );
  const active = useRef<AbortController | null>(null);
  const [analysis, setAnalysis] = useState<Analysis>({ state: 'running', progress: 0 });
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState(new Set<number>());
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isDesktop || typeof source === 'string') return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setPage(0);
    setError('');
    setAnalysis({ state: 'running', progress: 0 });
    void analyzeScenes(source, load, signal, (progress) => setAnalysis({ state: 'running', progress }))
      .then((review) => {
        if (signal.aborted) return;
        const fits = review.frames.length + source.timeline.clips.length <= 100;
        setSelected(new Set(fits ? review.frames : []));
        setAnalysis({ state: 'ready', review });
      })
      .catch(() => {
        if (!signal.aborted) setAnalysis({ state: 'failed' });
      });
    return () => {
      controller.abort();
      active.current = null;
    };
  }, [source, attempt]);

  function cancel() {
    active.current?.abort();
    close();
  }

  if (!isDesktop || typeof source === 'string') {
    return (
      <p className="context-note" role="status">
        {typeof source === 'string' ? source : '请在桌面版中分析场景。'}
      </p>
    );
  }
  if (analysis.state === 'failed') {
    return (
      <>
        <p className="context-note" role="alert">
          未能完整读取视频，请检查素材后重试。
        </p>
        <Button
          role="menuitem"
          className="context-command"
          variant="ghost"
          size="sm"
          onClick={() => setAttempt(attempt + 1)}
        >
          重新分析
        </Button>
      </>
    );
  }
  if (analysis.state !== 'ready' || analysis.review.source !== source) {
    return (
      <>
        <p className="context-note" role="status">
          正在本地分析场景… {analysis.state === 'running' ? Math.round(analysis.progress * 100) : 0}%
        </p>
        <Button role="menuitem" className="context-command" variant="ghost" size="sm" onClick={cancel}>
          取消分析
        </Button>
      </>
    );
  }
  const { review } = analysis;
  const { frames, skipped } = review;
  const limit = 100 - source.timeline.clips.length;
  const pages = Math.ceil(frames.length / pageSize);
  function select(values: Set<number>) {
    setError('');
    setSelected(values);
  }
  function confirm() {
    const problem = applyScenes(app, clip, locked, review, selected);
    if (problem) setError(problem);
    else close();
  }
  return (
    <section className="scene-cuts" aria-label="场景剪点">
      <p className="context-note" role="status">
        {frames.length
          ? `${frames.length} 处可选 · 时间线时码`
          : skipped
            ? '没有可安全切分的位置。'
            : '没有检测到明显的场景变化。'}
        {skipped > 0 && ` 已跳过 ${skipped} 处转场、淡变或素材边界。`}
      </p>
      {frames.length > 0 && (
        <>
          {frames.length > limit && <p className="context-note">工程最多 100 段，本次可选 {limit} 处。</p>}
          <div className="scene-cut-tools">
            {frames.length <= limit && (
              <Button
                role="menuitem"
                size="sm"
                variant="ghost"
                disabled={selected.size === frames.length}
                onClick={() => select(new Set(frames))}
              >
                全选
              </Button>
            )}
            <Button
              role="menuitem"
              size="sm"
              variant="ghost"
              disabled={!selected.size}
              onClick={() => select(new Set())}
            >
              清空
            </Button>
            {pages > 1 && (
              <>
                <Button
                  role="menuitem"
                  size="sm"
                  variant="ghost"
                  aria-label="上一页"
                  disabled={!page}
                  onClick={() => setPage(page - 1)}
                >
                  <Icon name="back" />
                </Button>
                <span>
                  {page + 1}/{pages}
                </span>
                <Button
                  role="menuitem"
                  size="sm"
                  variant="ghost"
                  aria-label="下一页"
                  disabled={page + 1 >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  <Icon name="chevR" />
                </Button>
              </>
            )}
          </div>
          {frames.slice(page * pageSize, (page + 1) * pageSize).map((frame) => {
            const checked = selected.has(frame);
            return (
              <Button
                key={frame}
                role="menuitem"
                className="context-command"
                variant="ghost"
                size="sm"
                aria-pressed={checked}
                disabled={!checked && selected.size >= limit}
                onClick={() => {
                  const next = new Set(selected);
                  if (checked) next.delete(frame);
                  else next.add(frame);
                  select(next);
                }}
              >
                <span className="mono">{frameTime(frame, source.timeline.fps)}</span>
                {checked && <Icon name="check" size={14} />}
              </Button>
            );
          })}
          <p className="context-note">只切分当前视频，总时长不变，可一步撤销。</p>
        </>
      )}
      {error && (
        <p className="context-note" role="alert">
          {error}
        </p>
      )}
      <div className="scene-cut-tools">
        <Button role="menuitem" size="sm" variant="ghost" onClick={cancel}>
          {frames.length ? '取消' : '关闭'}
        </Button>
        {frames.length > 0 && (
          <Button
            role="menuitem"
            size="sm"
            variant="primary"
            disabled={!selected.size || selected.size > limit}
            onClick={confirm}
          >
            确认切分 {selected.size} 处
          </Button>
        )}
      </div>
    </section>
  );
}
