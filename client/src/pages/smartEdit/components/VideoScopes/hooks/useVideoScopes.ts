// 绑定当前监视器的预览代次，播放按呈现帧限频，暂停只响应手动取样。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import { readScopeSignal, type ScopeSignal } from '@/pages/smartEdit/components/VideoScopes/lib/scopeSignal';

function scopeSource(previewUrl: string, url: string) {
  if (!previewUrl || !url) return;
  try {
    const preview = new URL(previewUrl);
    const previewId = new URL(url).searchParams.get('previewId');
    if (
      preview.protocol !== 'http:' ||
      preview.hostname !== '127.0.0.1' ||
      preview.username ||
      preview.password ||
      !previewId ||
      !/^[a-z0-9-]{1,64}$/i.test(previewId)
    )
      return;
    preview.searchParams.set('previewId', previewId);
    preview.searchParams.set('embedded', '1');
    preview.searchParams.set('hostControls', '1');
    if (preview.href === url) return { origin: preview.origin, previewId, url };
  } catch {
    return;
  }
}

export function useVideoScopes(playback: EditorPlayback, previewUrl: string, open: boolean) {
  const { iframe, state, url, mediaReady } = playback;
  const { playing, frame, duration, fps } = state;
  const source = useMemo(() => (open ? scopeSource(previewUrl, url) : undefined), [open, previewUrl, url]);
  const ready = Boolean(source && mediaReady && state.loadedUrl === previewUrl && state.target === null);
  const totalFrames = Math.round(duration * fps);
  const pausedFrame = playing ? null : frame;
  const [live, setLive] = useState(true);
  const [signal, setSignal] = useState<ScopeSignal>();
  const [status, setStatus] = useState<'idle' | 'sampling' | 'failed'>('idle');
  const capture = useRef<(() => void) | undefined>(undefined);

  useLayoutEffect(() => setSignal(undefined), [source, ready]);

  useLayoutEffect(() => {
    setStatus('idle');
    if (!source || !ready || (playing && !live)) return;
    const element = iframe.current;
    const target = element?.contentWindow;
    const owner = element?.ownerDocument.defaultView;
    if (!element || !target || !owner || element.src !== source.url) {
      setStatus('failed');
      return;
    }
    const current = () =>
      iframe.current === element && element.contentWindow === target && element.src === source.url;
    let pending: string | undefined;
    let timeout: number | undefined;
    let last = -Infinity;
    const clear = () => {
      owner.clearTimeout(timeout);
      pending = undefined;
    };
    const reset = () => {
      clear();
      setStatus('idle');
      setSignal(undefined);
    };
    const fail = () => {
      clear();
      if (playing) capture.current = undefined;
      setStatus('failed');
    };
    const receive = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (
        !pending ||
        !current() ||
        event.source !== target ||
        event.origin !== source.origin ||
        !data ||
        typeof data !== 'object' ||
        !('type' in data) ||
        data.type !== 'likeai-preview-scopes-reply' ||
        !('previewId' in data) ||
        data.previewId !== source.previewId ||
        !('id' in data) ||
        data.id !== pending
      )
        return;
      if ('unavailable' in data && data.unavailable === true) return fail();
      const next = readScopeSignal(data, totalFrames);
      if (!next || (pausedFrame !== null && next.frame !== pausedFrame)) return;
      clear();
      setSignal(next);
      setStatus('idle');
    };
    capture.current = () => {
      if (pending || !current() || element.ownerDocument.hidden) return;
      const now = owner.performance.now();
      if (playing && now - last < 500) return;
      last = now;
      pending = owner.crypto.randomUUID();
      if (!playing) setStatus('sampling');
      timeout = owner.setTimeout(fail, 1500);
      target.postMessage(
        {
          type: 'likeai-preview-scopes-request',
          id: pending,
          previewId: source.previewId,
          frame: pausedFrame,
        },
        source.origin
      );
    };
    owner.addEventListener('message', receive);
    element.addEventListener('load', reset);
    return () => {
      clear();
      capture.current = undefined;
      owner.removeEventListener('message', receive);
      element.removeEventListener('load', reset);
    };
  }, [iframe, source, ready, playing, pausedFrame, live, totalFrames]);

  useEffect(() => {
    if (playing && live) capture.current?.();
  }, [frame, playing, live, ready, source]);

  return { ready, live, setLive, signal, status, sample: () => capture.current?.() };
}
