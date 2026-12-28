import { useEffect, useRef, useState } from 'react';
import { apiUrl, type Asset } from '@/api';
import Icon from '@/components/Icon';
import { Skeleton, Spinner, useDelayed } from '@/components/Loading';
import { AudioPlayer } from '@/components/ui';
import './style.css';

interface MediaPreviewProps {
  base: string;
  token: string;
  asset?: Asset;
  controls?: boolean;
  lazy?: boolean;
  releaseWhenHidden?: boolean;
  emptyIcon?: string;
  directUrl?: string;
  posterOnly?: boolean;
  showPlaybackFeedback?: boolean;
}

export default function MediaPreview({
  base, token, asset, controls = false, lazy = false, emptyIcon = 'video', directUrl,
  posterOnly = false, showPlaybackFeedback = false, releaseWhenHidden = false,
}: MediaPreviewProps) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(!lazy);
  const [hasFrame, setHasFrame] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const poster = posterOnly && asset?.kind === 'video' && asset.has_poster;
  const keepThumbnail = !releaseWhenHidden && Boolean(poster || asset?.kind === 'image');
  const sourceUrl = poster ? undefined : directUrl || asset?.url;
  const playback = showPlaybackFeedback && asset?.kind === 'video' && !poster;
  const canLoad = Boolean(sourceUrl || asset?.id && token);
  const waiting = useDelayed(canLoad && visible && !failed && (playback ? !hasFrame : !url));

  useEffect(() => {
    if (!lazy || !host.current) return;
    const observer = new IntersectionObserver(entries => {
      const intersects = entries.some(entry => entry.isIntersecting);
      if (!keepThumbnail || intersects) setVisible(intersects);
      if (keepThumbnail && intersects) observer.disconnect();
    }, { rootMargin: '80px' });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, [lazy, keepThumbnail]);

  useEffect(() => {
    setUrl('');
    setFailed(false);
    setHasFrame(false);
    if (sourceUrl) {
      setUrl(sourceUrl);
      return;
    }
    if (!asset?.id || !token || !visible) return;
    const abort = new AbortController();
    let live = true;
    let objectUrl = '';
    const path = `/assets/${encodeURIComponent(asset.id)}/${poster ? 'poster' : 'content'}`;
    void fetch(apiUrl(base, path), { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal })
      .then(response => {
        if (!response.ok) throw Error();
        return response.blob();
      })
      .then(blob => {
        if (!live) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (live && !abort.signal.aborted) setFailed(true);
      });
    return () => {
      live = false;
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [base, token, asset?.id, visible, sourceUrl, poster]);

  const mediaClass = 'media-preview media-' + (asset?.kind || 'empty');
  if (playback) {
    const unavailable = failed || !canLoad;
    const showFrame = (video: HTMLVideoElement) => {
      if (video.videoWidth > 0 && video.videoHeight > 0) setHasFrame(true);
      else setFailed(true);
    };
    return <div ref={host} className={mediaClass + ' media-playback'}>
      {url && !failed && <video src={url} controls={controls} preload="auto" playsInline
        onLoadedData={event => showFrame(event.currentTarget)} onCanPlay={event => showFrame(event.currentTarget)}
        onError={() => setFailed(true)} />}
      {(!hasFrame || unavailable) && <div className="media-playback-cover">
        {asset.has_poster && <MediaPreview base={base} token={token} asset={asset} posterOnly />}
        <div className="media-playback-status" role={unavailable ? 'alert' : 'status'}>
          {waiting && !unavailable && <Spinner size={18} />}
          {unavailable ? '视频预览暂不可用' : '正在加载视频'}
        </div>
      </div>}
    </div>;
  }

  return <div ref={host} className={mediaClass}>
    {!url ? <div className="media-empty">
      {waiting ? <Skeleton shape="asset" /> : <Icon name={asset?.kind === 'audio' ? 'mic' : emptyIcon} size={24} />}
      <span>{failed ? '预览暂不可用' : asset ? '' : '暂无素材'}</span>
    </div> : poster || asset?.kind === 'image' ? <img src={url} alt={asset?.name} loading="lazy" />
      : asset?.kind === 'audio' ? <AudioPlayer url={url} name={asset.name || '音频'} duration={asset.duration} />
        : <video src={url} controls={controls} preload="metadata" playsInline />}
  </div>;
}
