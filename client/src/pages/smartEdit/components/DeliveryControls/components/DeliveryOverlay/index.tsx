// 覆盖在等比预览画面内，使用指针捕获和键盘沿可裁切方向移动取景框。
import { useLayoutEffect, useRef } from 'react';
import { dragOffset, followOffset } from '@/domain/delivery';
import type { DeliveryProps } from '@/pages/smartEdit/components/DeliveryControls';

type Drag = {
  pointerId: number;
  origin: number;
  start: number;
  travel: number;
};

export function DeliveryOverlay({ state, disabled, frame }: DeliveryProps & { frame: number }) {
  const { source, crop, options, update } = state;
  const drag = useRef<Drag | undefined>(undefined);
  useLayoutEffect(() => {
    drag.current = undefined;
  }, [disabled, options.size, source.width, source.height]);

  const horizontal = crop.width < 1;
  if (
    (!horizontal && crop.height === 1) ||
    (!source.clips.length && !source.graphics?.length && !source.nested?.length)
  )
    return null;
  const coordinate = horizontal ? 'clientX' : 'clientY';
  const dimension = horizontal ? 'width' : 'height';
  const aspect = source.width / source.height;
  const follow = state.value?.follow;
  const offset = follow ? followOffset(follow, frame - (state.value?.start ?? 0)) : options.offset;
  const label = horizontal ? '水平取景' : '垂直取景';

  return (
    <div className="delivery-overlay">
      <div
        className="delivery-picture"
        style={{
          width: 'min(100cqw, ' + 100 * aspect + 'cqh)',
          height: 'min(100cqh, ' + 100 / aspect + 'cqw)',
        }}
      >
        <div
          className="delivery-window"
          style={{
            left: (1 - crop.width) * offset * 100 + '%',
            top: (1 - crop.height) * offset * 100 + '%',
            width: crop.width * 100 + '%',
            height: crop.height * 100 + '%',
          }}
          role="slider"
          aria-label={label}
          title={label + ' · 拖动或按方向键微调，双击居中'}
          aria-orientation={horizontal ? 'horizontal' : 'vertical'}
          aria-valuenow={Math.round(offset * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-disabled={disabled}
          tabIndex={disabled ? -1 : 0}
          onPointerDown={(event) => {
            const target = event.currentTarget;
            const picture = target.parentElement;
            if (disabled || event.button !== 0 || !picture || drag.current) return;
            const travel =
              picture.getBoundingClientRect()[dimension] - target.getBoundingClientRect()[dimension];
            if (travel <= 0) return;
            event.preventDefault();
            target.focus({ preventScroll: true });
            target.setPointerCapture(event.pointerId);
            drag.current = { pointerId: event.pointerId, origin: offset, start: event[coordinate], travel };
          }}
          onPointerMove={(event) => {
            const current = drag.current;
            if (disabled || !current || event.pointerId !== current.pointerId) return;
            update({ offset: dragOffset(current.origin, event[coordinate] - current.start, current.travel) });
          }}
          onPointerUp={(event) => {
            if (drag.current?.pointerId === event.pointerId) drag.current = undefined;
          }}
          onPointerCancel={(event) => {
            if (drag.current?.pointerId !== event.pointerId) return;
            if (!disabled) update({ offset: drag.current.origin });
            drag.current = undefined;
          }}
          onLostPointerCapture={(event) => {
            if (drag.current?.pointerId === event.pointerId) drag.current = undefined;
          }}
          onDoubleClick={() => {
            if (!disabled) update({ offset: 0.5 });
          }}
          onKeyDown={(event) => {
            if (disabled) return;
            const step = event.shiftKey ? 0.1 : 0.01;
            let next: number;
            if (event.key === 'Escape' && drag.current) {
              next = drag.current.origin;
              event.currentTarget.releasePointerCapture(drag.current.pointerId);
              drag.current = undefined;
            } else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = 1;
            else if (event.key === (horizontal ? 'ArrowLeft' : 'ArrowUp')) next = Math.max(0, offset - step);
            else if (event.key === (horizontal ? 'ArrowRight' : 'ArrowDown'))
              next = Math.min(1, offset + step);
            else return;
            event.preventDefault();
            event.stopPropagation();
            update({ offset: next });
          }}
        >
          {state.subtitles && <span className="delivery-safe-area" aria-hidden="true" />}
        </div>
      </div>
    </div>
  );
}
