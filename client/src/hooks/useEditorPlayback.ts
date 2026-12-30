// 管理预览窗口与时间轴的位置，按版本和定位序号接收画面回执。
import type { Editing } from '../../../packages/renderer/runtime/editing';
import type { TimeMap } from '../../../packages/renderer/runtime/automation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaceDocument } from './useWorkspaceDocument';

interface PreviewCaptions {
  captions: Editing['captions'];
  caption_tracks?: Editing['caption_tracks'];
  caption_primary_enabled?: boolean;
  style: Editing['caption_style'];
  enabled: boolean;
}

export interface PlaybackState {
  looping: boolean;
  ready: boolean;
  loadedUrl: string;
  frame: number;
  sourceTime: number;
  target: number | null;
  playing: boolean;
  duration: number;
  fps: number;
  error: string;
}
const initialPlayback: PlaybackState = {
  looping: false,
  ready: false,
  loadedUrl: '',
  frame: 0,
  sourceTime: 0,
  target: null,
  playing: false,
  duration: 0,
  fps: 30,
  error: '',
};
export function useEditorPlayback(
  url: string,
  templateId: string,
  params: string,
  scope = templateId,
  guides = false,
  timing?: TimeMap,
  multitrack = false,
  captions?: PreviewCaptions,
  projectFps = 30
) {
  const ownerWindow = useWorkspaceDocument().defaultView ?? window;
  const timingRef = useRef(timing);
  timingRef.current = timing;
  const iframe = useRef<HTMLIFrameElement>(null),
    latest = useRef(params);
  latest.current = params;
  const guideValue = useRef(guides);
  guideValue.current = guides;
  const [state, setState] = useState(initialPlayback);
  const [sourceSelection, setSourceSelection] = useState({ revision: 0, sourceTime: 0, active: false });
  useEffect(() => setSourceSelection((old) => ({ ...old, active: false })), [scope]);
  const position = useRef({ scope, seconds: 0 });
  const resume = useRef<number | null>(null);
  const previewId = useMemo(
    () => (multitrack && url ? crypto.randomUUID() : undefined),
    [multitrack, url, scope]
  );
  const seekId = useRef(0);
  const manualAction = useRef(0);
  const captionVersion = useRef(0);
  const acknowledged = useRef(0);
  const captionRequest = useRef<{ data: PreviewCaptions; previewId: string; version: number } | undefined>(
    undefined
  );
  const [painted, setPainted] = useState<typeof captionRequest.current>();
  const [captionError, setCaptionError] = useState(false);
  const origin = url ? new URL(url).origin : '';
  const post = useCallback(
    (value: object) => {
      if (origin)
        iframe.current?.contentWindow?.postMessage(
          previewId ? { ...value, previewId, seekId: seekId.current } : value,
          origin
        );
    },
    [origin, previewId]
  );
  const sync = useCallback(() => {
    post({ type: 'likeai-preview-command', action: 'connect' });
    if (multitrack) return;
    post({ type: 'likeai-template-params', templateId, params: JSON.parse(latest.current) });
    post({ type: 'likeai-preview-command', action: 'guides', enabled: guideValue.current });
  }, [post, templateId, multitrack]);
  useEffect(() => {
    if (!multitrack) post({ type: 'likeai-preview-command', action: 'guides', enabled: guides });
  }, [guides, post, multitrack]);
  useLayoutEffect(() => {
    setCaptionError(false);
    if (!captions || !previewId || !state.ready) {
      captionRequest.current = undefined;
      return;
    }
    const request = { data: captions, previewId, version: ++captionVersion.current };
    captionRequest.current = request;
    post({ type: 'likeai-preview-command', action: 'captions', ...captions, version: request.version });
    const timer = ownerWindow.setTimeout(() => {
      if (captionRequest.current === request) {
        captionRequest.current = undefined;
        setCaptionError(true);
      }
    }, 3000);
    return () => {
      ownerWindow.clearTimeout(timer);
      captionRequest.current = undefined;
    };
  }, [captions, previewId, state.ready, post, ownerWindow]);
  useLayoutEffect(() => {
    seekId.current = 0;
    acknowledged.current = 0;
    if (position.current.scope !== scope) position.current = { scope, seconds: 0 };
    resume.current = url ? position.current.seconds : null;
    // 重建预览时保留源帧位置，防止检查器暂时把新关键帧写到片头。
    const map = timingRef.current;
    const time = position.current.seconds;
    setState(
      multitrack && map && map.duration > 0
        ? {
            ...initialPlayback,
            duration: map.duration,
            fps: projectFps,
            sourceTime: time,
            frame: Math.max(
              0,
              Math.min(Math.ceil(map.duration * projectFps) - 1, Math.round(map.toOutput(time) * projectFps))
            ),
          }
        : initialPlayback
    );
    function receive(e: MessageEvent) {
      if (e.source !== iframe.current?.contentWindow || e.origin !== origin) return;
      if (['likeai-template-ready', 'likeai-timeline-ready'].includes(e.data?.type)) sync();
      if (multitrack && (e.data?.previewId !== previewId || e.data?.seekId !== seekId.current)) return;
      if (e.data?.type === 'likeai-preview-error') {
        setState((old) => ({
          ...old,
          ready: false,
          loadedUrl: '',
          playing: false,
          target: null,
          error: '预览初始化失败，请检查素材和参数后更新预览。',
        }));
        return;
      }
      if (e.data?.type !== 'likeai-preview-state') return;
      const d = e.data;
      if (
        !Number.isSafeInteger(d.frame) ||
        d.frame < 0 ||
        !Number.isFinite(d.duration) ||
        d.duration <= 0 ||
        !Number.isFinite(d.fps) ||
        d.fps <= 0
      )
        return;
      if (
        multitrack &&
        (d.fps !== projectFps ||
          d.frame >= Math.ceil(d.duration * d.fps) ||
          (d.target !== null &&
            (!Number.isSafeInteger(d.target) || d.target < 0 || d.target >= Math.ceil(d.duration * d.fps))))
      )
        return;
      if (
        multitrack &&
        acknowledged.current > 0 &&
        (!Number.isSafeInteger(d.captionVersion) || d.captionVersion < acknowledged.current)
      )
        return;
      const request = captionRequest.current;
      if (request && request.previewId === previewId) {
        if (d.captionError === request.version) {
          captionRequest.current = undefined;
          setCaptionError(true);
        } else if (d.captionVersion === request.version) {
          captionRequest.current = undefined;
          acknowledged.current = request.version;
          setPainted(request);
        }
      }
      if (d.ready === true && resume.current !== null) {
        const frame = Math.max(
          0,
          Math.min(
            Math.ceil(d.duration * d.fps) - 1,
            Math.round((timingRef.current?.toOutput(resume.current) ?? resume.current) * d.fps)
          )
        );
        resume.current = null;
        if (frame !== d.frame) {
          if (multitrack) seekId.current++;
          post({ type: 'likeai-preview-command', action: 'seek', frame });
          return;
        }
      }
      if (d.ready === true && (!multitrack || (d.mediaReady === true && d.target === null && !d.error)))
        position.current.seconds =
          Number.isFinite(d.source_time) && d.source_time >= 0
            ? d.source_time
            : (timingRef.current?.toSource(d.frame / d.fps) ?? d.frame / d.fps);
      const loadedUrl =
        d.ready === true && d.mediaReady === true && d.target === null && d.error === '' ? url : '';
      setState({
        looping: d.looping === true,
        ready: d.ready === true,
        loadedUrl,
        frame: d.frame,
        sourceTime: position.current.seconds,
        target: Number.isSafeInteger(d.target) ? d.target : null,
        playing: d.playing === true,
        duration: d.duration,
        fps: d.fps,
        error: typeof d.error === 'string' ? d.error : '',
      });
    }
    ownerWindow.addEventListener('message', receive);
    return () => ownerWindow.removeEventListener('message', receive);
  }, [origin, url, sync, scope, post, ownerWindow, multitrack, previewId]);
  useEffect(() => {
    if (multitrack) return;
    const timer = setTimeout(
      () => post({ type: 'likeai-template-params', templateId, params: JSON.parse(params) }),
      180
    );
    return () => clearTimeout(timer);
  }, [params, post, templateId, multitrack]);
  function locating(target: number) {
    if (!multitrack) return;
    seekId.current++;
    resume.current = null;
    setState((old) => ({ ...old, target, loadedUrl: '', playing: false }));
  }
  function command(action: 'play' | 'pause' | 'seek' | 'step' | 'scrub', frame?: number) {
    manualAction.current++;
    if (!state.ready) return;
    if (action === 'play') setSourceSelection((old) => ({ ...old, active: false }));
    if (action === 'seek' || action === 'step' || action === 'scrub') {
      const target = Math.max(
        0,
        Math.min(
          Math.ceil(state.duration * state.fps) - 1,
          action === 'step' ? (state.target ?? state.frame) + (frame ?? 0) : (frame ?? state.frame)
        )
      );
      locating(target);
      if (action !== 'scrub')
        pinSource(timingRef.current?.toSource(target / state.fps) ?? target / state.fps);
    }
    post({ type: 'likeai-preview-command', action, frame });
  }
  const mediaReady = Boolean(
    url &&
    state.loadedUrl === url &&
    !captionError &&
    (!captions ||
      (painted?.data === captions &&
        painted.previewId === previewId &&
        painted.version === captionVersion.current))
  );
  function loop(frame: number, endFrame: number) {
    if (!state.ready || !mediaReady) return;
    setSourceSelection((old) => ({ ...old, active: false }));
    locating(frame);
    post({ type: 'likeai-preview-command', action: 'loop', frame, endFrame });
  }
  function pinSource(sourceTime: number) {
    if (!Number.isFinite(sourceTime)) return;
    setSourceSelection((old) =>
      old.active && Math.abs(old.sourceTime - sourceTime) < 1e-6
        ? old
        : { revision: old.revision + 1, sourceTime, active: true }
    );
  }
  function resumeAtSourceFrame(frame: number) {
    if (!multitrack || !Number.isSafeInteger(frame) || frame < 0) return;
    position.current = { scope, seconds: frame / projectFps };
    if (!state.ready) {
      const sourceTime = frame / projectFps;
      resume.current = sourceTime;
      const map = timingRef.current;
      const tick = Math.round((map?.toOutput(sourceTime) ?? sourceTime) * projectFps);
      setState((previous) => ({ ...previous, frame: tick, sourceTime }));
    }
    pinSource(frame / projectFps);
  }
  const seek = (frame: number) =>
    command('seek', Math.max(0, Math.min(Math.ceil(state.duration * state.fps) - 1, Math.round(frame))));
  const embedded = url ? new URL(url) : null;
  if (embedded) {
    if (previewId) embedded.searchParams.set('previewId', previewId);
    embedded.searchParams.set('embedded', '1');
    embedded.searchParams.set('hostControls', '1');
  }
  return {
    iframe,
    state,
    loop,
    mediaReady,
    captionError,
    manualAction,
    sourceSelection,
    pinSource,
    resumeAtSourceFrame,
    command,
    seek,
    sync,
    url: embedded?.href || '',
  };
}
export type EditorPlayback = ReturnType<typeof useEditorPlayback>;
export function frameTime(frame: number, fps: number) {
  const seconds = Math.floor(frame / fps);
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}:${String(frame % fps).padStart(2, '0')}`;
}
