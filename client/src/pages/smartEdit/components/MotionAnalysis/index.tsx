// 在片段检查器中框选源画面并复查轨迹，仅在用户确认后交给父级绑定。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, ProgressBar } from '@/components/ui';
import type { TimelineClip } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import Selection from '@/pages/smartEdit/components/MotionAnalysis/components/Selection';
import { useMotionVideo } from '@/pages/smartEdit/components/MotionAnalysis/hooks/useMotionVideo';
import {
  analyzeMotion,
  MotionError,
  type MotionResult,
  type Region,
} from '@/pages/smartEdit/components/MotionAnalysis/lib/motion';
import {
  motionSource,
  type MotionSource,
} from '@/pages/smartEdit/components/MotionAnalysis/lib/sourceFrames';
import { InspectorSection } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import './style.css';

export type { MotionResult };
interface MotionAnalysisProps {
  app: EditorController;
  clip: TimelineClip;
  locked: boolean;
  frame: number;
  onResult: (result: MotionResult) => void;
}

export default function MotionAnalysis(props: MotionAnalysisProps) {
  return (
    <InspectorSection title="运动跟踪与防抖">
      <SourcePanel {...props} />
    </InspectorSection>
  );
}

function SourcePanel(props: MotionAnalysisProps) {
  // 自动刷新节目预览时暂时锁定编辑，仍保留已读入的源素材、框选和分析结果。
  const source = motionSource(props.app, props.clip, props.locked && !props.app.previewStarting);
  if (typeof source === 'string')
    return (
      <p className="clip-note" role="status">
        {source}
      </p>
    );
  return <AnalysisPanel key={source.scope} {...props} source={source} />;
}

function AnalysisPanel({
  app,
  clip,
  locked,
  frame,
  onResult,
  source: initialSource,
}: MotionAnalysisProps & { source: MotionSource }) {
  const [source] = useState(initialSource);
  const playhead = frame - clip.start;
  const inside = Number.isSafeInteger(playhead) && playhead >= 0 && playhead < source.duration;
  const [anchor, setAnchor] = useState(inside ? playhead : 0);
  const [region, setRegion] = useState<Region>();
  const [kind, setKind] = useState<MotionResult['kind']>('track');
  const [progress, setProgress] = useState<number>();
  const [review, setReview] = useState<MotionResult>();
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const current = review?.samples[index];
  const shown = current?.frame ?? anchor;
  const { canvas, reader, preview, reload } = useMotionVideo(source, shown);
  const running = progress !== undefined;
  const ready = preview.state === 'ready' && !locked;
  const stabilize = kind === 'stabilize';

  useLayoutEffect(() => () => active.current?.abort(), []);

  function valid() {
    const latest = motionSource(app, clip, locked && !app.previewStarting);
    if (typeof latest !== 'string' && latest.scope === source.scope) return true;
    setReview(undefined);
    setError('片段或素材已变化，请重新选择后分析。');
    return false;
  }

  function select(next?: Region) {
    setRegion(next);
    setError('');
  }

  function cancel() {
    active.current?.abort();
    reader.current?.close();
    active.current = null;
    setProgress(undefined);
  }

  async function start() {
    const video = reader.current;
    if (!region || !video || !ready || active.current || !valid()) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setError('');
    setProgress(0);
    try {
      const result = await analyzeMotion(
        {
          clipId: clip.id,
          kind,
          region,
          anchor,
          width: preview.width,
          height: preview.height,
          fps: source.fps,
          duration: source.duration,
        },
        (frame) => video.read(frame, signal),
        signal,
        setProgress
      );
      if (signal.aborted || !valid()) return;
      setIndex(result.samples.findIndex((point) => point.frame === anchor));
      setReview(result);
    } catch (error: unknown) {
      if (!signal.aborted)
        setError(error instanceof MotionError ? error.message : '无法完整读取视频，请检查片段后重试。');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setProgress(undefined);
      }
    }
  }

  const origin = review?.samples.find((point) => point.frame === anchor);
  const path = review?.samples.map(({ x, y }) =>
    stabilize && region && origin ? { x: region.x + x - origin.x, y: region.y + y - origin.y } : { x, y }
  );
  const box = region && path ? { ...region, ...path[index] } : region;
  return (
    <div
      className="motion-analysis"
      data-editor-shortcuts="off"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || (!running && !review)) return;
        event.preventDefault();
        event.stopPropagation();
        if (running) cancel();
        else setReview(undefined);
      }}
    >
      <div className="motion-actions">
        <Button
          size="sm"
          aria-pressed={!stabilize}
          disabled={running || !!review}
          onClick={() => {
            setKind('track');
            setError('');
          }}
        >
          目标跟踪
        </Button>
        <Button
          size="sm"
          aria-pressed={stabilize}
          disabled={running || !!review}
          onClick={() => {
            setKind('stabilize');
            setError('');
          }}
        >
          视频防抖
        </Button>
      </div>
      {source.warning && (
        <p className="clip-warning" role="status">
          {source.warning}
        </p>
      )}
      <div className="motion-readout">
        <span>
          {review ? '复查' : '框选'} · 第 {shown} 帧
        </span>
        <time>{frameTime(shown, source.fps)}</time>
      </div>
      <Selection
        canvas={canvas}
        ready={ready}
        loading={preview.state === 'loading'}
        disabled={!ready || running || !!review}
        region={box}
        change={select}
        path={path}
        current={current}
      />
      {preview.state === 'failed' && (
        <>
          <p className="clip-warning" role="alert">
            {preview.message}
          </p>
          <Button size="sm" onClick={reload}>
            重新读取
          </Button>
        </>
      )}
      {review && current ? (
        <>
          <div className="motion-readout">
            <strong>{review.samples.length} 个关键帧</strong>
            <span>置信度 {Math.round(current.confidence * 100)}%</span>
          </div>
          <p className="clip-note">
            {stabilize ? '原始位移以首帧 (50%, 50%) 为基准。' : '目标中心相对原图左上角。'}
            点击下方帧号核对位置。
          </p>
          <div className="motion-points" role="group" aria-label="复查关键帧">
            {review.samples.map(({ frame, x, y, confidence }, i) => (
              <Button
                key={frame}
                size="sm"
                variant="bare"
                aria-label={`查看第 ${frame} 帧`}
                aria-pressed={i === index}
                autoFocus={i === index}
                onClick={() => setIndex(i)}
              >
                <span>{frame} 帧</span>
                <span>
                  {x.toFixed(1)}% · {y.toFixed(1)}%
                </span>
                <span>{Math.round(confidence * 100)}%</span>
              </Button>
            ))}
          </div>
          {review.samples.some((point) => point.confidence < 0.65) && (
            <p className="clip-warning">存在低置信度位置，请重点核对轨迹或重新框选。</p>
          )}
          {review.samples.length === 32 && (
            <p className="clip-note">已保留 32 个关键帧，快速抖动可能被简化。</p>
          )}
          <div className="motion-actions">
            <Button size="sm" onClick={() => setReview(undefined)}>
              重新框选
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!ready}
              onClick={() => {
                if (!ready || !valid()) return;
                setReview(undefined);
                onResult(review);
              }}
            >
              确认轨迹
            </Button>
          </div>
        </>
      ) : running ? (
        <>
          <ProgressBar label="本地分析" value={progress} max={1} hasValueLabel />
          <Button size="sm" autoFocus onClick={cancel}>
            取消分析
          </Button>
        </>
      ) : (
        <>
          <p className="clip-note">
            {stabilize
              ? '框选固定背景，避开独立运动的物体。只估计平移。'
              : '拖框选中有清晰纹理的目标，将从此帧向前后跟踪。'}
            {!inside && anchor === 0 && ' 播放头在片外，已定位首帧。'}
          </p>
          {ready && (
            <div className="motion-readout">
              <span>
                {preview.width} × {preview.height}
              </span>
              {region ? (
                <span>
                  框 {region.width.toFixed(1)}% × {region.height.toFixed(1)}%
                </span>
              ) : (
                <span>Home 键创建选框</span>
              )}
            </div>
          )}
          <div className="motion-actions">
            <Button
              size="sm"
              disabled={!inside || playhead === anchor || !ready}
              onClick={() => {
                setAnchor(playhead);
                select();
              }}
            >
              取播放头
            </Button>
            {stabilize && (
              <Button
                size="sm"
                disabled={!ready}
                onClick={() => select({ x: 50, y: 50, width: 100, height: 100 })}
              >
                全画面
              </Button>
            )}
            <Button size="sm" variant="primary" disabled={!region || !ready} onClick={start}>
              开始分析
            </Button>
          </div>
        </>
      )}
      {error && (
        <p className="clip-warning" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
