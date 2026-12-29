// 当前节目监视器的局部预渲染与缓存回执；离开当前预览后不再接收旧消息。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FrameRange } from '@/domain/multitrack';
import type { TimelineFps } from '@/domain/timeline';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import type { TimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

const maxWarmSeconds = 60;

function record(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw);
}
function frame(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function cacheStatus(raw: unknown, fps: TimelineFps, total: number) {
  if (!record(raw) || typeof raw.supported !== 'boolean') return;
  if (!raw.supported) return { supported: false, ranges: [] as FrameRange[] };
  if (raw.fps !== fps || raw.total !== total || !Array.isArray(raw.ranges) || raw.ranges.length > total)
    return;
  const ranges: FrameRange[] = [];
  for (const range of raw.ranges as unknown[]) {
    if (
      !record(range) ||
      !frame(range.start) ||
      !frame(range.end) ||
      range.start >= range.end ||
      range.end > total
    )
      return;
    const last = ranges.at(-1);
    if (last && last.end > range.start) return;
    if (last && last.end === range.start) last.end = range.end;
    else ranges.push({ start: range.start, end: range.end });
  }
  return { supported: true, ranges };
}

type Receipt = ReturnType<typeof cacheStatus>;
type CacheRequest = { url: string; id: string } & (
  { action: 'status' } | { action: 'warm'; range: FrameRange }
);

export function usePreviewCache({
  url,
  playback,
  map,
  fps,
  inFrame,
  outFrame,
  blocked,
}: {
  url: string;
  playback: EditorPlayback;
  map: TimeMap;
  fps: TimelineFps;
  inFrame?: number;
  outFrame?: number;
  blocked: boolean;
}) {
  const [idle, setIdle] = useState(false);
  const [current, setCurrent] = useState<{ url: string; receipt: Receipt }>();
  const [active, setActive] = useState<{ url: string; range: FrameRange; count: number }>();
  const [message, setMessage] = useState<{ url: string; text: string }>();
  const request = useRef<CacheRequest | undefined>(undefined);
  const attempted = useRef('');
  const total = Math.round(playback.state.duration * fps);
  const iframe = playback.iframe;
  const range = useMemo(() => {
    if (inFrame === undefined || outFrame === undefined || total < 1) return;
    const start = Math.max(0, Math.round(map.toOutput(inFrame / fps) * fps));
    const end = Math.min(total, Math.round(map.toOutput(outFrame / fps) * fps));
    if (start >= end) return;
    return { start, end };
  }, [inFrame, outFrame, fps, total, map]);
  const receipt = current?.url === url ? current.receipt : undefined;
  const warming = active?.url === url ? active : undefined;
  const problem = !range
    ? '先在时间线设置入点和出点。'
    : range.end - range.start > maxWarmSeconds * fps
      ? '单次预渲染最多 60 秒，请缩短选区。'
      : '';
  const possible = Boolean(url && playback.state.ready && total > 0);
  const canWarm = possible && receipt?.supported === true && !blocked && !playback.state.playing && !problem;
  const post = useCallback(
    (value: object) => {
      if (!url || !iframe.current?.contentWindow) return false;
      iframe.current.contentWindow.postMessage(
        { type: 'likeai-preview-cache-request', ...value },
        new URL(url).origin
      );
      return true;
    },
    [iframe, url]
  );
  const status = useCallback(() => {
    if (!possible || request.current?.action === 'warm') return;
    const id = crypto.randomUUID();
    if (post({ id, action: 'status' })) request.current = { id, url, action: 'status' };
  }, [possible, post, url]);
  useEffect(() => {
    if (!url) return;
    const origin = new URL(url).origin;
    const owner = iframe.current?.ownerDocument.defaultView ?? window;
    const receive = (event: MessageEvent<unknown>) => {
      if (
        event.source !== iframe.current?.contentWindow ||
        event.origin !== origin ||
        !record(event.data) ||
        event.data.type !== 'likeai-preview-cache-reply' ||
        request.current?.url !== url ||
        event.data.id !== request.current.id
      )
        return;
      const pending = request.current;
      const { action } = pending;
      if (action === 'warm' && event.data.state === 'progress' && frame(event.data.done)) {
        const done = event.data.done;
        setActive((old) =>
          old?.url === url ? { ...old, count: Math.min(old.range.end - old.range.start, done) } : old
        );
        return;
      }
      request.current = undefined;
      const result = cacheStatus(event.data.result, fps, total);
      if (result) setCurrent({ url, receipt: result });
      else if (action === 'status') setMessage({ url, text: '无法读取缓存状态，请重新加载节目预览。' });
      if (action === 'warm') {
        setActive(undefined);
        setMessage({
          url,
          text: result?.supported
            ? result.ranges.some(({ start, end }) => start <= pending.range.start && end >= pending.range.end)
              ? '所选区间已预渲染。'
              : '未保留完整选区缓存，请查看时间标尺。'
            : event.data.code === 'busy'
              ? '预览正在读取画面，请暂停或等待定位完成后再试。'
              : event.data.code === 'interrupted'
                ? '定位或切换预览后，本次预渲染已停止。'
                : '预渲染未完成，原工程保持不变。',
        });
        if (!result) status();
      }
    };
    owner.addEventListener('message', receive);
    return () => owner.removeEventListener('message', receive);
  }, [iframe, url, fps, total, status]);
  useEffect(() => {
    if (!possible) return;
    status();
    if (!playback.state.playing) return;
    const timer = window.setInterval(status, 1500);
    return () => window.clearInterval(timer);
  }, [possible, status, playback.state.loadedUrl, playback.state.playing]);
  useEffect(
    () => () => {
      if (request.current?.url !== url) return;
      if (request.current.action === 'warm') post({ id: request.current.id, action: 'cancel' });
      request.current = undefined;
    },
    [post, url]
  );
  const cancel = useCallback(() => {
    const running = request.current;
    if (running?.url !== url || running.action !== 'warm') return;
    post({ id: running.id, action: 'cancel' });
    request.current = undefined;
    setActive(undefined);
    setMessage({ url, text: '已取消预渲染。' });
    status();
  }, [post, status, url]);
  const warm = useCallback(() => {
    if (!canWarm || !range || request.current?.action === 'warm') return;
    const id = crypto.randomUUID();
    if (!post({ id, action: 'warm', start: range.start, end: range.end })) return;
    request.current = { id, url, action: 'warm', range };
    setActive({ url, range, count: 0 });
    setMessage(undefined);
  }, [canWarm, post, url, range]);
  useEffect(() => {
    if (warming && (!canWarm || range?.start !== warming.range.start || range.end !== warming.range.end))
      cancel();
  }, [canWarm, range, warming, cancel]);
  useEffect(() => {
    if (!idle || !canWarm || !range) return;
    const key = url + ':' + range.start + ':' + range.end;
    if (key === attempted.current) return;
    const timer = window.setTimeout(() => {
      attempted.current = key;
      warm();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [idle, canWarm, range, warm, url]);
  return {
    shown: possible,
    supported: receipt?.supported,
    ranges: receipt?.ranges ?? [],
    canWarm,
    progress: warming
      ? Math.floor((warming.count / (warming.range.end - warming.range.start)) * 100)
      : undefined,
    help: problem,
    message: message?.url === url ? message.text : '',
    idle,
    setIdle,
    warm,
    cancel,
  };
}

export type PreviewCache = ReturnType<typeof usePreviewCache>;
