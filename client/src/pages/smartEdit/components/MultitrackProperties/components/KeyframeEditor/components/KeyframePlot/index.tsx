// 时间图和位置图共用的百分比网格。捕获指针期间只预览，取消后不让点击穿透到网格。
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Button } from '@/components/ui';
import type { TimelineClip } from '@/domain/timeline';
import type { Position } from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes';
import './style.css';

type Sample = Position & { frame: number; key: boolean; jump: boolean };
type PlotGesture = 'preview' | 'commit' | 'keyboard';

interface KeyframePlotProps {
  clip: TimelineClip;
  label: string;
  samples: Sample[];
  cursor?: Position;
  selected?: number;
  disabled: boolean;
  spatial?: boolean;
  describe: (frame: number) => string;
  select: (frame: number) => void;
  add: (point: Position) => void;
  remove: (frame: number) => void;
  move: (frame: number, delta: Position, gesture: PlotGesture) => void;
  cancel: () => void;
}

interface Drag {
  pointer: number;
  frame: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export default function KeyframePlot({
  clip,
  label,
  samples,
  cursor,
  selected,
  disabled,
  spatial,
  describe,
  select,
  add,
  remove,
  move,
  cancel,
}: KeyframePlotProps) {
  const [drag, setDrag] = useState<Drag>();
  const gridPress = useRef(false);
  useLayoutEffect(() => {
    gridPress.current = false;
    setDrag(undefined);
    cancel();
  }, [clip, disabled, cancel]);
  const keys = samples.filter((sample) => sample.key);
  const path = samples.map(({ x, y, jump }, index) => `${!index || jump ? 'M' : 'L'}${x} ${y}`).join(' ');
  const jumps = samples
    .map(({ x, y, jump }, index) =>
      jump ? `M${samples[index - 1].x} ${samples[index - 1].y} L${x} ${y}` : ''
    )
    .join('');

  function stop() {
    setDrag(undefined);
    cancel();
  }

  function dragPoint(event: PointerEvent<HTMLButtonElement>, finish: boolean) {
    if (disabled || !drag || drag.pointer !== event.pointerId) return;
    const delta = {
      x: (event.clientX - drag.x) / drag.width,
      y: (event.clientY - drag.y) / drag.height,
    };
    if (finish) stop();
    move(drag.frame, delta, finish ? 'commit' : 'preview');
  }

  return (
    <div
      className="keyframe-canvas"
      role="group"
      aria-label={label}
      aria-disabled={disabled}
      data-spatial={spatial}
      data-editor-shortcuts="off"
      onPointerDownCapture={(event) => {
        // 捕获丢失后 click 可能落在父网格，只有从空白处按下才允许加点。
        gridPress.current =
          !disabled && !drag && event.isPrimary && event.button === 0 && event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (!gridPress.current || disabled || drag || event.target !== event.currentTarget) return;
        gridPress.current = false;
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width && rect.height)
          add({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
      }}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path className="keyframe-canvas-line" d={path} />
        {jumps && <path className="keyframe-canvas-jump" d={jumps} />}
        {cursor && (
          <path
            className="keyframe-canvas-guide"
            d={`M${cursor.x} 0V100` + (spatial ? ` M0 ${cursor.y}H100` : '')}
          />
        )}
      </svg>
      {cursor && (
        <span
          className="keyframe-canvas-cursor"
          aria-hidden="true"
          style={{ left: cursor.x + '%', top: cursor.y + '%' }}
        />
      )}
      {keys.map(({ x, y, frame }, index) => (
        <Button
          key={index}
          variant="bare"
          className="keyframe-knot"
          disabled={disabled}
          aria-label={describe(frame)}
          title={describe(frame)}
          aria-pressed={selected === frame}
          data-active={(drag && selected === frame) || undefined}
          style={{ left: x + '%', top: y + '%' }}
          onFocus={() => select(frame)}
          onClick={() => select(frame)}
          onPointerDown={(event) => {
            if (disabled || drag || event.button !== 0 || !event.isPrimary) return;
            const rect = event.currentTarget.parentElement?.getBoundingClientRect();
            if (!rect?.width || !rect.height) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            select(frame);
            setDrag({
              pointer: event.pointerId,
              frame,
              x: event.clientX,
              y: event.clientY,
              width: rect.width,
              height: rect.height,
            });
          }}
          onPointerMove={(event) => dragPoint(event, false)}
          onPointerUp={(event) => dragPoint(event, true)}
          onPointerCancel={(event) => {
            if (drag?.pointer === event.pointerId) stop();
          }}
          onLostPointerCapture={(event) => {
            if (drag?.pointer === event.pointerId) stop();
          }}
          onBlur={() => {
            if (drag) stop();
          }}
          onKeyDown={(event) => {
            if (disabled || event.nativeEvent.isComposing) return;
            if (drag) {
              if (event.key === 'Escape') stop();
              else return;
            } else if (event.key === 'Delete' || event.key === 'Backspace') {
              if (!event.repeat) remove(frame);
            } else {
              const step = event.shiftKey ? 10 : 1;
              const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
              const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
              if (!dx && !dy) return;
              move(frame, { x: dx, y: dy }, 'keyboard');
            }
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {spatial && index + 1}
        </Button>
      ))}
    </div>
  );
}
