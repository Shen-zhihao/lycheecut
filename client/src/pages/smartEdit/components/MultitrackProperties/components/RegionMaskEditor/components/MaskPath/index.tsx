// 在百分比画布上用钢笔逐点闭合路径，拖动期间保留草稿，松手只提交一次。
import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Button } from '@/components/ui';
import type { RegionMask } from '@/domain/timeline';
import './style.css';

type Points = RegionMask['points'];

interface MaskPathProps {
  points: Points;
  inverted: boolean;
  feather: number;
  disabled: boolean;
  animated: boolean;
  reshape: (path: Points) => void;
  editVertices: (edit: (path: Points) => Points) => void;
}

interface Drag {
  id: number;
  startX: number;
  startY: number;
  width: number;
  height: number;
  point: Points[number];
}

function percent(value: number) {
  return Math.max(0, Math.min(100, Math.round(value * 100) / 100));
}

export default function MaskPath({
  points,
  inverted,
  feather,
  disabled,
  animated,
  reshape,
  editVertices,
}: MaskPathProps) {
  const [selection, setSelection] = useState(0);
  const [drawing, setDrawing] = useState<Points>();
  const [drag, setDrag] = useState<Drag>();
  const maskId = useId();
  const canvas = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    setDrag(undefined);
    setDrawing(undefined);
  }, [animated, disabled, points]);

  const index = Math.min(selection, points.length - 1);
  const active = points[index];
  const replacePoint = (at: number, next: Points[number]) =>
    points.map((point, i) => (i === at ? next : point));
  const path = drawing ?? (drag ? replacePoint(index, drag.point) : points);
  const outline = 'M' + path.map(({ x, y }) => `${x} ${y}`).join(' L') + (drawing ? '' : 'Z');

  function finish() {
    if (!drawing || drawing.length < 3 || disabled) return;
    reshape(drawing);
    setSelection(0);
    setDrawing(undefined);
  }

  function remove(at: number) {
    if (disabled || points.length <= 3) return;
    editVertices((vertices) => vertices.filter((_, i) => i !== at));
    setSelection(Math.max(0, at - 1));
  }

  function move(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    if (!drag || drag.id !== event.pointerId || disabled) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const point = {
      x: dx ? percent(active.x + (dx * 100) / drag.width) : active.x,
      y: dy ? percent(active.y + (dy * 100) / drag.height) : active.y,
    };
    if (!commit) {
      setDrag({ ...drag, point });
      return;
    }
    setDrag(undefined);
    if (point.x !== active.x || point.y !== active.y) reshape(replacePoint(index, point));
  }

  return (
    <div
      className="region-mask-path"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (drag || drawing)) {
          event.preventDefault();
          event.stopPropagation();
          setDrag(undefined);
          setDrawing(undefined);
        }
      }}
    >
      <div
        ref={canvas}
        className="clip-pad region-mask-canvas"
        role="group"
        aria-label="蒙版画布"
        aria-disabled={disabled}
        tabIndex={drawing && !disabled ? 0 : -1}
        onPointerDown={(event) => {
          if (!drawing || disabled || !event.isPrimary || event.button !== 0 || drawing.length >= 16) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          if (!bounds.width || !bounds.height) return;
          event.currentTarget.focus({ preventScroll: true });
          setDrawing([
            ...drawing,
            {
              x: percent(((event.clientX - bounds.left) * 100) / bounds.width),
              y: percent(((event.clientY - bounds.top) * 100) / bounds.height),
            },
          ]);
        }}
        onKeyDown={(event) => {
          if (!drawing || disabled) return;
          if (event.key === 'Enter') finish();
          else if (event.key === 'Backspace') setDrawing(drawing.slice(0, -1));
          else return;
          event.preventDefault();
        }}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {!drawing && (
            <>
              {/* 与成片使用相同的非零环绕规则。黑白表示选区覆盖率，反选时交换两者。 */}
              <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
                {inverted && <rect width="100" height="100" fill="white" />}
                <path d={outline} fill={inverted ? 'black' : 'white'} fillRule="nonzero" />
              </mask>
              <g style={{ filter: `blur(${feather / 12}px)` }}>
                <rect width="100" height="100" mask={`url(#${maskId})`} className="region-mask-fill" />
              </g>
            </>
          )}
          {path.length > 1 && (
            <path d={outline} className="region-mask-outline" vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {path.map(({ x, y }, i) => (
          <Button
            key={i}
            variant="bare"
            className="region-mask-point"
            style={{ left: x + '%', top: y + '%' }}
            aria-label={`蒙版顶点 ${i + 1}，水平 ${percent(x)}%，垂直 ${percent(y)}%`}
            aria-pressed={!drawing && index === i}
            title={drawing ? '点击起点闭合路径' : '拖动或用方向键调节，Shift 加速，Esc 取消'}
            disabled={disabled || (!!drawing && i !== 0)}
            onClick={() => {
              if (drawing) finish();
              else setSelection(i);
            }}
            onPointerDown={(event) => {
              event.stopPropagation();
              if (disabled || drag || drawing || !event.isPrimary || event.button !== 0) return;
              const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
              if (!bounds?.width || !bounds.height) return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              setSelection(i);
              setDrag({
                id: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                width: bounds.width,
                height: bounds.height,
                point: points[i],
              });
            }}
            onPointerMove={(event) => move(event, false)}
            onPointerUp={(event) => move(event, true)}
            onPointerCancel={() => setDrag(undefined)}
            onLostPointerCapture={() => setDrag(undefined)}
            onBlur={() => setDrag(undefined)}
            onKeyDown={(event) => {
              if (disabled || drawing || drag) return;
              if (event.key === 'Delete' || event.key === 'Backspace') {
                event.preventDefault();
                remove(i);
                return;
              }
              const step = event.shiftKey ? 5 : 1;
              const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
              const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
              if (!dx && !dy) return;
              event.preventDefault();
              setSelection(i);
              const next = { x: dx ? percent(x + dx) : x, y: dy ? percent(y + dy) : y };
              if (next.x !== x || next.y !== y) reshape(replacePoint(i, next));
            }}
          >
            {i + 1}
          </Button>
        ))}
      </div>
      {drawing ? (
        <>
          <p className="clip-note" role="status">
            已落 {drawing.length} / 16 点。至少 3 点，点击起点闭合，Esc 取消。
          </p>
          <div className="clip-actions">
            <Button size="sm" disabled={drawing.length < 3} onClick={finish}>
              闭合路径
            </Button>
            <Button size="sm" disabled={!drawing.length} onClick={() => setDrawing(drawing.slice(0, -1))}>
              撤销一点
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDrawing(undefined)}>
              取消
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="region-mask-time">
            <span>
              顶点 {index + 1} / {points.length}
            </span>
            <span>
              X {percent(path[index].x)}% · Y {percent(path[index].y)}%
            </span>
          </div>
          <div className="clip-actions">
            {!animated && (
              <Button
                size="sm"
                disabled={disabled || !!drag}
                onClick={() => {
                  setDrawing([]);
                  canvas.current?.focus({ preventScroll: true });
                }}
              >
                钢笔重绘
              </Button>
            )}
            <Button
              size="sm"
              disabled={disabled || !!drag || points.length >= 16}
              onClick={() => {
                editVertices((vertices) => {
                  const first = vertices[index];
                  const next = vertices[(index + 1) % vertices.length];
                  const midpoint = { x: (first.x + next.x) / 2, y: (first.y + next.y) / 2 };
                  return [...vertices.slice(0, index + 1), midpoint, ...vertices.slice(index + 1)];
                });
                setSelection(index + 1);
              }}
            >
              插入顶点
            </Button>
            <Button
              size="sm"
              disabled={disabled || !!drag || points.length === 3}
              onClick={() => remove(index)}
            >
              删除顶点
            </Button>
          </div>
          {animated && <p className="clip-note">增删顶点会同步到所有蒙版关键帧。</p>}
        </>
      )}
    </div>
  );
}
