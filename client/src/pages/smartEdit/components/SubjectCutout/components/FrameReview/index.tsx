// 放大检查原片、抠图和黑白透明度，只共享当前播放位置，不提交编辑。
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button, FormDialog, Input } from '@/components/ui';
import type { SubjectMask } from '@/domain/timeline';
import { paintMask } from '@/pages/smartEdit/components/SubjectCutout/lib/mattePreview';
import './style.css';

type ReviewProps = {
  canvas: RefObject<HTMLCanvasElement | null>;
  frame: number;
  offset: number;
  duration: number;
  mask: SubjectMask;
  ready: boolean;
  onFrame: (frame: number) => void;
  onClose: () => void;
};
const views = [
  ['result', '效果'],
  ['original', '原片'],
  ['mask', '黑白蒙版'],
] as const;
export default function FrameReview({
  canvas,
  frame,
  offset,
  duration,
  mask,
  ready,
  onFrame,
  onClose,
}: ReviewProps) {
  const [view, setView] = useState<(typeof views)[number][0]>('result');
  const target = useRef<HTMLCanvasElement>(null);
  const [issue, setIssue] = useState('');
  useLayoutEffect(() => {
    const element = target.current,
      source = canvas.current;
    if (!element || !source || !ready) return;
    try {
      paintMask(element, source, mask, mask.frames[frame + offset - mask.start], view);
      setIssue('');
    } catch {
      setIssue('此帧暂时无法显示，请切换帧或返回检查器重新读取。');
    }
  }, [canvas, mask, ready, frame, offset, view]);
  return (
    <FormDialog
      title="主体复查"
      className="subject-review-dialog"
      height="content"
      size="wide"
      onClose={onClose}
      trackChanges={false}
      actions={
        <>
          <div className="subject-cutout-frame">
            <Button onClick={() => onFrame(frame - 1)} disabled={frame === 0}>
              上一帧
            </Button>
            <Input
              type="range"
              min={0}
              max={duration - 1}
              value={frame}
              step={1}
              aria-label="放大复查帧"
              onChange={(event) => onFrame(event.currentTarget.valueAsNumber)}
            />
            <Button onClick={() => onFrame(frame + 1)} disabled={frame === duration - 1}>
              下一帧
            </Button>
          </div>
          <Button onClick={onClose} variant="primary">
            返回检查器
          </Button>
        </>
      }
    >
      <div
        className="subject-review-stage"
        data-editor-shortcuts="off"
        onKeyDown={(event) => {
          if (event.target instanceof HTMLInputElement || !['ArrowLeft', 'ArrowRight'].includes(event.key))
            return;
          event.preventDefault();
          event.stopPropagation();
          onFrame(Math.min(duration - 1, Math.max(0, frame + (event.key === 'ArrowRight' ? 1 : -1))));
        }}
      >
        <div className="motion-readout">
          <div role="group" aria-label="复查视图" className="motion-actions">
            {views.map(([id, label]) => (
              <Button size="sm" key={id} aria-pressed={view === id} onClick={() => setView(id)}>
                {label}
              </Button>
            ))}
          </div>
          <span>
            片内第 {frame} 帧 · 素材第 {frame + offset} 帧
          </span>
        </div>
        <div className="subject-review-picture" aria-busy={!ready}>
          <canvas role="img" aria-label="放大画面" ref={target} hidden={!!issue} />
          {issue && <p role="alert">{issue}</p>}
          {!ready && <span role="status">正在读取画面…</span>}
        </div>
      </div>
    </FormDialog>
  );
}
