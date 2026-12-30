// 横轴表示区间时间，纵轴表示数值变化进度。拖拽只更新草稿，松手写入一次。
import { useLayoutEffect, useState, type PointerEvent } from 'react';
import { Button } from '@/components/ui';
import KeyframeInput from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/KeyframeInput';
import {
  defaultEase,
  moveHandle,
  type Ease,
} from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes';
import './style.css';

interface BezierEditorProps {
  ease: Ease;
  disabled: boolean;
  change: (ease: Ease) => void;
  onPreview?: (ease?: Ease) => void;
}

interface HandleDrag {
  pointer: number;
  handle: 0 | 2;
  startX: number;
  startY: number;
  width: number;
  height: number;
  preview: Ease;
}

const labels = ['X1 时间', 'Y1 进度', 'X2 时间', 'Y2 进度'];

export default function BezierEditor({ ease, disabled, change, onPreview }: BezierEditorProps) {
  const [drag, setDrag] = useState<HandleDrag>();
  useLayoutEffect(() => {
    setDrag(undefined);
    return () => onPreview?.(undefined);
  }, [disabled, ease, onPreview]);
  const values = drag?.preview ?? ease;
  const [x1, y1, x2, y2] = values;

  function cancel() {
    setDrag(undefined);
    onPreview?.(undefined);
  }

  function move(event: PointerEvent<HTMLButtonElement>, finish: boolean) {
    if (disabled || !drag || event.pointerId !== drag.pointer) return;
    const dx = (event.clientX - drag.startX) / drag.width;
    const dy = (drag.startY - event.clientY) / drag.height;
    const preview = dx || dy ? moveHandle(ease, drag.handle, dx, dy) : ease;
    if (finish) {
      cancel();
      change(preview);
    } else {
      setDrag({ ...drag, preview });
      onPreview?.(preview);
    }
  }

  return (
    <div className="keyframe-bezier">
      <div className="keyframe-bezier-heading">
        <span>变化进度 ↑</span>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || !!drag || ease.every((value, index) => value === defaultEase[index])}
          onClick={() => change([...defaultEase])}
        >
          恢复默认曲线
        </Button>
      </div>
      <div className="keyframe-plot" role="group" aria-label="贝塞尔曲线控制点">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="keyframe-diagonal" d="M0 100 L100 0" />
          <path
            className="keyframe-guides"
            d={`M0 100 L${x1 * 100} ${(1 - y1) * 100} M100 0 L${x2 * 100} ${(1 - y2) * 100}`}
          />
          <path
            className="keyframe-curve"
            d={`M0 100 C${x1 * 100} ${(1 - y1) * 100} ${x2 * 100} ${(1 - y2) * 100} 100 0`}
          />
        </svg>
        {([0, 2] as const).map((handle) => (
          <Button
            key={handle}
            variant="bare"
            className="keyframe-handle"
            data-editor-shortcuts={drag ? 'off' : undefined}
            data-active={drag?.handle === handle || undefined}
            aria-label={`贝塞尔控制点 ${handle === 0 ? 1 : 2}，时间 ${values[handle]}，进度 ${values[handle + 1]}`}
            title="拖动或用方向键微调，Shift 加速，Esc 取消拖动"
            style={{ left: values[handle] * 100 + '%', top: (1 - values[handle + 1]) * 100 + '%' }}
            disabled={disabled}
            onPointerDown={(event) => {
              if (disabled || drag || !event.isPrimary || event.button !== 0) return;
              const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
              if (!bounds?.width || !bounds.height) return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              setDrag({
                handle,
                pointer: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                width: bounds.width,
                height: bounds.height,
                preview: ease,
              });
            }}
            onPointerMove={(event) => move(event, false)}
            onPointerUp={(event) => move(event, true)}
            onPointerCancel={(event) => {
              if (event.pointerId === drag?.pointer) cancel();
            }}
            onLostPointerCapture={(event) => {
              if (event.pointerId === drag?.pointer) cancel();
            }}
            onBlur={cancel}
            onKeyDown={(event) => {
              if (disabled || event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' && drag) {
                event.preventDefault();
                event.stopPropagation();
                cancel();
                if (event.currentTarget.hasPointerCapture(drag.pointer))
                  event.currentTarget.releasePointerCapture(drag.pointer);
                return;
              }
              if (drag) return;
              const step = event.shiftKey ? 0.1 : 0.01;
              const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
              const dy = event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0;
              if (!dx && !dy) return;
              event.preventDefault();
              event.stopPropagation();
              change(moveHandle(ease, handle, dx, dy));
            }}
          >
            {handle === 0 ? 1 : 2}
          </Button>
        ))}
      </div>
      <div className="keyframe-axis">
        <span>0</span>
        <span>时间 →</span>
        <span>1</span>
      </div>
      <p className="clip-note">拖动 1、2 或输入 0～1 的坐标。X1 不能大于 X2。</p>
      <div className="keyframe-inputs">
        {labels.map((label, index) => (
          <KeyframeInput
            key={label}
            label={label}
            value={values[index]}
            min={index === 2 ? x1 : 0}
            max={index === 0 ? x2 : 1}
            disabled={disabled || !!drag}
            change={(value) => {
              const next: Ease = [...ease];
              next[index] = value;
              change(next);
            }}
          />
        ))}
      </div>
    </div>
  );
}
