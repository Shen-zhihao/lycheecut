// 浮层随锚点定位，并在对应层级处理失焦、滚动和键盘退出。
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { fitFloating } from '@/lib/floatingLayout';
import type { FloatingPoint, FloatingRect } from '@/lib/floatingLayout';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';

const floatingStacks = new WeakMap<Document, symbol[]>();
export function useFloating(
  open: boolean,
  anchor: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
  contentKey: unknown,
  width?: number | 'content',
  limit = 320,
  placement: 'auto' | 'top' | 'bottom' = 'auto',
  anchorPoint?: FloatingPoint,
  align: 'start' | 'end' = 'start'
) {
  const ownerDocument = useWorkspaceDocument();
  const ownerWindow = ownerDocument.defaultView ?? window;
  const [rect, setRect] = useState<FloatingRect>({
    left: 0,
    top: 0,
    width: typeof width === 'number' ? width : 200,
    maxHeight: 320,
  });
  const place = useCallback(() => {
    if (!open || !anchor.current || !panel.current) return;
    const a = anchor.current.getBoundingClientRect(),
      p = panel.current,
      dialog = anchor.current.closest('dialog');
    const area =
      dialog?.getBoundingClientRect() || new DOMRect(0, 0, ownerWindow.innerWidth, ownerWindow.innerHeight);
    const relative = new DOMRect(a.left - area.left, a.top - area.top, a.width, a.height);
    let preferredWidth = typeof width === 'number' ? width : a.width;
    const content = p.querySelector<HTMLElement>(':scope > [data-ui-floating-content]');
    const naturalHeight = () =>
      content ? content.scrollHeight + p.clientHeight - content.clientHeight : p.scrollHeight;
    let popupHeight = naturalHeight();
    if (width === 'content') {
      const oldWidth = p.style.width;
      p.style.width = 'max-content';
      preferredWidth = Math.max(a.width, Math.ceil(p.getBoundingClientRect().width) + 16);
      p.style.width = `${Math.min(preferredWidth, Math.max(0, area.width - 16))}px`;
      popupHeight = naturalHeight();
      p.style.width = oldWidth;
    }
    const local = fitFloating(
      relative,
      popupHeight,
      area,
      preferredWidth,
      limit,
      placement,
      anchorPoint ? { x: anchorPoint.x - area.left, y: anchorPoint.y - area.top } : undefined,
      align
    );
    const next = { ...local, left: local.left + area.left, top: local.top + area.top };
    setRect((old) =>
      Object.keys(next).every((k) => old[k as keyof FloatingRect] === next[k as keyof FloatingRect])
        ? old
        : next
    );
  }, [open, anchor, panel, width, limit, placement, anchorPoint?.x, anchorPoint?.y, align, ownerWindow]);
  useLayoutEffect(() => {
    place();
  }, [place, contentKey, rect.width]);
  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    const observer = new ResizeObserver(place);
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, [open, panel, place]);
  // Portal 使用独立空宿主，避免与所属弹窗的业务子节点共用 React 清理目标。
  const owner = anchor.current?.closest('[data-popup-layer]') || anchor.current?.closest('dialog');
  return {
    rect,
    host: open
      ? owner?.querySelector(':scope > [data-ui-floating-host]') ||
        anchor.current?.closest('dialog')?.querySelector(':scope > [data-ui-floating-host]') ||
        ownerDocument.body
      : null,
  };
}
export function useFloatingDismiss(
  open: boolean,
  anchor: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
  close: (returnFocus?: boolean) => void,
  dismissOnTab = true,
  anchoredToPoint = false
) {
  const ownerDocument = useWorkspaceDocument();
  const ownerWindow = ownerDocument.defaultView ?? window;
  const closeRef = useRef(close);
  closeRef.current = close;
  useLayoutEffect(() => {
    if (!open) return;
    const layer = Symbol();
    const floatingStack = floatingStacks.get(ownerDocument) ?? [];
    floatingStacks.set(ownerDocument, floatingStack);
    floatingStack.push(layer);
    // A nested modal owns its own focus and Esc; keep this lower floating layer mounted.
    const anotherModal = (e: Event) => {
      const target = (e.target as Element | null)?.closest?.('dialog:modal');
      return Boolean(target && target !== anchor.current?.closest('dialog:modal'));
    };
    const pointer = (e: PointerEvent) => {
      if (anotherModal(e)) return;
      if (!anchor.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node))
        closeRef.current(false);
    };
    const key = (e: KeyboardEvent) => {
      if (anotherModal(e) || floatingStack.at(-1) !== layer) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeRef.current(true);
      } else if (e.key === 'Tab' && dismissOnTab) closeRef.current(true);
    };
    const focus = (e: FocusEvent) => {
      if (anotherModal(e)) return;
      if (!anchor.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node))
        closeRef.current(false);
    };
    const origin = anchor.current?.getBoundingClientRect();
    const scroll = (e: Event) => {
      if (anotherModal(e) || panel.current?.contains(e.target as Node)) return;
      // 滚入视口的通知可能迟于点击到达。只在菜单锚点确实发生位移时响应容器滚动。
      if (origin && (anchoredToPoint || (e.target as Node | null)?.contains?.(anchor.current))) {
        const position = anchor.current?.getBoundingClientRect();
        if (position?.left === origin.left && position.top === origin.top) return;
      }
      closeRef.current(false);
    };
    const resize = () => closeRef.current(false);
    ownerDocument.addEventListener('pointerdown', pointer, true);
    ownerDocument.addEventListener('focusin', focus, true);
    ownerDocument.addEventListener('keydown', key, true);
    ownerDocument.addEventListener('scroll', scroll, true);
    ownerWindow.addEventListener('resize', resize);
    return () => {
      floatingStack.splice(floatingStack.indexOf(layer), 1);
      ownerDocument.removeEventListener('pointerdown', pointer, true);
      ownerDocument.removeEventListener('focusin', focus, true);
      ownerDocument.removeEventListener('keydown', key, true);
      ownerDocument.removeEventListener('scroll', scroll, true);
      ownerWindow.removeEventListener('resize', resize);
    };
  }, [open, anchor, panel, dismissOnTab, anchoredToPoint, ownerDocument, ownerWindow]);
}
