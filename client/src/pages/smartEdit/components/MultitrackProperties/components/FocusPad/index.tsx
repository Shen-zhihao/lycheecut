// 通过指针和方向键在同一坐标系中设置运动焦点，中心为零，向右、向下为正。
import type { PointerEvent } from 'react';
import { Button } from '@/components/ui';

function bound(value: number) {
  return Math.min(100, Math.max(-100, Math.round(value)));
}

export function FocusPad({
  x,
  y,
  disabled,
  change,
}: {
  x: number;
  y: number;
  disabled: boolean;
  change: (point: { x: number; y: number }) => void;
}) {
  function move(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (disabled || !rect.width || !rect.height) return;
    change({
      x: bound(((event.clientX - rect.left) / rect.width) * 200 - 100),
      y: bound(((event.clientY - rect.top) / rect.height) * 200 - 100),
    });
  }
  return (
    <div className="clip-focus">
      <div>
        <span>运动焦点</span>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || (!x && !y)}
          onClick={() => change({ x: 0, y: 0 })}
        >
          居中
        </Button>
      </div>
      <div
        className="clip-pad"
        role="group"
        aria-label={`运动焦点，水平 ${x}%，垂直 ${y}%`}
        aria-disabled={disabled}
        data-editor-shortcuts="off"
        tabIndex={disabled ? -1 : 0}
        title="拖动或按方向键调节焦点，按 Home 居中"
        onPointerDown={(event) => {
          if (disabled || event.button !== 0 || !event.isPrimary) return;
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          move(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          const step = event.shiftKey ? 10 : 1;
          switch (event.key) {
            case 'ArrowLeft':
              change({ x: bound(x - step), y });
              break;
            case 'ArrowRight':
              change({ x: bound(x + step), y });
              break;
            case 'ArrowUp':
              change({ x, y: bound(y - step) });
              break;
            case 'ArrowDown':
              change({ x, y: bound(y + step) });
              break;
            case 'Home':
              change({ x: 0, y: 0 });
              break;
            default:
              return;
          }
          event.preventDefault();
        }}
      >
        <span style={{ left: (x + 100) / 2 + '%', top: (y + 100) / 2 + '%' }} />
      </div>
    </div>
  );
}
