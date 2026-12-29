// 按主声媒体时钟同步其余机位，暂停和定位时落到同一工程帧。
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { TimelineFps } from '@/domain/timeline';
import type { MulticamCut } from '@/pages/smartEdit/components/MulticamMonitor';
import {
  commonFrame,
  cutIndex,
  framesReady,
  seekThreshold,
  type MonitorSource,
} from '@/pages/smartEdit/components/MulticamMonitor/lib/multicam';

type PlaybackOptions = {
  sources: MonitorSource[];
  master: string;
  fps: TimelineFps;
  duration: number;
  locked: boolean;
  cuts: MulticamCut[];
};

export function useMulticamPlayback({ sources, master, fps, duration, locked, cuts }: PlaybackOptions) {
  const grid = useRef<HTMLDivElement>(null);
  const videos = useRef<HTMLVideoElement[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cursor = useRef(0);
  const run = useRef<object | null>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [status, setStatus] = useState<'loading' | 'seeking' | 'ready' | 'error'>('loading');
  const ready = status === 'ready';
  const [playError, setPlayError] = useState(false);
  const primary = sources.findIndex((source) => source.slot === master);
  const maxDrift = seekThreshold(fps);
  const rateThreshold = Math.max(0.5 / fps, 0.02);

  function stop() {
    run.current = null;
    for (const video of videos.current) {
      video.pause();
      if (video.playbackRate !== 1) video.playbackRate = 1;
    }
    setPlaying(false);
  }

  function fail() {
    stop();
    setStatus('error');
  }

  function clock() {
    if (!run.current) return cursor.current;
    return commonFrame(videos.current[primary].currentTime, sources[primary].inFrame, fps, duration);
  }

  function aligned() {
    return framesReady(
      videos.current,
      sources,
      fps,
      run.current ? { master: primary } : { frame: cursor.current }
    );
  }

  function land(next: number) {
    // 刚重播时 pause() 的媒体时钟可能在当前事件后才停稳，显式锁定本帧。
    const wasPlaying = !!run.current;
    stop();
    cursor.current = next;
    setFrame(next);
    videos.current.forEach((video, index) => {
      const time = (sources[index].inFrame + next) / fps;
      if (wasPlaying || Math.abs(video.currentTime - time) > 0.00001) video.currentTime = time;
    });
    setStatus(aligned() ? 'ready' : 'seeking');
  }

  function pause() {
    if (run.current) land(Math.min(duration - 1, clock()));
  }

  function observe() {
    if (status === 'error' || !videos.current.length) return;
    if (run.current) {
      const next = clock();
      if (next >= duration) {
        land(duration - 1);
        return;
      }
      const elapsed = videos.current[primary].currentTime - sources[primary].inFrame / fps;
      videos.current.forEach((video, index) => {
        if (index === primary || video.ended || video.seeking || video.readyState < 2) return;
        const target = sources[index].inFrame / fps + elapsed;
        const drift = video.currentTime - target;
        // 常见的解码时差用静音从机微调消化，避免反复跳转阻断实时切镜。
        const distance = Math.abs(drift);
        const rate = distance <= rateThreshold || distance > maxDrift ? 1 : drift > 0 ? 0.96 : 1.04;
        if (video.playbackRate !== rate) video.playbackRate = rate;
        if (distance > maxDrift) video.currentTime = target;
      });
      cursor.current = next;
      setFrame(next);
    }
    if (aligned()) setStatus('ready');
    else if (status === 'ready') setStatus('loading');
  }

  function currentFrame() {
    if (locked || !ready) return;
    const next = clock();
    if (next < duration && aligned()) return next;
  }

  function seek(next: number) {
    // 拖动中允许覆盖待定位帧，其余操作仍须等所有机位就绪。
    if (locked || !Number.isSafeInteger(next) || (status !== 'seeking' && currentFrame() === undefined))
      return;
    land(Math.max(0, Math.min(duration - 1, next)));
  }

  function toggle() {
    if (run.current) {
      pause();
      return;
    }
    if (currentFrame() === undefined) return;
    if (cursor.current === duration - 1) land(0);
    const active = {};
    run.current = active;
    setPlaying(true);
    setPlayError(false);
    void Promise.all(videos.current.map((video) => video.play())).catch(() => {
      if (run.current !== active) return;
      pause();
      setPlayError(true);
    });
  }
  const tick = useEffectEvent(observe);
  const interrupt = useEffectEvent(pause);
  useLayoutEffect(() => {
    if (locked) interrupt();
  }, [locked]);
  // 外层按工作区、机位、有声源和时间范围重建，改剪点不重新加载视频。
  useLayoutEffect(() => {
    const document = grid.current!.ownerDocument;
    const view = document.defaultView!;
    const elements = Array.from(grid.current!.querySelectorAll('video'));
    videos.current = elements;
    elements.forEach((video, index) => {
      video.muted = sources[index].muted;
      video.src = sources[index].url;
    });
    function onVisibility() {
      if (document.hidden) interrupt();
    }
    view.addEventListener('blur', interrupt);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      view.removeEventListener('blur', interrupt);
      document.removeEventListener('visibilitychange', onVisibility);
      run.current = null;
      videos.current = [];
      for (const video of elements) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (!playing) return;
    const view = grid.current!.ownerDocument.defaultView!;
    let handle: number;
    function advance() {
      tick();
      if (run.current) handle = view.requestAnimationFrame(advance);
    }
    handle = view.requestAnimationFrame(advance);
    return () => view.cancelAnimationFrame(handle);
  }, [playing]);

  function mediaEvents(index: number) {
    return {
      onLoadedMetadata: () => {
        const video = videos.current[index];
        if (!video) return;
        if (
          !Number.isFinite(video.duration) ||
          video.duration * fps + 0.01 < sources[index].inFrame + duration
        ) {
          fail();
          return;
        }
        if (sources[index].inFrame) video.currentTime = sources[index].inFrame / fps;
      },
      onLoadedData: () => {
        const video = videos.current[index];
        if (!video?.videoWidth || !video.videoHeight) fail();
        else observe();
      },
      onSeeking: observe,
      onSeeked: observe,
      onCanPlay: observe,
      onWaiting: observe,
      onTimeUpdate: index === primary ? observe : undefined,
      onPause: () => {
        const video = videos.current[index];
        // 静音从机可能早一帧走完取材范围，保留尾帧，继续按主机时钟收尾。
        if (video?.paused && (!video.ended || index === primary)) pause();
      },
      onEnded: index === primary ? pause : undefined,
      onError: fail,
    };
  }

  const position = cutIndex(cuts, frame);
  const active = sources.findIndex((source) => source.slot === cuts[position].slot);
  // 主画面直接取当前机位解码帧，切镜不启动第二个音视频播放器。
  useLayoutEffect(() => {
    if (!ready) return;
    const video = videos.current[active];
    const display = canvas.current!;
    const context = display.getContext('2d');
    if (!context) {
      fail();
      return;
    }
    if (!video || video.readyState < 2 || video.seeking) return;
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    if (display.width !== width || display.height !== height) {
      display.width = width;
      display.height = height;
    }
    context.drawImage(video, 0, 0, width, height);
  }, [active, frame, ready]);

  return {
    grid,
    canvas,
    mediaEvents,
    frame,
    position,
    active,
    primary,
    playing,
    status,
    playError,
    toggle,
    seek,
    currentFrame,
  };
}
