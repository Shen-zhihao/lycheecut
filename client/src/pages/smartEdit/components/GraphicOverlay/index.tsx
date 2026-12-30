// 当前帧的选中图文使用画布百分比定位，编辑辅助线只显示在工作台。
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { motionAt, graphicPose, resolveGraphic, type TimelineGraphic } from '@/domain/timeline';
import { setMotionPoint } from '@/pages/smartEdit/components/GraphicsWorkspace/lib/graphicEdits';
import './style.css';

type Origin = {
  pointer: number;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: TimelineGraphic;
};
type Position = Pick<TimelineGraphic, 'x' | 'y'>;
const percent = (value: number) =>
  Math.abs(value - 50) < 0.8 ? 50 : Math.max(0, Math.min(100, Math.round(value * 10) / 10));
export default function GraphicOverlay({
  app,
  layer,
  frame,
  locked,
  writing,
}: {
  app: EditorController;
  layer: TimelineGraphic;
  frame: number;
  locked: boolean;
  writing: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Origin | undefined>(undefined);
  const [target, setTarget] = useState<Position>();
  const graphics = app.timeline?.graphics ?? [];
  const local = frame - layer.start;
  const position = graphicPose(graphics, layer, frame);
  const offset = motionAt(layer.motionPath, local);
  const origin = writing ? offset : layer;
  const base = target ?? origin;
  const x = position.x + base.x - origin.x,
    y = position.y + base.y - origin.y;
  const full =
    writing && layer.motionPath?.length === 32 && !layer.motionPath.some((point) => point.frame === local);
  const blocked = locked || full;
  const resolved = writing ? resolveGraphic(graphics, layer) : undefined;
  const path = resolved?.motionPath?.map((point) => ({
    frame: point.frame,
    x: resolved.x + point.x,
    y: resolved.y + point.y,
  }));
  const clamp = (value: number) => Math.max(writing ? -100 : 0, Math.min(100, value));
  function cancel() {
    drag.current = undefined;
    setTarget(undefined);
  }
  useLayoutEffect(cancel, [layer, locked, app.timeline, writing, frame]);
  function change(position: Position) {
    const source = app.timeline;
    if (!source?.graphics?.includes(layer) || blocked || (position.x === origin.x && position.y === origin.y))
      return;
    const next = writing ? setMotionPoint(layer, { frame: local, ...position }) : { ...layer, ...position };
    app.setTimeline({
      ...source,
      graphics: source.graphics.map((current) => (current === layer ? next : current)),
    });
  }
  function pointerPosition(event: PointerEvent<HTMLButtonElement>) {
    const initial = drag.current;
    if (!initial || initial.pointer !== event.pointerId || initial.layer !== layer) return;
    if (event.clientX === initial.x && event.clientY === initial.y) return;
    return {
      x: clamp(
        origin.x + percent(position.x + ((event.clientX - initial.x) / initial.width) * 100) - position.x
      ),
      y: clamp(
        origin.y + percent(position.y + ((event.clientY - initial.y) / initial.height) * 100) - position.y
      ),
    };
  }
  const outside =
    x - layer.width / 2 < 5 ||
    x + layer.width / 2 > 95 ||
    y - layer.height / 2 < 5 ||
    y + layer.height / 2 > 95;
  if (position.disabled) return null;
  return (
    <div className="graphic-viewport" ref={root} data-editor-shortcuts="off">
      <div className="graphic-safe-area" aria-hidden />
      {writing && (
        <svg className="graphic-guide" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {path && <polyline points={path.map((point) => point.x + ',' + point.y).join(' ')} />}
          {layer.motionPath?.map((point) => {
            const actual = graphicPose(graphics, layer, layer.start + point.frame);
            return (
              <circle key={point.frame} cx={actual.x} cy={actual.y} r={point.frame === local ? 1.1 : 0.75} />
            );
          })}
          <circle cx={x} cy={y} r="1.25" className="graphic-guide-current" />
        </svg>
      )}
      {target && x === 50 && <div className="graphic-axis vertical" />}
      {target && y === 50 && <div className="graphic-axis horizontal" />}
      <button
        type="button"
        disabled={blocked}
        aria-label={writing ? '写入图文路径位置' : '移动选中的图文'}
        title="拖动调整画面位置，方向键微调，按住 Shift 快速移动"
        style={{ left: x + '%', top: y + '%', width: layer.width + '%', height: layer.height + '%' }}
        onPointerDown={(event) => {
          const area = root.current?.getBoundingClientRect();
          if (locked || !event.isPrimary || event.button !== 0 || !area || !area.width || !area.height)
            return;
          drag.current = {
            pointer: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            width: area.width,
            height: area.height,
            layer,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.stopPropagation();
        }}
        onPointerMove={(event) => {
          if (drag.current) setTarget(pointerPosition(event));
        }}
        onPointerUp={(event) => {
          const next = pointerPosition(event);
          cancel();
          if (next) change(next);
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            cancel();
            return;
          }
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          const step = event.shiftKey ? 5 : 0.5;
          const adjust = (v: number, dir: number) => clamp(v + dir * step);
          change({
            x: adjust(base.x, Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')),
            y: adjust(base.y, Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')),
          });
        }}
      ></button>
      {(target || outside) && (
        <span className="graphic-position-hint">
          {target ? 'X ' + x.toFixed(1) + '% · Y ' + y.toFixed(1) + '%' : '图文超出 5% 安全区'}
        </span>
      )}
    </div>
  );
}
