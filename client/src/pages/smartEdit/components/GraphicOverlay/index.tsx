// 当前帧的选中图文使用画布百分比定位，编辑辅助线只显示在工作台。
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { motionAt, type TimelineGraphic } from '@/domain/timeline';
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
}: {
  app: EditorController;
  layer: TimelineGraphic;
  frame: number;
  locked: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Origin | undefined>(undefined);
  const [target, setTarget] = useState<Position>();
  const positionOffset = motionAt(layer.motionPath, frame - layer.start);
  const base = target ?? layer;
  const x = base.x + positionOffset.x,
    y = base.y + positionOffset.y;
  function cancel() {
    drag.current = undefined;
    setTarget(undefined);
  }
  useLayoutEffect(cancel, [layer, locked, app.timeline]);
  function change(position: Position) {
    const source = app.timeline;
    if (!source?.graphics?.includes(layer) || locked || (position.x === layer.x && position.y === layer.y))
      return;
    app.setTimeline({
      ...source,
      graphics: source.graphics.map((current) => (current === layer ? { ...layer, ...position } : current)),
    });
  }
  function position(event: PointerEvent<HTMLButtonElement>) {
    const initial = drag.current;
    if (!initial || initial.pointer !== event.pointerId || initial.layer !== layer) return;
    return {
      x: percent(layer.x + ((event.clientX - initial.x) / initial.width) * 100),
      y: percent(layer.y + ((event.clientY - initial.y) / initial.height) * 100),
    };
  }
  const outside =
    x - layer.width / 2 < 5 ||
    x + layer.width / 2 > 95 ||
    y - layer.height / 2 < 5 ||
    y + layer.height / 2 > 95;
  return (
    <div className="graphic-viewport" ref={root} data-editor-shortcuts="off">
      <div className="graphic-safe-area" aria-hidden />
      {target && x === 50 && <div className="graphic-axis vertical" />}
      {target && y === 50 && <div className="graphic-axis horizontal" />}
      <button
        type="button"
        disabled={locked}
        aria-label="移动选中的图文"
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
          if (drag.current) setTarget(position(event));
        }}
        onPointerUp={(event) => {
          const next = position(event);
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
          const adjust = (v: number, dir: number) => Math.max(0, Math.min(100, v + dir * step));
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
