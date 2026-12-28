// 合并预览请求，同时向多轨编辑提供当前指针交互状态。
import { useEffect, useRef, useState } from 'react';
import { shouldAutoPreview } from '@/lib/previewPolicy';
import { useWorkspaceDocument } from './useWorkspaceDocument';

export function useAutoPreview(key: string, attempted: string, enabled: boolean, blocked: boolean, start: () => Promise<void>, onError: (error: unknown) => void, switching = false) {
  const ownerDocument = useWorkspaceDocument();
  const ownerWindow = ownerDocument.defaultView ?? window;
  const latest = useRef({ start, onError }); latest.current = { start, onError };
  const [interacting, setInteracting] = useState(false);
  useEffect(() => {
    const down = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : undefined;
      if (target?.closest('dialog:modal,[role="dialog"],[data-popup-layer]')) {
        setInteracting(false);
        return;
      }
      setInteracting(true);
    };
    const up = () => setInteracting(false);
    ownerDocument.addEventListener('pointerdown', down, true);
    ownerDocument.addEventListener('pointerup', up, true);
    ownerDocument.addEventListener('pointercancel', up, true);
    ownerWindow.addEventListener('blur', up);
    up();
    return () => {
      ownerDocument.removeEventListener('pointerdown', down, true);
      ownerDocument.removeEventListener('pointerup', up, true);
      ownerDocument.removeEventListener('pointercancel', up, true);
      ownerWindow.removeEventListener('blur', up);
    };
  }, [ownerDocument, ownerWindow]);
  useEffect(() => {
    if (!shouldAutoPreview(key, attempted, enabled, blocked || interacting)) return;
    // Debounce file bindings and timeline drags. A failed attempt is not retried
    // until the inputs change or the user explicitly presses reload.
    const timer = setTimeout(() => {
      void latest.current.start().catch(error => latest.current.onError(error));
    }, switching ? 0 : 450);
    return () => clearTimeout(timer);
  }, [key, attempted, enabled, blocked, interacting, switching]);
  return interacting;
}
