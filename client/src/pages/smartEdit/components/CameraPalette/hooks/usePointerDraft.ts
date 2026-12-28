// 色轮和滑杆只在本地预览拖动值，释放时确认一次，取消、失焦和目标变化时放弃。
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export function usePointerDraft<Value extends string | number>(
  value: Value,
  disabled: boolean,
  read: (bounds: DOMRect, x: number, y: number) => Value,
  change: (value: Value) => void
) {
  const pointer = useRef<number | null>(null);
  const [draft, setDraft] = useState<Value>();
  function cancel() {
    pointer.current = null;
    setDraft(undefined);
  }
  useLayoutEffect(cancel, [value, disabled]);

  function move(event: PointerEvent<HTMLElement>, finish: boolean) {
    if (disabled || pointer.current !== event.pointerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return cancel();
    const next = read(bounds, event.clientX, event.clientY);
    if (!finish) return setDraft(next);
    cancel();
    if (next !== value) change(next);
  }
  return {
    display: draft ?? value,
    dragging: draft !== undefined,
    handlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (disabled || !event.isPrimary || event.button !== 0 || pointer.current !== null) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = event.pointerId;
        move(event, false);
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => move(event, false),
      onPointerUp: (event: PointerEvent<HTMLElement>) => move(event, true),
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onBlur: cancel,
      onKeyDownCapture(event: KeyboardEvent<HTMLElement>) {
        const id = pointer.current;
        if (id === null) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') {
          cancel();
          if (event.currentTarget.hasPointerCapture(id)) event.currentTarget.releasePointerCapture(id);
        }
      },
    },
  };
}
