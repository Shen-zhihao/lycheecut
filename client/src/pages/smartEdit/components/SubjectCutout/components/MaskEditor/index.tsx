// 处理蒙版预览、参数草稿和提交，低置信度的帧需逐个复查。
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Button, Switch } from '@/components/ui';
import { validateSubjectMask, type SubjectMask } from '@/domain/timeline';
import type { MotionResult } from '@/pages/smartEdit/components/MotionAnalysis/lib/motion';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { Choice, Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import { paintMask } from '@/pages/smartEdit/components/SubjectCutout/lib/mattePreview';
import FrameReview from '@/pages/smartEdit/components/SubjectCutout/components/FrameReview';
type ReviewVideo = {
  canvas: RefObject<HTMLCanvasElement | null>;
  ready: boolean;
  reviewFrame: number;
};

export default function MaskEditor({
  editor,
  mask,
  current,
  fps,
  video,
  motion,
  onResult,
  onCancel,
  uncertainFrames = [],
  onReviewFrame,
  onModified,
  children,
}: {
  editor: EffectEditor;
  mask: SubjectMask;
  current: () => boolean;
  fps?: number;
  video?: ReviewVideo;
  motion?: MotionResult;
  onResult?: (motion: MotionResult) => void;
  onCancel?: () => void;
  uncertainFrames?: readonly number[];
  onReviewFrame?: (frame: number) => void;
  onModified?: (modified: boolean) => void;
  children?: ReactNode;
}) {
  const [settings, setSettings] = useState<Partial<Pick<SubjectMask, 'mode' | 'inverted' | 'feather'>>>({});
  const [removePending, setRemovePending] = useState(false);
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [checkedFrames, setCheckedFrames] = useState<number[]>([]);
  const pending = uncertainFrames.filter((frame) => !checkedFrames.includes(frame));
  const uncertain = uncertainFrames.length > 0;
  const reviewed = pending.length === 0;
  const [enlarged, setEnlarged] = useState(false);
  const [saved, setSaved] = useState(false);
  const output = useRef<HTMLCanvasElement>(null);
  const [strokes, setStrokes] = useState<string[][]>([]);
  const draft = { ...mask, ...settings, frames: strokes.at(-1) ?? mask.frames };
  const stored = editor.clip.effects?.subjectMask;
  const dirty =
    strokes.length > 0 ||
    (!saved && !!motion) ||
    draft.mode !== mask.mode ||
    draft.feather !== mask.feather ||
    draft.inverted !== mask.inverted;
  useLayoutEffect(() => {
    onModified?.(dirty);
    return () => onModified?.(false);
  }, [dirty, onModified]);
  const sourceCanvas = video?.canvas;
  const ready = video?.ready;
  const encoded = video && draft.frames[editor.clip.in + video.reviewFrame - mask.start];
  const canUseAnalysis = !!(ready && encoded && !previewError);

  useLayoutEffect(() => {
    setSettings({});
    setStrokes([]);
    setRemovePending(false);
    setSaved(false);
    setCheckedFrames([]);
    setError('');
  }, [mask]);

  useLayoutEffect(() => {
    const target = output.current;
    const source = sourceCanvas?.current;
    if (!ready || !target || !source) return;
    try {
      if (!encoded) throw Error('当前来源帧超出蒙版范围。');
      paintMask(
        target,
        source,
        { ...mask, mode: draft.mode, inverted: draft.inverted, feather: draft.feather },
        encoded
      );
      setPreviewError('');
    } catch (reason: unknown) {
      target.getContext('2d')?.clearRect(0, 0, target.width, target.height);
      setPreviewError(reason instanceof Error ? reason.message : '无法显示主体蒙版。');
    }
  }, [ready, sourceCanvas, encoded, video?.reviewFrame, mask, draft.mode, draft.inverted, draft.feather]);

  function save() {
    if (!dirty || !current() || (motion && (!canUseAnalysis || (uncertain && !reviewed)))) return;
    try {
      editor.change({ subjectMask: validateSubjectMask(draft, editor.clip, fps) });
      setSaved(true);
      setSettings({});
      setStrokes([]);
      setError('');
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : '无法应用主体蒙版。');
    }
  }

  return (
    <div
      className="subject-cutout-controls"
      data-editor-shortcuts="off"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || (!removePending && !dirty)) return;
        event.preventDefault();
        event.stopPropagation();
        if (removePending) setRemovePending(false);
        else if (onCancel) onCancel();
        else {
          setSettings({});
          setStrokes([]);
          setError('');
        }
      }}
    >
      {video && (
        <>
          {ready && (
            <div className="motion-screen subject-cutout-matte">
              <div className="motion-picture">
                <canvas ref={output} role="img" aria-label="逐帧主体蒙版预览" />
              </div>
            </div>
          )}
          <div className="motion-readout">
            <strong>{editor.clip.duration} 帧蒙版</strong>
            {onReviewFrame && (
              <Button size="sm" disabled={!canUseAnalysis} onClick={() => setEnlarged(true)}>
                放大复查
              </Button>
            )}
            <span>
              {mask.width} × {mask.height} · 起始素材帧 {mask.start}
            </span>
          </div>
          {enlarged && onReviewFrame && (
            <FrameReview
              canvas={video.canvas}
              frame={video.reviewFrame}
              offset={editor.clip.in}
              duration={editor.clip.duration}
              mask={draft}
              onPaint={(frames) => {
                if (!current()) return;
                setStrokes((previous) => [...previous.slice(-23), frames]);
                setCheckedFrames((previous) => previous.filter((frame) => frame !== video.reviewFrame));
              }}
              onUndo={
                strokes.length
                  ? () => {
                      setStrokes((previous) => previous.slice(0, -1));
                      setCheckedFrames([]);
                    }
                  : undefined
              }
              ready={video.ready}
              onFrame={onReviewFrame}
              onClose={() => setEnlarged(false)}
            />
          )}
          {uncertain && onReviewFrame && (
            <div className="subject-review">
              <p className="clip-warning" role="status">
                共 {uncertainFrames.length} 帧主体轮廓变化较大。已核对 {checkedFrames.length} 帧。
              </p>
              <div className="motion-actions">
                {pending.includes(video.reviewFrame) ? (
                  <Button
                    size="sm"
                    disabled={!canUseAnalysis}
                    onClick={() => {
                      if (!canUseAnalysis || !current()) return;
                      const frame = video.reviewFrame;
                      const next = pending.find((item) => item !== frame);
                      setCheckedFrames([...checkedFrames, frame]);
                      if (next !== undefined) onReviewFrame(next);
                    }}
                  >
                    确认此帧
                  </Button>
                ) : (
                  !reviewed && (
                    <Button size="sm" onClick={() => onReviewFrame(pending[0])}>
                      跳到待复核帧
                    </Button>
                  )
                )}
              </div>
              <p className="clip-note">逐帧核对后可保存蒙版。轨迹不稳定，请重新框选后再绑定图文。</p>
            </div>
          )}
          {children}
          {ready && previewError && (
            <p className="clip-warning" role="alert">
              {previewError}
            </p>
          )}
        </>
      )}
      <Choice<SubjectMask['mode']>
        label="蒙版用途"
        value={draft.mode}
        options={[
          ['cutout', '保留主体'],
          ['blur', '局部模糊'],
        ]}
        change={(mode) => setSettings((previous) => ({ ...previous, mode }))}
      />
      <Switch
        label="反选蒙版"
        value={draft.inverted}
        onChange={(inverted) => setSettings((previous) => ({ ...previous, inverted }))}
      />
      <Parameter
        label="蒙版羽化"
        value={draft.feather}
        min={0}
        max={100}
        unit="%"
        change={(feather) => setSettings((previous) => ({ ...previous, feather }))}
      />
      {!!strokes.length && <p className="clip-note">已修补当前蒙版。保存后可从修补结果重新提取轨迹。</p>}
      {removePending ? (
        <>
          <p className="clip-warning" role="status">
            确认移除已存主体蒙版？
          </p>
          <div className="motion-actions">
            <Button size="sm" autoFocus onClick={() => setRemovePending(false)}>
              取消移除
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                if (!stored || !current()) return;
                editor.change({ subjectMask: undefined });
                setRemovePending(false);
              }}
            >
              确认移除
            </Button>
          </div>
        </>
      ) : (
        <div className="motion-actions">
          <Button
            size="sm"
            variant="primary"
            disabled={!dirty || (!!motion && (!canUseAnalysis || (uncertain && !reviewed)))}
            onClick={save}
          >
            {stored ? '确认更新蒙版' : '确认并保存蒙版'}
          </Button>
          {motion && onResult && (
            <Button
              size="sm"
              disabled={!canUseAnalysis || uncertain || !!strokes.length}
              onClick={() => {
                if (!strokes.length && canUseAnalysis && !uncertain && current()) onResult(motion);
              }}
            >
              绑定跟踪轨迹
            </Button>
          )}
          {stored && (
            <Button size="sm" variant="destructive" onClick={() => setRemovePending(true)}>
              移除已存蒙版
            </Button>
          )}
          {dirty && (
            <Button
              size="sm"
              onClick={() => {
                if (onCancel) onCancel();
                else {
                  setSettings({});
                  setStrokes([]);
                  setError('');
                }
              }}
            >
              取消修改
            </Button>
          )}
        </div>
      )}
      {error && (
        <p className="clip-warning" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
