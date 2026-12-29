// 在独立源监视器内播放和标记当前素材，时间线与节目播放器由工作台管理。
import { useLayoutEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Button, Icon, IconButton, Input } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { LocalAsset } from '@/native';
import {
  sourceFrames,
  type SourceSelection,
} from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import { useSourcePlayback } from '@/pages/smartEdit/components/SourceMonitor/hooks/useSourcePlayback';
import {
  readSourceStill,
  sourceMonitorMedia,
  type MonitorSource,
} from '@/pages/smartEdit/components/SourceMonitor/lib/nativeMedia';
import './style.css';

export type SourceMonitorProps = {
  asset: LocalAsset;
  workspaceId: string;
  fps: number;
  selection: SourceSelection;
  locked: boolean;
  onSeek: (frame: number) => void;
  onMark: (point: 'i' | 'o' | 'clear') => void;
  onClose: () => void;
  onPlay: () => void;
  paused?: boolean;
};

type LoadedMonitorProps = Omit<SourceMonitorProps, 'workspaceId'> & { source: MonitorSource; frames: number };

export default function SourceMonitor(props: SourceMonitorProps) {
  const { asset, workspaceId, selection, fps, onClose } = props;
  const assetId = !asset.missing && asset.asset_id === selection.assetId ? asset.asset_id : undefined;
  const source = useMemo(
    () => (assetId ? sourceMonitorMedia(workspaceId, assetId, asset.kind) : undefined),
    [assetId, workspaceId, asset.kind]
  );
  const frames = Number.isSafeInteger(fps) && fps > 0 ? sourceFrames(asset, fps) : 0;
  return (
    <section className="source-monitor" aria-label="源监视器" data-editor-shortcuts="off">
      <header className="source-monitor-header">
        <span>源监视器</span>
        <strong title={asset.name}>{asset.name}</strong>
        <IconButton
          label="关闭源监视器"
          icon={<Icon name="x" />}
          size="sm"
          variant="ghost"
          onClick={onClose}
        />
      </header>
      {source && frames ? (
        <LoadedMonitor
          key={JSON.stringify([workspaceId, assetId, asset.kind, selection.slot, fps, frames])}
          {...props}
          source={source}
          frames={frames}
        />
      ) : (
        <div className="source-monitor-picture" role="status">
          {asset.missing || !assetId
            ? '素材离线，请重新连接或导入。'
            : '源素材无法播放，请在桌面端打开受支持的本地素材。'}
        </div>
      )}
    </section>
  );
}

function LoadedMonitor({
  asset,
  fps,
  frames,
  selection,
  source,
  locked,
  paused = false,
  onSeek,
  onMark,
  onPlay,
  onClose,
}: LoadedMonitorProps) {
  const { start, end } = selection;
  const range =
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end <= frames && start < end
      ? { start, end }
      : { start: 0, end: frames };
  const frame = Number.isSafeInteger(selection.frame)
    ? Math.max(0, Math.min(frames - 1, selection.frame))
    : 0;
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [imageUrl, setImageUrl] = useState<string>();
  const [muted, setMuted] = useState(false);
  const ready = status === 'ready';
  const unavailable = status === 'unavailable';
  const disabled = !ready || locked;
  const hasSound = source.kind === 'audio' || (source.kind === 'video' && asset.has_audio !== false);
  const playback = useSourcePlayback({
    url: source.kind === 'image' ? undefined : source.url,
    fps,
    frames,
    frame,
    range,
    locked,
    paused,
    ready,
    onSeek,
    onPlay,
  });

  useLayoutEffect(() => {
    if (source.kind !== 'image' || unavailable) return;
    const abort = new AbortController();
    let url: string | undefined;
    // 等当前提交完成。已换片或 StrictMode 回收的实例不发起读取。
    void Promise.resolve()
      .then(async () => {
        if (abort.signal.aborted) return;
        const blob = await readSourceStill(source, abort.signal);
        if (!blob || abort.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setImageUrl(url);
      })
      .catch(() => {
        if (!abort.signal.aborted) setStatus('unavailable');
      });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, unavailable]);

  function mark(point: 'i' | 'o' | 'clear') {
    if (disabled) return;
    playback.pause();
    onMark(point);
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.currentTarget.ownerDocument.querySelector(
        'dialog[open], [role="dialog"], [role="alertdialog"], [data-popup-layer]'
      )
    )
      return;
    const key = event.key.toLowerCase();
    if (key === 'escape') {
      if (event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      playback.pause();
      onClose();
    } else if (!disabled && (key === 'i' || key === 'o')) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) mark(key);
    } else if (!disabled && (key === 'arrowleft' || key === 'arrowright')) {
      event.preventDefault();
      event.stopPropagation();
      playback.seek(frame + (key === 'arrowright' ? 1 : -1));
    }
  }

  const mediaProps = {
    ref: playback.attachMedia,
    preload: 'metadata',
    muted,
    onLoadedMetadata: () => {
      playback.syncMediaFrame();
      setStatus('ready');
    },
    onTimeUpdate: playback.observeMedia,
    onPause: playback.finish,
    onEnded: playback.finish,
    onError: () => setStatus('unavailable'),
    'aria-label': asset.name,
  };
  const { transport } = playback;
  const playingSource = transport?.mode === 'source';
  const playingRange = transport?.mode === 'range';

  return (
    <>
      <div className="source-monitor-picture" aria-busy={status === 'loading'}>
        {!unavailable &&
          (source.kind === 'video' ? (
            <video {...mediaProps} playsInline disablePictureInPicture disableRemotePlayback />
          ) : source.kind === 'audio' ? (
            <>
              <audio {...mediaProps} />
              {ready && (
                <div className="source-monitor-status">
                  <Icon name="volume" size={26} />
                  原声预览
                </div>
              )}
            </>
          ) : (
            imageUrl && (
              <img
                src={imageUrl}
                alt={asset.name}
                draggable={false}
                onLoad={() => setStatus('ready')}
                onError={() => setStatus('unavailable')}
              />
            )
          ))}
        {!ready && (
          <div className="source-monitor-status" role="status">
            {status === 'loading'
              ? '正在读取源素材…'
              : source.kind === 'image'
                ? '静图无法读取。请检查文件，静图最大 16 MiB。'
                : '源素材无法播放。请检查文件，或转为兼容格式后导入。'}
          </div>
        )}
      </div>
      <div className="source-monitor-controls" onKeyDown={keyDown}>
        <div className="source-monitor-scrub">
          <Input
            type="range"
            aria-label="源素材位置"
            aria-valuetext={frameTime(frame, fps)}
            min={0}
            max={frames - 1}
            step={1}
            value={frame}
            disabled={disabled || frames === 1}
            onChange={(event) => playback.seek(event.currentTarget.valueAsNumber)}
            style={
              {
                '--source-start': (range.start / frames) * 100 + '%',
                '--source-end': (range.end / frames) * 100 + '%',
              } as CSSProperties
            }
          />
          <time aria-label="源素材时码">{frameTime(frame, fps)}</time>
        </div>
        <div className="source-monitor-buttons">
          <IconButton
            label="上一帧"
            icon={<Icon name="frameLeft" size={16} />}
            size="sm"
            disabled={disabled || frame === 0}
            onClick={() => playback.seek(frame - 1)}
          />
          <IconButton
            label={playingSource ? (transport.waiting ? '取消播放源素材' : '暂停源素材') : '播放源素材'}
            icon={<Icon name={playingSource ? 'pause' : 'play'} size={16} />}
            size="sm"
            variant="primary"
            disabled={disabled}
            onClick={() => playback.toggle('source')}
          />
          <IconButton
            label="下一帧"
            icon={<Icon name="frameRight" size={16} />}
            size="sm"
            disabled={disabled || frame === frames - 1}
            onClick={() => playback.seek(frame + 1)}
          />
          <Button
            size="sm"
            disabled={disabled}
            label={playingRange ? (transport.waiting ? '取消播放选段' : '暂停选段') : '播放选段'}
            onClick={() => playback.toggle('range')}
          />
          {hasSound && (
            <IconButton
              label={muted ? '恢复原声' : '静音原声'}
              icon={<Icon name={muted ? 'volumeMuted' : 'volume'} size={16} />}
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => setMuted(!muted)}
            />
          )}
        </div>
        <div className="source-monitor-buttons" role="group" aria-label="入出点">
          <Button
            size="sm"
            aria-label="设置入点 I"
            aria-keyshortcuts="I"
            disabled={disabled}
            onClick={() => mark('i')}
          >
            <kbd>I</kbd>
            <time>{frameTime(range.start, fps)}</time>
          </Button>
          <Button
            size="sm"
            aria-label="设置出点 O"
            aria-keyshortcuts="O"
            title="出点包含当前帧"
            disabled={disabled}
            onClick={() => mark('o')}
          >
            <kbd>O</kbd>
            <time>{frameTime(range.end - 1, fps)}</time>
          </Button>
          <IconButton
            label="重置为整段"
            size="sm"
            variant="ghost"
            icon={<Icon name="refresh" size={16} />}
            disabled={disabled || (range.start === 0 && range.end === frames)}
            onClick={() => mark('clear')}
          />
        </div>
        {transport?.waiting && (
          <p className="source-monitor-play-error" role="status">
            正在等待节目暂停…
          </p>
        )}
        {playback.playError && ready && (
          <p className="source-monitor-play-error" role="status">
            播放未能开始，请再次点击播放。
          </p>
        )}
      </div>
    </>
  );
}
