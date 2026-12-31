// 同一面板只运行一个主动发起的画面任务。视图卸载后禁止旧结果回填。
import { useLayoutEffect, useRef, useState } from 'react';
import type { MediaProgress } from '@/lib/scopedMedia';
import type { VisualWork } from '@/pages/smartEdit/lib/visualAnalysis';
export function useVisionTask() {
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<MediaProgress>();
  const [error, setError] = useState('');
  useLayoutEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    []
  );
  async function run<T>(operation: (work: VisualWork) => Promise<T>, finish: (value: T) => void) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setError('');
    setProgress({ stage: 'prepare' });
    try {
      const value = await operation({
        signal,
        allowDownload: true,
        progress: (value) => {
          if (!signal.aborted) setProgress(value);
        },
      });
      if (!signal.aborted) finish(value);
    } catch (reason) {
      if (!signal.aborted)
        setError(reason instanceof Error ? reason.message : '本地分析没有完成，请检查素材后重试。');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setProgress(undefined);
      }
    }
  }
  return { run, progress, error, clearError: () => setError(''), cancel: () => active.current?.abort() };
}
