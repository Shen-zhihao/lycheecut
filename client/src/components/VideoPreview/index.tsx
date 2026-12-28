import { Button, FullscreenSurface, IconButton } from '@/components/ui';
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from 'react';
import type { Asset } from '@/api';
import MediaPreview from '@/components/MediaPreview';
import Icon from '@/components/Icon';
import HDBadge from '@/components/HDBadge';
import { isVideoElement, preparePausedVideoFrame } from '@/lib/pausedVideoFrame';
import './style.css';

const initialPlayback = { playing: false, ready: false, time: 0, duration: 0, volume: 1, muted: false };

function displayTime(seconds: number) {
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const mmss = String(minutes % 60).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
  return minutes >= 60 ? Math.floor(minutes / 60) + ':' + mmss : mmss;
}

// 同一个播放器仅改变容器尺寸，全屏时不重复请求文件或启动第二份播放。
export default function VideoPreview({ base = '', token = '', asset, src, title = '成片预览', hd = false, playbackBar = false }: {
  hd?: boolean;
  playbackBar?: boolean;
  base?: string;
  token?: string;
  asset?: Asset;
  src?: string;
  title?: string;
}) {
  const [full, setFull] = useState(false);
  const [playback, setPlayback] = useState(initialPlayback);
  const [playError, setPlayError] = useState('');
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsTimer = useRef<number>(undefined);
  const stage = useRef<HTMLDivElement>(null);
  const cancelPendingFrame = useRef<(() => void) | undefined>(undefined);
  const preparation = useRef<{ video: HTMLVideoElement; source: string; start: number; restore: boolean } | undefined>(undefined);
  const assetBase = asset ? base : '';
  const assetToken = asset ? token : '';
  function clearPreparation() {
    cancelPendingFrame.current?.();
    cancelPendingFrame.current = undefined;
    preparation.current = undefined;
  }
  useLayoutEffect(() => {
    setPlayback(initialPlayback);
    setPlayError('');
    return clearPreparation;
  }, [src, asset?.id, asset?.url, assetBase, assetToken]);
  const revealControls = useCallback(() => {
    setControlsVisible(true);
    window.clearTimeout(controlsTimer.current);
    controlsTimer.current = window.setTimeout(() => setControlsVisible(false), 2200);
  }, []);
  useLayoutEffect(() => {
    if (!full || !playbackBar || !playback.playing) return;
    revealControls();
    return () => window.clearTimeout(controlsTimer.current);
  }, [full, playbackBar, playback.playing, revealControls]);

  function readPlayback(event: SyntheticEvent<HTMLDivElement>) {
    const video = event.target;
    if (!playbackBar || !isVideoElement(video)) return;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const prepared = preparation.current;
    const onCover = prepared?.video === video && prepared.restore && Math.abs(video.currentTime - prepared.start) < 0.01;
    setPlayback({
      ready: video.readyState > 0 && !video.error,
      playing: !video.paused && !video.ended,
      time: onCover ? 0 : Math.min(video.currentTime, duration),
      duration,
      volume: video.volume,
      muted: video.muted,
    });
  }

  function loadStart(event: SyntheticEvent<HTMLDivElement>) {
    if (!isVideoElement(event.target)) return;
    clearPreparation();
    setPlayError('');
    readPlayback(event);
  }

  function playbackFailed(event: SyntheticEvent<HTMLDivElement>) {
    if (!playbackBar || !isVideoElement(event.target)) return;
    clearPreparation();
    setPlayback(initialPlayback);
    if (!asset) setPlayError('视频预览暂不可用');
  }

  function prepareFirstFrame(event: SyntheticEvent<HTMLDivElement>) {
    const video = event.target;
    if (!isVideoElement(video)) return;
    readPlayback(event);
    const source = video.currentSrc || video.src;
    if (!source || preparation.current?.video === video && preparation.current.source === source) return;
    clearPreparation();
    const current = { video, source, start: 0, restore: false };
    preparation.current = current;
    cancelPendingFrame.current = preparePausedVideoFrame(video, start => {
      current.start = start;
      current.restore = true;
    });
  }
  function restorePlaybackStart(event: SyntheticEvent<HTMLDivElement>) {
    const current = preparation.current, video = event.target;
    if (current?.restore && video === current.video && (current.video.currentSrc || current.video.src) === current.source) {
      current.restore = false;
      if (Math.abs(current.video.currentTime - current.start) < 0.01) current.video.currentTime = 0;
    }
    readPlayback(event);
  }

  function togglePlayback() {
    const video = stage.current?.querySelector('video');
    if (!video || !playback.ready) return;
    if (!video.paused) { video.pause(); return; }
    const source = video.src;
    setPlayError('');
    void video.play().catch(error => {
      if (error.name !== 'AbortError' && stage.current?.contains(video) && video.src === source) setPlayError('视频暂时无法播放');
    });
  }

  function seek(time: number) {
    const video = stage.current?.querySelector('video');
    if (!video || !playback.duration) return;
    clearPreparation();
    video.currentTime = time;
    setPlayback(previous => ({ ...previous, time }));
  }

  function changeVolume(volume?: number) {
    const video = stage.current?.querySelector('video');
    if (!video) return;
    if (volume === undefined) {
      if (video.volume === 0) video.volume = 1;
      else video.muted = !video.muted;
    } else {
      video.volume = volume;
      video.muted = false;
    }
  }

  // 退出全屏即停止播放，避免退回到页面后视频继续出声。
  function closeFull() {
    stage.current?.querySelector('video')?.pause();
    setFull(false);
  }
  const muted = playback.muted || playback.volume === 0;
  const volume = muted ? 0 : playback.volume;
  const fullscreenLabel = full ? '退出全屏' : '全屏查看';
  return <FullscreenSurface full={full} onClose={closeFull} label={title}
    className={'video-preview' + (playbackBar ? ' video-preview-with-bar' : '') + (full ? ' is-fullscreen' : '')}>
    <div className="video-preview-stage" ref={stage} tabIndex={playbackBar && playback.ready ? 0 : undefined} aria-label={playbackBar ? '视频画面' : undefined}
      onLoadStartCapture={loadStart} onLoadedMetadataCapture={prepareFirstFrame} onPlayCapture={restorePlaybackStart}
      onPauseCapture={readPlayback} onEndedCapture={readPlayback} onDurationChangeCapture={readPlayback} onErrorCapture={playbackFailed}
      onTimeUpdateCapture={readPlayback} onVolumeChangeCapture={readPlayback}
      onPointerMove={full && playback.playing ? revealControls : undefined}
      onClick={event => {
        if (playbackBar && isVideoElement(event.target)) {
          event.currentTarget.focus({ preventScroll: true });
          togglePlayback();
        }
      }}
      onKeyDown={event => {
        if (playbackBar && event.code === 'Space' && event.target === event.currentTarget) {
          event.preventDefault();
          if (!event.repeat) togglePlayback();
        }
      }}>
      {hd && <HDBadge />}
      {asset ? <MediaPreview base={base} token={token} asset={asset} controls={!playbackBar} showPlaybackFeedback={playbackBar} />
        : <video src={src} controls={!playbackBar} playsInline preload="metadata" />}
      {playError && <span className="video-preview-feedback" role="alert">{playError}</span>}
    </div>
    {playbackBar ? <div className="video-preview-controls" data-hidden={full && playback.playing && !controlsVisible}
      onPointerMove={full && playback.playing ? revealControls : undefined}>
      <IconButton size="sm" variant="ghost" label={playback.playing ? '暂停' : '播放'} disabled={!playback.ready}
        icon={<Icon name={playback.playing ? 'pause' : 'play'} size={16} />} onClick={togglePlayback} />
      <span className="video-preview-time">{displayTime(playback.time)} <span>/</span> {playback.duration ? displayTime(playback.duration) : '–:––'}</span>
      <input className="video-preview-progress" type="range" aria-label="播放进度" aria-valuetext={`${displayTime(playback.time)} / ${displayTime(playback.duration)}`}
        style={{ '--slider-fill': `${playback.duration ? playback.time / playback.duration * 100 : 0}%` } as CSSProperties}
        min={0} max={playback.duration || 1} step="any" value={playback.time} disabled={!playback.duration} onChange={event => seek(event.currentTarget.valueAsNumber)} />
      <div className="video-preview-volume">
        <IconButton size="sm" variant="ghost" label={muted ? '取消静音' : '静音'} disabled={!playback.ready}
          icon={<Icon name={muted ? 'volumeMuted' : 'volume'} size={16} />} onClick={() => changeVolume()} />
        <input type="range" aria-label="音量" aria-valuetext={`${Math.round(volume * 100)}%`}
          style={{ '--slider-fill': `${volume * 100}%` } as CSSProperties}
          min={0} max={1} step={0.05} value={volume} disabled={!playback.ready} onChange={event => changeVolume(event.currentTarget.valueAsNumber)} />
      </div>
      {!full && <IconButton size="sm" variant="ghost" label={fullscreenLabel} title={fullscreenLabel}
        icon={<Icon name="expand" size={16} />} onClick={() => setFull(true)} />}
    </div> : <div className="video-preview-tools">
      <Button type="button" className="button small secondary" onClick={() => full ? closeFull() : setFull(true)}>
        <Icon name={full ? 'x' : 'expand'} size={16} />{fullscreenLabel}
      </Button>
    </div>}
    {full && playbackBar && <IconButton className="video-preview-exit" size="sm" variant="ghost" label="退出全屏"
      icon={<Icon name="x" size={18} />} onClick={closeFull} />}
  </FullscreenSurface>;
}
