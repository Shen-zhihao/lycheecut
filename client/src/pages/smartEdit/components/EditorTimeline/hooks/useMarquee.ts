// 在时间线内容坐标中框选，联动行按片段 ID 去重。松手前仅绘制临时选区。
import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import { collectionIds } from '@/pages/smartEdit/lib/clipCollections';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';

type Gesture = { pointer: number; left: number; top: number; keep: string[]; element: HTMLDivElement };
type Preview = {
  box: { left: number; top: number; width: number; height: number };
  ids: string[];
  linked: boolean;
};
export function useMarquee(editing: MultitrackEditing, enabled: boolean) {
  const owner = useWorkspaceDocument();
  const gesture = useRef<Gesture | undefined>(undefined);
  const [preview, setPreview] = useState<Preview>();
  const cancel = useCallback(() => {
    const old = gesture.current;
    gesture.current = undefined;
    if (old?.element.hasPointerCapture(old.pointer)) old.element.releasePointerCapture(old.pointer);
    setPreview(undefined);
  }, []);
  useLayoutEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && gesture.current) {
        e.preventDefault();
        cancel();
      }
    };
    const win = owner.defaultView;
    owner.addEventListener('keydown', escape, true);
    win?.addEventListener('blur', cancel);
    return () => {
      owner.removeEventListener('keydown', escape, true);
      win?.removeEventListener('blur', cancel);
      cancel();
    };
  }, [cancel, owner, enabled, editing.t]);
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (
      !enabled ||
      gesture.current ||
      e.button !== 0 ||
      editing.draft ||
      editing.ripple ||
      !(e.target instanceof Element)
    )
      return;
    if (
      !e.target.matches('.editable-track > .editor-track-lane, .compound-lane > .editor-track-lane') ||
      e.target.closest('.captions')
    )
      return;
    const element = e.currentTarget;
    const bounds = element.getBoundingClientRect();
    e.preventDefault();
    element.setPointerCapture(e.pointerId);
    gesture.current = {
      pointer: e.pointerId,
      left: e.clientX - bounds.left,
      top: e.clientY - bounds.top,
      element,
      keep: e.shiftKey || e.metaKey || e.ctrlKey ? editing.selectedIds : [],
    };
  }
  function read(e: PointerEvent<HTMLDivElement>): Preview | undefined {
    const start = gesture.current;
    if (!start || start.pointer !== e.pointerId) return;
    const area = start.element.getBoundingClientRect();
    const x = Math.max(0, Math.min(e.clientX - area.left, area.width));
    const y = Math.max(0, Math.min(e.clientY - area.top, area.height));
    const left = Math.min(x, start.left),
      top = Math.min(y, start.top);
    const width = Math.abs(x - start.left),
      height = Math.abs(y - start.top);
    const ids = new Set(start.keep);
    let linked = false;
    if (Math.hypot(width, height) >= 4) {
      for (const node of start.element.querySelectorAll<HTMLElement>(
        '[data-motion-clip]:not([data-motion-lane="caption"])'
      )) {
        const r = node.getBoundingClientRect();
        if (
          r.right <= left + area.left ||
          r.left >= left + width + area.left ||
          r.bottom <= top + area.top ||
          r.top >= top + height + area.top
        )
          continue;
        if (!node.dataset.motionClip) continue;
        if (!ids.size) linked = node.closest('.editor-track-row')?.getAttribute('data-linked') === 'true';
        ids.add(node.dataset.motionClip);
      }
    }
    return {
      box: { left, top, width, height },
      ids: collectionIds(editing.t.clips, [...ids], editing.openedCompound),
      linked,
    };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!gesture.current) return;
    const result = read(e);
    if (result) setPreview(result);
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    const result = read(e);
    if (!result) return;
    cancel();
    if (enabled) editing.selectIds(result.ids, result.ids.at(-1), result.linked, true);
  }
  return {
    preview,
    events: {
      onPointerDown: begin,
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
    },
  };
}
