// 只保留当前片段的解码器，切帧、取消、折叠或更换工程时停止旧读取。
import { useLayoutEffect, useRef, useState } from 'react';
import { MotionError } from '@/pages/smartEdit/components/MotionAnalysis/lib/motion';
import type { MotionSource } from '@/pages/smartEdit/components/MotionAnalysis/lib/sourceFrames';

type Preview =
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; width: number; height: number };

export function useMotionVideo(source: MotionSource, frame: number) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reader = useRef<ReturnType<MotionSource['open']> | null>(null);
  const [preview, setPreview] = useState<Preview>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useLayoutEffect(() => {
    const video = source.open();
    reader.current = video;
    return () => {
      reader.current = null;
      video.close();
    };
  }, [source, attempt]);

  useLayoutEffect(() => {
    const target = canvas.current;
    const video = reader.current;
    if (!target || !video) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPreview({ state: 'loading' });
    void Promise.resolve()
      .then(() => video.preview(frame, target, signal))
      .then((size) => {
        if (!signal.aborted) setPreview({ state: 'ready', ...size });
      })
      .catch((error: unknown) => {
        if (!signal.aborted)
          setPreview({
            state: 'failed',
            message: error instanceof MotionError ? error.message : '无法显示源画面，请检查本地视频。',
          });
      });
    return () => controller.abort();
  }, [source, frame, attempt]);

  return { canvas, reader, preview, reload: () => setAttempt((value) => value + 1) };
}
