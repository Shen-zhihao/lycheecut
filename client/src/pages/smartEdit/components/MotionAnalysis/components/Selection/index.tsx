// 在等比例源画面上拖框或用键盘微调，复查时叠加实际框位和轨迹。
import { useState, type PointerEvent, type RefObject } from 'react';
import type { MotionResult, Region } from '@/pages/smartEdit/components/MotionAnalysis/lib/motion';

type Point = { x: number; y: number };
interface SelectionProps {
  canvas: RefObject<HTMLCanvasElement | null>;
  ready: boolean;
  loading: boolean;
  disabled: boolean;
  region?: Region;
  change: (region?: Region) => void;
  path?: Point[];
  current?: MotionResult['samples'][number];
}

function position(event: PointerEvent<HTMLCanvasElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(100, (100 * (event.clientX - rect.left)) / rect.width)),
    y: Math.max(0, Math.min(100, (100 * (event.clientY - rect.top)) / rect.height)),
  };
}

function bounds(from: Point, to: Point): Region {
  return {
    x: (from.x + to.x) / 2,
    y: (from.y + to.y) / 2,
    width: Math.abs(from.x - to.x),
    height: Math.abs(from.y - to.y),
  };
}

export default function Selection({
  canvas,
  ready,
  loading,
  disabled,
  region,
  change,
  path,
  current,
}: SelectionProps) {
  const [drag, setDrag] = useState<{ id: number; from: Point; to: Point }>();
  const box = drag ? bounds(drag.from, drag.to) : region;
  return (
    <div className="motion-screen" hidden={!ready && !loading}>
      <div className="motion-picture">
        <canvas
          ref={canvas}
          tabIndex={disabled ? -1 : 0}
          role="group"
          aria-label="源画面框选"
          aria-disabled={disabled}
          aria-busy={loading}
          title="拖动框选，Home 键居中，方向键移动，Shift 加方向键调整大小"
          onPointerDown={(event) => {
            if (disabled || !event.isPrimary || event.button !== 0) return;
            const from = position(event);
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            setDrag({ id: event.pointerId, from, to: from });
          }}
          onPointerMove={(event) => {
            if (!disabled && drag?.id === event.pointerId) setDrag({ ...drag, to: position(event) });
          }}
          onPointerUp={(event) => {
            if (drag?.id !== event.pointerId) return;
            setDrag(undefined);
            if (disabled) return;
            const next = bounds(drag.from, position(event));
            if (next.width >= 1 && next.height >= 1) change(next);
          }}
          onLostPointerCapture={() => setDrag(undefined)}
          onPointerCancel={() => setDrag(undefined)}
          onKeyDown={(event) => {
            if (disabled) return;
            const { key, shiftKey } = event;
            if (key === 'Escape') {
              setDrag(undefined);
              return;
            }
            if (drag || !['Home', 'ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(key)) return;
            event.preventDefault();
            const base = region ?? { x: 50, y: 50, width: 24, height: 24 };
            const dx = Number(key === 'ArrowRight') - Number(key === 'ArrowLeft');
            const dy = Number(key === 'ArrowDown') - Number(key === 'ArrowUp');
            const width = shiftKey ? Math.min(100, Math.max(2, base.width + dx * 2)) : base.width;
            const height = shiftKey ? Math.min(100, Math.max(2, base.height + dy * 2)) : base.height;
            const x = key === 'Home' ? 50 : base.x + (shiftKey ? 0 : dx);
            const y = key === 'Home' ? 50 : base.y + (shiftKey ? 0 : dy);
            change({
              x: Math.max(width / 2, Math.min(100 - width / 2, x)),
              y: Math.max(height / 2, Math.min(100 - height / 2, y)),
              width,
              height,
            });
          }}
        />
        {loading && (
          <span className="motion-loading" role="status">
            正在读取源画面…
          </span>
        )}
        {ready && path && (
          <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
            <polyline
              points={path.map(({ x, y }) => x + ',' + y).join(' ')}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}
        {ready && box && (
          <span
            className="motion-box"
            aria-hidden="true"
            style={{ left: box.x + '%', top: box.y + '%', width: box.width + '%', height: box.height + '%' }}
          />
        )}
        {ready && current && (
          <span className="motion-badge">
            第 {current.frame} 帧 · {Math.round(current.confidence * 100)}%
          </span>
        )}
      </div>
    </div>
  );
}
