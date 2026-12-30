// 放大检查原片、抠图和黑白透明度，只共享当前播放位置，不提交编辑。
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button, FormDialog, Input } from '@/components/ui';
import { brushSubject, type SubjectMask } from '@/domain/timeline';
import { paintMask } from '@/pages/smartEdit/components/SubjectCutout/lib/mattePreview';
import './style.css';

type ReviewProps = {
  canvas: RefObject<HTMLCanvasElement | null>;
  frame: number;
  offset: number;
  duration: number;
  mask: SubjectMask;
  ready: boolean;
  onPaint: (frames: string[]) => void;
  onUndo?: () => void;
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
  onPaint,
  onUndo,
  onFrame,
  onClose,
}: ReviewProps) {
  const [view, setView] = useState<(typeof views)[number][0]>('result');
  const [tool, setTool] = useState<'view' | 'restore' | 'erase'>('view');
  const [radius, setRadius] = useState(8);
  const stroke = useRef<{
    id: number;
    frame: number;
    last?: { x: number; y: number };
    mask: SubjectMask;
  } | null>(null);
  const [drawing, setDrawing] = useState<SubjectMask>();
  const target = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    stroke.current = null;
    setDrawing(undefined);
  }, [frame, view, tool, ready]);
  function paint(event: React.PointerEvent<HTMLCanvasElement>, finish: boolean) {
    const active = stroke.current;
    if (
      !active ||
      active.id !== event.pointerId ||
      active.frame !== frame ||
      !ready ||
      view === 'original' ||
      tool === 'view'
    )
      return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    const { last } = active;
    try {
      const result =
        last && last.x === x && last.y === y
          ? active.mask
          : brushSubject(
              active.mask,
              offset + frame,
              last ? [last, { x, y }] : [{ x, y }],
              radius,
              tool === 'restore'
            );
      active.last = { x, y };
      active.mask = result;
      if (finish) {
        stroke.current = null;
        setDrawing(undefined);
        onPaint(result.frames);
      } else setDrawing(result);
    } catch {
      stroke.current = null;
      setDrawing(undefined);
      setIssue('修补未完成，请缩小笔刷或缩短片段。');
    }
  }
  const [issue, setIssue] = useState('');
  useLayoutEffect(() => {
    const element = target.current,
      source = canvas.current;
    if (!element || !source || !ready) return;
    try {
      paintMask(element, source, mask, (drawing ?? mask).frames[frame + offset - mask.start], view);
      setIssue('');
    } catch {
      setIssue('此帧暂时无法显示，请切换帧或返回检查器重新读取。');
    }
  }, [canvas, mask, drawing, ready, frame, offset, view]);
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
        <div className="motion-actions subject-brush" role="group" aria-label="修补蒙版">
          {(
            [
              ['view', '查看'],
              ['restore', '补回'],
              ['erase', '擦除'],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              aria-pressed={id === tool}
              onClick={() => {
                setTool(id);
                if (id !== 'view' && view === 'original') setView('mask');
              }}
            >
              {label}
            </Button>
          ))}
          <label>
            半径 {radius} px
            <Input
              type="range"
              min={1}
              max={48}
              value={radius}
              aria-label="笔刷半径"
              onChange={(event) => setRadius(event.currentTarget.valueAsNumber)}
            />
          </label>
          <Button size="sm" onClick={onUndo} disabled={!onUndo}>
            撤销笔画
          </Button>
        </div>
        <div className="subject-review-picture" aria-busy={!ready}>
          <canvas
            role="img"
            aria-label="放大画面"
            ref={target}
            hidden={!!issue}
            data-paint={tool !== 'view' && view !== 'original'}
            onPointerDown={(event) => {
              if (!ready || tool === 'view' || view === 'original' || event.button !== 0 || stroke.current)
                return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              stroke.current = { id: event.pointerId, frame, mask };
              paint(event, false);
            }}
            onPointerMove={(event) => paint(event, false)}
            onPointerUp={(event) => paint(event, true)}
            onLostPointerCapture={(event) => {
              if (stroke.current?.id === event.pointerId) {
                stroke.current = null;
                setDrawing(undefined);
              }
            }}
          />
          {issue && <p role="alert">{issue}</p>}
          {!ready && <span role="status">正在读取画面…</span>}
        </div>
      </div>
    </FormDialog>
  );
}
