// 在来源画面上选择主体，逐帧复查透明度。保存蒙版与绑定轨迹分别确认。
import { useLayoutEffect, useRef, useState } from 'react';
import { isMac } from '@/native';
import { Button, Input, ProgressBar } from '@/components/ui';
import { validateSubjectMask, type SubjectMask } from '@/domain/timeline';
import { visualAnalysis } from '@/pages/smartEdit/lib/visualAnalysis';
import VisionProgress from '@/pages/smartEdit/components/VisionProgress';
import { frameTime } from '@/hooks/useEditorPlayback';
import Selection from '@/pages/smartEdit/components/MotionAnalysis/components/Selection';
import { useMotionVideo } from '@/pages/smartEdit/components/MotionAnalysis/hooks/useMotionVideo';
import type { MotionResult, Region } from '@/pages/smartEdit/components/MotionAnalysis/lib/motion';
import {
  motionSource,
  type MotionSource,
} from '@/pages/smartEdit/components/MotionAnalysis/lib/sourceFrames';
import '@/pages/smartEdit/components/MotionAnalysis/style.css';
import {
  InspectorSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import MaskEditor from '@/pages/smartEdit/components/SubjectCutout/components/MaskEditor';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { analyzeSubject, motionFromSubject } from '@/pages/smartEdit/lib/subjectCutout';
import './style.css';

type SubjectCutoutProps = {
  app: EditorController;
  editor: EffectEditor;
  frame: number;
  onResult: (result: MotionResult) => void;
};

type Review = { mask: SubjectMask; motion?: MotionResult; uncertainFrames?: number[] };

export default function SubjectCutout(props: SubjectCutoutProps) {
  return (
    <InspectorSection title="主体抠图" marked={!!props.editor.clip.effects?.subjectMask}>
      <SourcePanel {...props} />
    </InspectorSection>
  );
}

// 无法重新分析时仍可调整已保存的蒙版。两种入口共用相同的编辑权限与工程边界。
function subjectContext(app: EditorController, editor: EffectEditor) {
  const { clip } = editor;
  const { editorProject, timeline } = app;
  const track = timeline?.tracks.find((item) => item.id === clip.track);
  const locked =
    (editor.disabled && !app.previewStarting && !app.localFilesBusy) ||
    !app.timelineActive ||
    !timeline?.clips.includes(clip) ||
    track?.kind !== 'video' ||
    track.locked ||
    clip.disabled ||
    clip.effects?.disabled;
  const source = motionSource(app, clip, !!locked);
  const asset = app.assets[clip.asset];
  const scope = JSON.stringify([
    typeof source === 'string'
      ? [
          source,
          editorProject.workspaceId,
          editorProject.generation,
          editorProject.id,
          editorProject.revision,
          app.timelineBook.activeId,
          app.editorRevision,
          clip.id,
          clip.asset,
          clip.in,
          clip.duration,
          clip.sourceDuration,
          asset?.asset_id,
        ]
      : source.scope,
    asset?.sha256,
    asset?.path,
  ]);
  return { source, scope, locked };
}

function SourcePanel(props: SubjectCutoutProps) {
  const { app, editor } = props;
  const { source, scope, locked } = subjectContext(app, editor);
  const stored = editor.clip.effects?.subjectMask;
  function current() {
    const latest = subjectContext(app, editor);
    return !latest.locked && latest.scope === scope && editor.clip.effects?.subjectMask === stored;
  }
  if (typeof source === 'string')
    return (
      <>
        <p className="clip-note" role="status">
          {source}
        </p>
        {stored && !locked && (
          <MaskEditor key={scope} editor={editor} mask={stored} current={current} fps={app.timeline?.fps} />
        )}
      </>
    );
  return <AnalysisPanel key={scope} {...props} source={source} current={current} />;
}

function AnalysisPanel({
  app,
  editor,
  frame,
  onResult,
  source: initialSource,
  current,
}: SubjectCutoutProps & {
  source: MotionSource;
  current: () => boolean;
}) {
  const { clip } = editor;
  const stored = clip.effects?.subjectMask;
  // 同一来源的播放头变化不会重开解码器，切换工程、素材或编辑锁会卸载整个会话。
  const [source] = useState(initialSource);
  const playhead = frame - clip.start;
  const inside = Number.isSafeInteger(playhead) && playhead >= 0 && playhead < source.duration;
  const [anchor, setAnchor] = useState(inside ? playhead : 0);
  const [reviewFrame, setReviewFrame] = useState(anchor);
  const [mode, setMode] = useState<'person' | 'single' | 'object'>('person');
  const [engine, setEngine] = useState<'system' | 'local'>(isMac ? 'system' : 'local');
  const [downloading, setDownloading] = useState(false);
  const [region, setRegion] = useState<Region>();
  const [review, setReview] = useState<Review | undefined>(stored && { mask: stored });
  const [modified, setModified] = useState(false);
  const [progress, setProgress] = useState<number | null>();
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const shown = review ? reviewFrame : anchor;
  const { canvas, reader, preview, reload } = useMotionVideo(source, shown);
  const ready = preview.state === 'ready';
  const running = progress !== undefined;
  const object = mode === 'object';
  const needsBox = mode !== 'person';
  const samples = review?.motion?.samples;
  const point = samples?.find((sample) => sample.frame === reviewFrame);
  const uncertainFrames = review?.uncertainFrames ?? [];

  useLayoutEffect(() => {
    setReview(stored && { mask: stored });
    setProgress(undefined);
    setError('');
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [stored]);

  function cancel() {
    if (active.current) {
      active.current.abort();
      active.current = null;
      setProgress(undefined);
      reload();
      if (review) {
        setError('');
        return;
      }
    }
    setReview(stored && { mask: stored });
    setReviewFrame(anchor);
    setError('');
  }

  async function start() {
    const video = reader.current;
    if (!video || !ready || active.current || (needsBox && !region) || !current()) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setProgress(null);
    setDownloading(false);
    setError('');
    try {
      async function localSubject() {
        const result = await visualAnalysis(
          app,
          {
            signal,
            allowDownload: true,
            progress: ({ stage, percent }) => {
              if (!signal.aborted) {
                setDownloading(stage === 'download-model');
                setProgress(percent === undefined ? null : percent / 100);
              }
            },
          },
          (analysis) =>
            analysis.subject(clip, object ? 'object' : 'portrait', anchor, needsBox ? region : undefined)
        );
        const motion = motionFromSubject(result.mask, clip, result.width, result.height, anchor, true);
        return { ...result, motion };
      }
      const { mask, motion, uncertainFrames } =
        engine === 'local'
          ? await localSubject()
          : await analyzeSubject(
              {
                clipId: clip.id,
                workspaceId: app.editorProject.workspaceId,
                fps: source.fps,
                anchor,
                duration: source.duration,
                offset: clip.in,
                width: preview.width,
                height: preview.height,
                mode: object ? 'object' : 'person',
                ...(object ? { region } : {}),
              },
              video.readColor,
              signal,
              (value) => {
                if (!signal.aborted) setProgress(value);
              }
            );
      if (signal.aborted) return;
      if (!current()) throw Error('片段或素材已变化，请重新选择。');
      if (
        motion.clipId !== clip.id ||
        motion.samples.length < 2 ||
        motion.samples.some(
          ({ confidence }) => !Number.isFinite(confidence) || confidence < 0 || confidence > 1
        )
      )
        throw Error('主体跟踪置信度不足，请选择更清晰的画面重新分析。');
      setReviewFrame(anchor);
      setReview({ mask: validateSubjectMask(mask, clip, source.fps), motion, uncertainFrames });
    } catch (reason: unknown) {
      if (!signal.aborted) {
        setError(reason instanceof Error ? reason.message : '主体分析未完成，请检查视频后重试。');
        if (!review) setReview(stored && { mask: stored });
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setProgress(undefined);
      }
    }
  }

  return (
    <div
      className="motion-analysis subject-cutout"
      data-editor-shortcuts="off"
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          (!running && !review?.motion && !(stored && !review))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
    >
      {source.warning && (
        <p className="clip-warning" role="status">
          {source.warning}
        </p>
      )}
      <div className="motion-readout">
        <span>
          来源帧 {clip.in + shown} · 片内第 {shown} 帧
        </span>
        <time>{frameTime(clip.in + shown, source.fps)}</time>
      </div>
      <div hidden={!!review && ready}>
        <Selection
          canvas={canvas}
          ready={ready}
          loading={preview.state === 'loading'}
          disabled={!ready || running || !!review || !needsBox}
          region={needsBox && !review ? region : undefined}
          change={(next) => {
            setRegion(next);
            setError('');
          }}
        />
      </div>
      {preview.state === 'failed' && (
        <>
          <p className="clip-warning" role="alert">
            {preview.message}
          </p>
          <Button size="sm" onClick={reload}>
            重新读取素材
          </Button>
        </>
      )}
      {running && engine === 'local' ? (
        <VisionProgress
          title="逐帧生成主体蒙版"
          progress={{
            stage: downloading ? 'download-model' : 'analysis',
            percent: progress === null ? undefined : Math.round(progress * 100),
          }}
          onCancel={cancel}
        />
      ) : running ? (
        <>
          <ProgressBar
            label={downloading ? '下载并校验抠图模型' : '逐帧生成主体蒙版'}
            value={progress ?? undefined}
            isIndeterminate={progress === null}
            max={1}
            hasValueLabel
          />
          <Button size="sm" autoFocus onClick={cancel}>
            取消分析
          </Button>
        </>
      ) : null}
      {review ? (
        <div hidden={running} className="subject-draft">
          <MaskEditor
            key={review.motion ? 'analysis' : 'stored'}
            editor={editor}
            mask={review.mask}
            onModified={setModified}
            current={current}
            fps={source.fps}
            video={{ canvas, ready, reviewFrame }}
            motion={review.motion}
            uncertainFrames={uncertainFrames}
            onReviewFrame={setReviewFrame}
            onResult={onResult}
            onCancel={review.motion ? cancel : undefined}
          >
            <div className="subject-cutout-frame">
              <Button size="sm" disabled={reviewFrame === 0} onClick={() => setReviewFrame(reviewFrame - 1)}>
                上一帧
              </Button>
              <Input
                type="range"
                aria-label="主体蒙版复查帧"
                min={0}
                max={source.duration - 1}
                step={1}
                value={reviewFrame}
                onChange={(event) => setReviewFrame(event.currentTarget.valueAsNumber)}
              />
              <Button
                size="sm"
                disabled={reviewFrame === source.duration - 1}
                onClick={() => setReviewFrame(reviewFrame + 1)}
              >
                下一帧
              </Button>
            </div>
            {samples && (
              <>
                <div className="motion-readout">
                  <strong>{samples.length} 个关键帧</strong>
                  <span>
                    {point ? '当前' : '最低'}置信度{' '}
                    {Math.round(
                      100 * (point?.confidence ?? Math.min(...samples.map((sample) => sample.confidence)))
                    )}
                    %
                  </span>
                </div>
                <div className="motion-points" role="group" aria-label="跟踪关键帧">
                  {samples.map(({ frame, x, y, confidence }) => (
                    <Button
                      key={frame}
                      size="sm"
                      variant="bare"
                      aria-pressed={frame === reviewFrame}
                      aria-label={'复查第 ' + frame + ' 帧'}
                      onClick={() => setReviewFrame(frame)}
                    >
                      <span>{frame} 帧</span>
                      <span>
                        {x.toFixed(1)}% · {y.toFixed(1)}%
                      </span>
                      <span>{Math.round(confidence * 100)}%</span>
                    </Button>
                  ))}
                </div>
              </>
            )}
          </MaskEditor>
          <div className="motion-actions">
            <Button
              size="sm"
              onClick={() => {
                setAnchor(reviewFrame);
                setRegion(undefined);
                setReview(undefined);
                setError('');
              }}
            >
              重新选择
            </Button>
            {!review.motion && ready && (
              <Button
                size="sm"
                disabled={modified}
                onClick={() => {
                  if (modified || !current()) return;
                  try {
                    onResult(motionFromSubject(review.mask, clip, preview.width, preview.height));
                  } catch (reason) {
                    setError(reason instanceof Error ? reason.message : '无法从已保存的蒙版提取轨迹。');
                  }
                }}
              >
                从蒙版绑定轨迹
              </Button>
            )}
            {review.motion && (
              <Button size="sm" disabled={!ready} onClick={start}>
                重新分析
              </Button>
            )}
          </div>
        </div>
      ) : (
        !running && (
          <>
            <label className="motion-readout">
              分割引擎
              <select
                aria-label="分割引擎"
                value={engine}
                onChange={(event) => {
                  const local = event.target.value === 'local';
                  setEngine(local ? 'local' : 'system');
                  if (!local && mode === 'single') {
                    setMode('person');
                    setRegion(undefined);
                  }
                  setError('');
                }}
              >
                <option value="system" disabled={!isMac}>
                  系统分割
                </option>
                <option value="local">本地模型</option>
              </select>
            </label>
            <div className="motion-actions" role="group" aria-label="主体类型">
              <Button
                size="sm"
                aria-pressed={mode === 'person'}
                onClick={() => {
                  setMode('person');
                  setRegion(undefined);
                  setError('');
                }}
              >
                所有人像
              </Button>
              {engine === 'local' && (
                <Button
                  size="sm"
                  aria-pressed={mode === 'single'}
                  onClick={() => {
                    setMode('single');
                    setError('');
                  }}
                >
                  框选人像
                </Button>
              )}
              <Button
                size="sm"
                aria-pressed={object}
                onClick={() => {
                  setMode('object');
                  setError('');
                }}
              >
                框选物体
              </Button>
            </div>
            <p className="clip-note">
              {needsBox
                ? object
                  ? '拖框选择前景，或按 Home 创建选框，方向键微调。'
                  : '拖框选中一位人物，也可按 Home 居中。人物重叠时建议分段复查。'
                : '自动选取画面中的全部人像，无需框选。'}
              {engine === 'local' &&
                (object ? ' 首次分析下载前景模型，约 4.6 MB。' : ' 首次分析下载精细人像模型，约 25.9 MB。')}
              {!inside && anchor === 0 && ' 播放头在片段外，已定位首帧。'}
            </p>
            {ready && (
              <div className="motion-readout">
                <span>
                  {preview.width} × {preview.height} · {source.duration} 帧
                </span>
                {region && (
                  <span>
                    选区 {region.width.toFixed(1)}% × {region.height.toFixed(1)}%
                  </span>
                )}
              </div>
            )}
            <div className="motion-actions">
              <Button
                size="sm"
                disabled={!inside || anchor === playhead || !ready}
                onClick={() => {
                  setAnchor(playhead);
                  setRegion(undefined);
                  setError('');
                }}
              >
                取播放头
              </Button>
              {stored && (
                <Button size="sm" onClick={cancel}>
                  返回已存蒙版
                </Button>
              )}
              <Button size="sm" variant="primary" disabled={!ready || (needsBox && !region)} onClick={start}>
                {stored ? '重新分析主体' : '开始抠图'}
              </Button>
            </div>
          </>
        )
      )}
      {error && (
        <p role="alert" className="clip-warning">
          {error}
        </p>
      )}
    </div>
  );
}
