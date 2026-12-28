// 通用浮层，支持控件锚点和鼠标落点两种定位方式。
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useFloating, useFloatingDismiss } from '@/hooks/useFloating';
import type { FloatingPoint } from '@/lib/floatingLayout';
import '@/components/ui/structure.css';
import './style.css';

export function Popover({
  open,
  anchor,
  onClose,
  label,
  children,
  width,
  maxHeight = 320,
  className = '',
  id,
  initialFocus,
  placement = 'auto',
  role = 'dialog',
  anchorPoint,
  align = 'start',
}: {
  anchorPoint?: FloatingPoint;
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  label: string;
  children: ReactNode;
  width?: number;
  maxHeight?: number;
  className?: string;
  id?: string;
  initialFocus?: string | false;
  placement?: 'auto' | 'top' | 'bottom';
  align?: 'start' | 'end';
  role?: 'dialog' | 'menu';
}) {
  const panel = useRef<HTMLDivElement>(null),
    { rect, host } = useFloating(
      open,
      anchor,
      panel,
      children,
      width,
      maxHeight,
      placement,
      anchorPoint,
      align
    );
  useFloatingDismiss(
    open,
    anchor,
    panel,
    (restore) => {
      onClose();
      if (restore && (initialFocus !== false || panel.current?.contains(document.activeElement)))
        anchor.current?.focus();
    },
    false,
    Boolean(anchorPoint)
  );
  useLayoutEffect(() => {
    if (open && initialFocus !== false) {
      const focus =
        (initialFocus ? panel.current?.querySelector<HTMLElement>(initialFocus) : null) ||
        panel.current?.querySelector<HTMLElement>(
          '[role=option]:not(:disabled),[role=menuitem]:not(:disabled)'
        ) ||
        panel.current;
      focus?.focus({ preventScroll: true });
    }
  }, [open, initialFocus, anchorPoint?.x, anchorPoint?.y]);
  return open && host
    ? createPortal(
        <div
          ref={panel}
          id={id}
          className={`ui-popover ${className}`}
          data-popup-layer
          role={role}
          aria-label={label}
          tabIndex={-1}
          style={rect}
        >
          <div className="ui-popover-content" data-ui-floating-content>
            {children}
          </div>
          <div className="ui-portal-host" data-ui-floating-host />
        </div>,
        host
      )
    : null;
}
