// 源播放器按工程帧率同步游标，播放的时间基准来自媒体元素或静图时钟。
import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { FrameRange } from '@/domain/multitrack';

export type SourcePlaybackMode = 'source' | 'range';
type PlaybackRun = FrameRange & { startedAt: number };
type Transport = { mode: SourcePlaybackMode; waiting: boolean };

type SourcePlaybackOptions = {
  url?: string;
  fps: number;
  frame: number;
  frames: number;
  range: FrameRange;
  ready: boolean;
  locked: boolean;
  paused: boolean;
  onSeek: (frame: number) => void;
  onPlay: () => void;
};

export function useSourcePlayback({
  url,
  fps,
  frame,
  frames,
  range,
  ready,
  locked,
  paused,
  onSeek,
  onPlay,
}: SourcePlaybackOptions) {
  const media = useRef<HTMLMediaElement | null>(null);
  const cursor = useRef(frame);
  const run = useRef<PlaybackRun | null>(null);
  const [transport, setTransport] = useState<Transport | null>(null);
  const [playError, setPlayError] = useState(false);

  const attachMedia = useCallback(
    (element: HTMLMediaElement | null) => {
      if (!element || !url) return;
      media.current = element;
      element.src = url;
      return () => {
        media.current = null;
        run.current = null;
        element.pause();
        element.removeAttribute('src');
        element.load();
      };
    },
    [url]
  );

  function setMediaFrame(next: number) {
    const element = media.current;
    if (!element || element.readyState === 0) return;
    const time = next / fps;
    if (Math.abs(element.currentTime - time) > 0.00001) element.currentTime = time;
  }

  function reportFrame(next: number) {
    if (next === cursor.current) return;
    cursor.current = next;
    onSeek(next);
  }

  function clampFrame(next: number) {
    return Math.max(0, Math.min(frames - 1, Math.trunc(next)));
  }

  function sourceTime(active: PlaybackRun) {
    return media.current?.currentTime ?? active.start / fps + (performance.now() - active.startedAt) / 1000;
  }

  function frameAt(time: number) {
    return clampFrame(Math.floor(time * fps + 0.00001));
  }

  function halt() {
    run.current = null;
    media.current?.pause();
    setTransport(null);
  }

  function land(next: number) {
    halt();
    setMediaFrame(next);
    reportFrame(next);
  }

  function pause() {
    const active = run.current;
    if (active) land(Math.max(active.start, Math.min(active.end - 1, frameAt(sourceTime(active)))));
    else halt();
  }

  function seek(next: number) {
    if (!locked && ready && Number.isFinite(next)) land(clampFrame(next));
  }

  function start(mode: SourcePlaybackMode) {
    const element = media.current;
    const startFrame = mode === 'range' ? range.start : cursor.current === frames - 1 ? 0 : cursor.current;
    const end = mode === 'range' ? range.end : frames;
    if (startFrame >= end || (url && !element)) {
      halt();
      return;
    }
    const active = { start: startFrame, end, startedAt: performance.now() };
    run.current = active;
    setTransport({ mode, waiting: false });
    setMediaFrame(startFrame);
    reportFrame(startFrame);
    if (element) {
      void element.play().catch(() => {
        if (run.current !== active) return;
        pause();
        setPlayError(true);
      });
    }
  }

  function toggle(next: SourcePlaybackMode) {
    if (locked || !ready || (next === 'range' && range.start >= range.end)) return;
    pause();
    if (transport?.mode === next) return;
    setPlayError(false);
    onPlay();
    // 节目尚在播放时，由外层收到暂停回执后再让源素材发声。
    if (paused) setTransport({ mode: next, waiting: true });
    else start(next);
  }

  function observe(report: boolean) {
    const active = run.current;
    if (!active) return;
    const time = sourceTime(active);
    if (time >= active.end / fps) land(active.end - 1);
    else if (report && !media.current?.seeking) {
      reportFrame(Math.max(active.start, Math.min(active.end - 1, frameAt(time))));
    }
  }

  const syncFrame = useEffectEvent(() => {
    if (frame === cursor.current) return;
    halt();
    cursor.current = frame;
    setMediaFrame(frame);
  });
  useLayoutEffect(() => syncFrame(), [frame]);

  const syncRange = useEffectEvent(() => {
    if (transport?.mode === 'range') pause();
  });
  useLayoutEffect(() => syncRange(), [range.start, range.end]);

  const syncTransport = useEffectEvent(() => {
    if (locked || !ready) {
      halt();
      cursor.current = frame;
      setMediaFrame(frame);
    } else if (paused && run.current) {
      pause();
    } else if (!paused && transport?.waiting) {
      start(transport.mode);
    }
  });
  useLayoutEffect(() => syncTransport(), [locked, paused, ready, transport]);

  const tick = useEffectEvent(() => observe(!media.current));
  const running = transport !== null && !transport.waiting;
  useLayoutEffect(() => {
    if (!running) return;
    let handle: number;
    function advance() {
      tick();
      handle = window.requestAnimationFrame(advance);
    }
    handle = window.requestAnimationFrame(advance);
    return () => window.cancelAnimationFrame(handle);
  }, [running]);

  return {
    attachMedia,
    transport,
    playError,
    seek,
    pause,
    toggle,
    syncMediaFrame: () => setMediaFrame(cursor.current),
    observeMedia: () => observe(true),
    finish: () => {
      if (run.current && media.current?.paused) pause();
    },
  };
}
