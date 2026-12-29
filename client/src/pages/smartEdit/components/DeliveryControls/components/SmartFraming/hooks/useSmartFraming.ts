// 管理本次导出的取景建议，取消过期任务，保留采用前的手动位置。
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Delivery } from '@/domain/delivery';
import { isDesktop } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { suggestFraming, type FramingSuggestion } from '@/pages/smartEdit/lib/smartFraming';

type FramingState =
  | { phase: 'running'; message: string }
  | { phase: 'failed' }
  | { phase: 'uncertain'; result: FramingSuggestion }
  | { phase: 'waiting' | 'preview' | 'original' | 'applied'; result: FramingSuggestion; original: number };

export function useSmartFraming(app: EditorController, setOffset: (offset: number) => void) {
  const [state, setState] = useState<FramingState>();
  const request = useRef<AbortController | undefined>(undefined);
  const { workspaceId, id, revision, generation, draftFingerprint, saving } = app.editorProject;
  const clear = useCallback((keepApplied = false) => {
    request.current?.abort();
    request.current = undefined;
    setState((current) => (keepApplied && current?.phase === 'applied' ? current : undefined));
  }, []);
  useLayoutEffect(() => {
    clear();
    return () => request.current?.abort();
  }, [
    clear,
    workspaceId,
    id,
    revision,
    generation,
    draftFingerprint,
    app.editorRevision,
    app.timelineBook.activeId,
  ]);

  const blocked =
    !isDesktop ||
    !app.timelineActive ||
    saving ||
    app.busy ||
    app.localFilesBusy ||
    app.analysisActivity.active ||
    app.storage.changing ||
    app.transcribing ||
    app.renderMode === 'export' ||
    Boolean(app.mcpActivity && app.mcpActivity !== 'connected');
  const previewReady = Boolean(
    app.previewKey &&
    app.previewKey === app.previewLoadedKey &&
    app.previewUrl &&
    app.activeTask &&
    app.renderMode === 'preview'
  );
  // 取样会暂停预览。当前工程的播放器重新挂载后，才切换到建议位置。
  useLayoutEffect(() => {
    if (state?.phase === 'waiting' && previewReady && !blocked) setState({ ...state, phase: 'preview' });
  }, [state, previewReady, blocked]);

  async function start(delivery: Delivery, original: number) {
    if (blocked || request.current) return;
    const task = new AbortController();
    request.current = task;
    setState({ phase: 'running', message: '正在分析画面…' });
    try {
      const result = await suggestFraming(app, delivery, task.signal, (message) => {
        if (!task.signal.aborted && request.current === task) setState({ phase: 'running', message });
      });
      if (task.signal.aborted || request.current !== task) return;
      if (result.method === 'uncertain' || result.confidence < 0.5) setState({ phase: 'uncertain', result });
      else setState({ phase: 'waiting', result, original });
    } catch {
      if (!task.signal.aborted && request.current === task) setState({ phase: 'failed' });
    } finally {
      if (request.current === task) request.current = undefined;
    }
  }
  function compare(original: boolean) {
    if (blocked || !previewReady || (state?.phase !== 'preview' && state?.phase !== 'original')) return;
    setState({ ...state, phase: original ? 'original' : 'preview' });
  }
  function apply() {
    if (blocked || !previewReady || state?.phase !== 'preview') return;
    setOffset(state.result.offset);
    setState({ ...state, phase: 'applied' });
  }
  function undo() {
    if (blocked || state?.phase !== 'applied') return;
    setOffset(state.original);
    clear();
  }
  return { state, blocked, previewReady, start, clear, compare, apply, undo };
}
