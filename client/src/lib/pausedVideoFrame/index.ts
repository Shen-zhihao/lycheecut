// 有些视频的画面晚于零秒开始，暂停时轻微定位以显示首帧。
export function isVideoElement(target: EventTarget | null): target is HTMLVideoElement {
  return (target as Element | null)?.tagName === 'VIDEO';
}

export function preparePausedVideoFrame(video: HTMLVideoElement, onPrepared?: (time: number) => void) {
  const source = video.currentSrc || video.src;
  const requestedSource = video.src;
  const ownerWindow = video.ownerDocument.defaultView ?? window;
  let pending = ownerWindow.requestAnimationFrame(() => {
    pending = ownerWindow.requestAnimationFrame(() => {
      if (!source || !video.isConnected || video.src !== requestedSource || (video.currentSrc || video.src) !== source
        || !video.paused || video.currentTime !== 0 || !Number.isFinite(video.duration) || video.duration <= 0) return;
      const start = Math.min(0.05, video.duration / 2);
      try {
        video.currentTime = start;
      } catch {
        return;
      }
      onPrepared?.(start);
    });
  });
  return () => ownerWindow.cancelAnimationFrame(pending);
}
