export type FloatingRect = {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
};
export type FloatingPoint = { x: number; y: number; };
// One positioning rule for project menus and help panels; no CSS anchor dependency.
export function fitFloating(anchor: DOMRect, popupHeight: number, viewport: {
  width: number;
  height: number;
}, width = anchor.width, limit = 320, placement: 'auto' | 'top' | 'bottom' = 'auto', anchorPoint?: FloatingPoint, align: 'start' | 'end' = 'start'): FloatingRect {
  width = Math.min(width, Math.max(0, viewport.width - 16));
  const target = anchorPoint ? { left: anchorPoint.x, top: anchorPoint.y, bottom: anchorPoint.y } : anchor;
  const pad = 8, gap = anchorPoint ? 0 : 6, below = Math.max(0, viewport.height - target.bottom - pad - gap), above = Math.max(0, target.top - pad - gap);
  const up = placement === 'top' ? above > 0 : placement === 'bottom' ? below === 0 : popupHeight > below && above > below, maxHeight = Math.min(limit, up ? above : below), height = Math.min(popupHeight, maxHeight);
  const aligned = align === 'end' && !anchorPoint && 'width' in target ? target.left + target.width - width : target.left;
  return { left: Math.max(pad, Math.min(aligned, viewport.width - width - pad)), top: up ? Math.max(pad, target.top - height - gap) : target.bottom + gap, width, maxHeight };
}
