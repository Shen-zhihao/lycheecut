// 复用时间线可见区提取队列，只把已解码的工程缩略图送给中央预览。
import { memo, useLayoutEffect, useState } from 'react';
import { Icon } from '@/components/ui';
import { isDesktop, type LocalAsset } from '@/native';
import MediaVisuals from '@/pages/smartEdit/components/MediaVisuals';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import {
  samplePreview,
  thumbnailWindow,
  type ThumbnailWindow,
  type SourceCursor,
  type SourcePreview,
} from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';

type Samples = ThumbnailWindow & { images: string[] };

type ThumbnailProps = {
  fps: number;
  asset: LocalAsset;
  slot: string;
  cursor?: SourceCursor;
  paused: boolean;
  onPreview: (frame?: SourcePreview) => void;
};

function SourceThumbnail({ fps, asset, slot, cursor, paused, onPreview }: ThumbnailProps) {
  const missing = !availableMedia(asset);
  const audio = asset.kind === 'audio';
  const image = asset.kind === 'image';
  const item = { id: slot, name: asset.name, asset, start: 0 };
  const duration = asset.duration ?? 0;
  const end = image ? 1 : audio ? duration : Math.min(0.5, duration);
  const enabled = isDesktop && !missing && end > 0 && end <= 3600;
  const parts = Math.ceil(end / 600);
  const [poster, setPoster] = useState<string>();
  const [overview, setOverview] = useState<Samples>();
  const [detail, setDetail] = useState<Samples>();
  const active = enabled && cursor && !paused && !audio ? cursor : undefined;
  const broad =
    active && overview ? samplePreview(overview, overview.images, active.frame, asset.name, fps) : undefined;
  const fine =
    active && detail ? samplePreview(detail, detail.images, active.frame, asset.name, fps) : undefined;
  // 先用同块缩略图即时滑看，停下后由 MediaVisuals 自带的延迟提取半秒内的逐帧图。
  const precise = Boolean(active?.precise || broad);
  const strip = active && !image && !fine ? thumbnailWindow(asset, active.frame, precise, fps) : undefined;
  const sample = fine ?? broad;
  const url = image ? poster : sample?.url;
  const time = image ? 0 : sample?.time;

  useLayoutEffect(() => {
    if (!active || !url || time === undefined) return;
    onPreview({ url, name: asset.name, time });
    return () => onPreview();
  }, [asset.name, Boolean(active), url, time, onPreview]);

  return (
    <div className="media-library-visual" data-kind={asset.kind}>
      <Icon name={missing ? 'alert' : audio ? 'volume' : image ? 'file' : 'film'} size={22} />
      {enabled && (
        <div
          className="media-library-poster"
          onLoadCapture={(event) => {
            if (!image || !(event.target instanceof HTMLImageElement)) return;
            const preview = samplePreview(
              thumbnailWindow(asset, 0, false),
              [event.target.src],
              0,
              asset.name
            );
            if (preview) setPoster(preview.url);
          }}
        >
          {Array.from({ length: parts }, (_, index) => {
            const from = (end * index) / parts;
            const until = (end * (index + 1)) / parts;
            return (
              <MediaVisuals
                key={index}
                item={{ ...item, offset: from, end: until - from }}
                start={0}
                end={until - from}
                px={80}
                kind={audio ? 'audio' : 'video'}
                enabled
                paused={paused}
              />
            );
          })}
        </div>
      )}
      {strip && (
        <div
          className="media-library-samples"
          key={[strip.start, strip.end, strip.count].join('/')}
          onLoadCapture={(event) => {
            // MediaVisuals 一次渲染完整的一组图片。只接收当前分段的首次加载，不另发媒体请求。
            const images = event.currentTarget.querySelectorAll('img');
            if (event.target !== images[0] || images.length !== strip.count) return;
            const samples = { ...strip, images: Array.from(images, (image) => image.src) };
            if (precise) setDetail(samples);
            else setOverview(samples);
          }}
        >
          <MediaVisuals
            item={{ ...item, end: strip.end - strip.start, offset: strip.start, selected: true }}
            kind="video"
            start={0}
            end={strip.end - strip.start}
            px={((strip.count - 0.5) * 96) / (strip.end - strip.start)}
            enabled
          />
        </div>
      )}
      {sample && <img className="media-library-frame" draggable={false} src={sample.url} alt="" />}
    </div>
  );
}

export default memo(SourceThumbnail);
