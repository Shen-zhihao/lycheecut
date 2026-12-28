// 按时间轴可见范围提取缩略图和波形，播放或定位时保留已有画面并暂停新提取。
import { Button } from '@/components/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isDesktop } from '@/native';
import type { StemPart } from '@/domain/timeline';
import { clipTimeProjection } from '@/domain/multitrack';
import { projectMediaWindow, type TrackItem, type TrackRow } from '@/pages/smartEdit/lib/timelineRows';
import { waveformPath } from '@/pages/smartEdit/components/MediaVisuals/lib/waveform';
import './style.css';

interface VisualResult {
  mode: 'thumbnails' | 'waveform' | 'peak' | 'scenes';
  images?: string[];
  peaks?: number[];
  sceneFrames?: number[];
}
interface VisualRequest {
  asset_id: string;
  kind: string;
  mode: VisualResult['mode'];
  stem?: StemPart;
  poster?: boolean;
  start: number;
  end: number;
  count: number;
}
interface Work {
  id: string;
  priority: boolean;
  request: VisualRequest;
  signal: AbortSignal;
  resolve: (r: VisualResult) => void;
  reject: (e: unknown) => void;
}
const waiting: Work[] = [],
  cache = new Map<string, VisualResult>();
let active: Work | null = null;
const cancelled = () => new DOMException('素材预览已取消', 'AbortError');
async function drain() {
  if (active) return;
  const first = waiting.findIndex((item) => item.priority);
  const work = first < 0 ? waiting.shift() : waiting.splice(first, 1)[0];
  if (!work) return;
  if (work.signal.aborted) {
    work.reject(cancelled());
    void drain();
    return;
  }
  active = work;
  const abort = () => {
    void invoke('cancel_media_visuals', { id: work.id }).catch(() => {});
  };
  work.signal.addEventListener('abort', abort, { once: true });
  try {
    const result = await invoke<VisualResult>('media_visuals', { request: { ...work.request, id: work.id } });
    if (work.signal.aborted) throw cancelled();
    work.resolve(result);
  } catch (error) {
    work.reject(error);
  } finally {
    work.signal.removeEventListener('abort', abort);
    active = null;
    void drain();
  }
}
export function load(request: VisualRequest, signal: AbortSignal, priority: boolean) {
  const key = JSON.stringify(request),
    cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  return new Promise<VisualResult>((resolve, reject) => {
    waiting.push({
      id: crypto.randomUUID(),
      request,
      priority,
      signal,
      reject,
      resolve: (result) => {
        cache.set(key, result);
        while (cache.size > 24) cache.delete(cache.keys().next().value!);
        resolve(result);
      },
    });
    void drain();
  });
}
export default function MediaVisuals({
  item,
  kind,
  start,
  end,
  px,
  enabled,
  compact = false,
  poster = false,
  paused = false,
  playhead,
}: {
  item: TrackItem;
  kind: TrackRow['kind'];
  start: number;
  end: number;
  px: number;
  enabled: boolean;
  compact?: boolean;
  poster?: boolean;
  paused?: boolean;
  playhead?: number;
}) {
  const {
    asset,
    clip,
    originalAudio,
    originalStart,
    offset,
    timeMap,
    start: itemStart,
    end: itemEnd,
    id,
    name,
  } = item;
  const mode = kind === 'audio' ? 'waveform' : 'thumbnails';
  const element = useRef<HTMLDivElement>(null),
    [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = element.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      root: el.closest('.editor-time-scroll'),
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [Boolean(asset), end <= start, kind]);
  // 播放头和选中态变化会重建行对象，只有媒体区间或时钟变化才需要重新投影。
  const projection = useMemo(
    () =>
      projectMediaWindow(
        { id, name, start: itemStart, end: itemEnd, asset, clip, originalStart, offset, timeMap },
        kind,
        start,
        end,
        clip && clipTimeProjection(clip)
      ),
    [id, name, itemStart, itemEnd, asset, clip, originalStart, offset, timeMap, kind, start, end]
  );
  const { from, until, left, span, fixed, reverse, outputAt } = projection;
  const count =
    mode === 'waveform'
      ? Math.min(512, Math.max(1, Math.floor((until - from) * 2000)))
      : poster || (fixed && asset?.kind !== 'image')
        ? 1
        : Math.min(16, Math.max(1, Math.ceil(((end - start) * px) / 96)));
  const [loaded, setLoaded] = useState<{ key: string; result: VisualResult }>(),
    [error, setError] = useState(false),
    [retry, setRetry] = useState(0);
  const priority = Boolean(
    item.selected || (playhead !== undefined && playhead >= start - 0.25 && playhead < end + 0.25)
  );
  const stem = mode === 'waveform' ? clip?.stem : undefined;
  const key = JSON.stringify([asset?.asset_id, asset?.kind, mode, from, until, count, stem, poster]);
  const result = enabled && !asset?.missing && loaded?.key === key ? loaded.result : undefined;
  useEffect(() => {
    if (paused || result) return;
    setError(false);
    if (
      !enabled ||
      !visible ||
      !isDesktop ||
      !asset?.asset_id ||
      asset.missing ||
      until <= from ||
      end <= start ||
      !['audio', 'video'].includes(kind) ||
      (mode === 'thumbnails' && asset.kind === 'audio') ||
      (mode === 'waveform' && (asset.kind === 'image' || (asset.kind === 'video' && !asset.has_audio)))
    )
      return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void load(
        {
          asset_id: asset.asset_id!,
          kind: asset.kind,
          mode,
          ...(stem && { stem }),
          ...(poster && { poster }),
          start: from,
          end: until,
          count,
        },
        controller.signal,
        priority
      )
        .then((r) => {
          if (!controller.signal.aborted) setLoaded({ key, result: r });
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    key,
    stem,
    poster,
    result,
    paused,
    priority,
    enabled,
    visible,
    asset?.asset_id,
    asset?.missing,
    asset?.kind,
    asset?.has_audio,
    mode,
    from,
    until,
    count,
    kind,
    retry,
    end <= start,
  ]);
  const peaks = result?.peaks;
  const width = Math.max(1, span * px);
  const waveform = useMemo(() => {
    if (!peaks?.length) return '';
    if (clip) return waveformPath(peaks, projection, { clip, originalAudio, timeMap }, width);
    // 素材库和源预览没有工程片段，沿用其原始样本与排版。
    return peaks
      .map((peak, index) => {
        const source = from + ((until - from) * (index + 0.5)) / peaks.length;
        const x = ((outputAt(source) - left) * peaks.length) / span;
        const gain = originalAudio && timeMap ? timeMap.at(projection.timelineAt(source)).gain : 1;
        const height = Math.max(0.1, Math.min(1, peak * gain) * 14);
        return `M${x} ${15 - height}v${height * 2}`;
      })
      .join(' ');
  }, [peaks, projection, clip, originalAudio, timeMap, width, from, until, left, span, outputAt]);
  if (!asset || end <= start || !['video', 'audio'].includes(kind)) return null;
  // 简览的每一片已按时间靠左定位，内部只补上素材缺失或裁剪造成的偏移。
  const style =
    compact && !poster
      ? {
          left: ((left - start) / (end - start)) * 100 + '%',
          width: Math.min(1, span / (end - start)) * 100 + '%',
        }
      : { left: (left - item.start) * px, width };
  return (
    <div className="clip-visuals" ref={element} style={style}>
      {result?.images ? (
        <div
          className="clip-thumbnails"
          data-reverse={reverse || undefined}
          style={{ flexDirection: reverse ? 'row-reverse' : 'row' }}
        >
          {result.images.map((image, i, images) => (
            <img
              key={i}
              style={{
                width: fixed
                  ? 100 / images.length + '%'
                  : (Math.abs(
                      outputAt(from + ((until - from) * (i + 1)) / images.length) -
                        outputAt(from + ((until - from) * i) / images.length)
                    ) /
                      span) *
                      100 +
                    '%',
                flex: 'none',
              }}
              src={image}
              alt=""
              draggable={false}
            />
          ))}
        </div>
      ) : peaks?.length && clip ? (
        <svg
          className="clip-waveform"
          viewBox={`0 -100 ${width} 200`}
          preserveAspectRatio="none"
          role="img"
          aria-label="素材真实音频波形"
        >
          {waveform && <path d={waveform} fill="currentColor" />}
          <line
            x1="0"
            x2={width}
            y1="0"
            y2="0"
            stroke="var(--ed-clip-stroke)"
            opacity=".55"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : peaks?.length ? (
        <svg viewBox={`0 0 ${peaks.length} 30`} preserveAspectRatio="none" aria-label="素材真实音频波形">
          <path d={waveform} fill="none" stroke="currentColor" strokeWidth="1" />
        </svg>
      ) : (
        <span className="visual-status">
          {compact ? null : error ? (
            <Button
              variant="bare"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setRetry((v) => v + 1);
              }}
            >
              提取失败 · 重试
            </Button>
          ) : enabled && isDesktop && !paused ? (
            '读取素材…'
          ) : (
            ''
          )}
        </span>
      )}
    </div>
  );
}
