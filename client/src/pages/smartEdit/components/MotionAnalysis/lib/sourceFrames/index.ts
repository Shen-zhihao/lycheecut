// 限定当前工作区可见片段的取帧范围，分析与确认共用同一份来源快照。
import { isTimelineFps, type TimelineClip } from '@/domain/timeline';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import { sourceMonitorMedia } from '@/pages/smartEdit/components/SourceMonitor/lib/nativeMedia';
import { MotionError } from '@/pages/smartEdit/components/MotionAnalysis/lib/motion';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

export function motionSource(app: EditorController, clip: TimelineClip, locked: boolean) {
  const { timeline, editorProject } = app;
  if (locked || !app.timelineActive || !timeline?.clips.includes(clip))
    return '当前片段不可编辑，请重新选择。';
  const track = timeline.tracks.find((item) => item.id === clip.track);
  if (track?.kind !== 'video' || track.hidden || track.locked || clip.disabled || clip.detachedFrom)
    return '请在可见、未锁定的视频轨选择已启用的视频片段。';
  const effects = clip.effects?.disabled ? undefined : clip.effects;
  if (
    (clip.sourceDuration !== undefined && clip.sourceDuration !== clip.duration) ||
    effects?.speedRamp !== undefined ||
    effects?.reverse ||
    effects?.freeze !== undefined ||
    (effects?.ramp && effects.ramp !== 'normal') ||
    app.editing.automation.points.some((point) => point.speed !== 1)
  )
    return '变速、倒放或定格会改变取帧位置，请恢复原速后分析。';

  const asset = app.assets[clip.asset];
  const { fps } = timeline;
  const { in: offset, duration } = clip;
  if (
    !isTimelineFps(fps) ||
    ![clip.start, offset, duration].every(Number.isSafeInteger) ||
    clip.start < 0 ||
    offset < 0 ||
    duration < 2
  )
    return '请选择至少两帧、时码有效的片段。';
  if (duration > 12 * fps) return '每次最多分析 12 秒，请先分割片段。';
  if (!availableMedia(asset) || asset.kind !== 'video' || offset + duration > sourceFrames(asset, fps))
    return '请重新关联时长完整的本地视频。';
  const { workspaceId, generation } = editorProject;
  const media = sourceMonitorMedia(workspaceId, asset.asset_id, 'video');
  const localOrigins = [
    'talkpreview://localhost',
    'http://talkpreview.localhost',
    'https://talkpreview.localhost',
  ];
  if (
    media?.kind !== 'video' ||
    !localOrigins.some((origin) => media.url === origin + '/source/' + workspaceId + '/' + asset.asset_id)
  )
    return '请在桌面端打开当前工作区支持的本地视频。';

  const { rotation, scale, fit, x, y, motion, keyframes } = effects ?? {};
  const transforms = [keyframes?.x, keyframes?.y, keyframes?.scale, keyframes?.rotation];
  const transformed =
    effects?.reframe ||
    fit === 'cover' ||
    rotation ||
    (scale ?? 100) !== 100 ||
    x ||
    y ||
    (motion && motion !== 'still') ||
    transforms.some((points) => points?.length);
  const scope =
    JSON.stringify([
      workspaceId,
      generation,
      editorProject.id,
      editorProject.revision,
      app.timelineBook.activeId,
      timeline.width,
      timeline.height,
      fps,
      clip.id,
      clip.track,
      clip.asset,
      clip.start,
      offset,
      duration,
      asset.asset_id,
      asset.duration,
      rotation,
      scale,
      fit,
      x,
      y,
      motion,
      transforms,
    ]) + app.editorRevision;
  return {
    scope,
    fps,
    duration,
    open: () => createReader(media.url, fps, offset, duration),
    warning: transformed ? '只分析原始画面。裁切、旋转、缩放或位置变化会影响对齐，请在绑定前核对。' : '',
  };
}

export type MotionSource = Exclude<ReturnType<typeof motionSource>, string>;

function waitForVideo(video: HTMLVideoElement, event: 'loadedmetadata' | 'seeked', signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    function finish() {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', cancel);
    }
    function ready() {
      finish();
      resolve();
    }
    function fail() {
      finish();
      reject(new MotionError('无法读取源画面，请检查视频是否在线且支持本地取帧。'));
    }
    function cancel() {
      finish();
      reject(signal.reason);
    }
    const timer = window.setTimeout(fail, 10000);
    video.addEventListener(event, ready);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', cancel);
  });
}

// 只由已校验的素材创建解码器，外层只能传片段相对帧。预览和分析共用一次加载。
function createReader(url: string, fps: number, offset: number, duration: number) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.disableRemotePlayback = true;
  video.crossOrigin = 'anonymous';
  video.preload = 'metadata';
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  let width = 0,
    height = 0;

  async function seek(frame: number, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(frame) || frame < 0 || frame >= duration)
      throw new MotionError('取帧位置超出片段。');
    if (!video.hasAttribute('src')) {
      video.src = url;
      await waitForVideo(video, 'loadedmetadata', signal);
      signal.throwIfAborted();
      width = video.videoWidth;
      height = video.videoHeight;
      if (
        !width ||
        !height ||
        !Number.isFinite(video.duration) ||
        video.duration * fps + 0.01 < offset + duration
      )
        throw new MotionError('源视频尺寸或时长不完整，请检查片段范围。');
      const factor = Math.min(1, 448 / Math.max(width, height));
      canvas.width = Math.round(width * factor);
      canvas.height = Math.round(height * factor);
      if (context) context.imageSmoothingQuality = 'high';
    }
    // 略过时间戳舍入边界，防止定位到上一帧。
    const time = (offset + frame) / fps + 0.001;
    if (video.seeking || video.readyState < 2 || Math.abs(video.currentTime - time) > 0.0001) {
      video.currentTime = time;
      await waitForVideo(video, 'seeked', signal);
      signal.throwIfAborted();
    }
    if (
      video.error ||
      video.readyState < 2 ||
      Math.abs(video.currentTime - time) > 0.5 / fps ||
      video.videoWidth !== width ||
      video.videoHeight !== height
    )
      throw new MotionError('未能准确定位源画面，请检查视频时码和尺寸。');
  }

  // WKWebView 的 seeked 可能早于首个可绘制画面。视频黑帧仍有非零 Alpha，
  // 检查透明度只排除尚未解码的空画布，避免把旧帧或空帧交给定位算法。
  async function paint(target: CanvasRenderingContext2D, signal: AbortSignal) {
    const { width, height } = target.canvas;
    const deadline = performance.now() + 2500;
    for (;;) {
      signal.throwIfAborted();
      target.clearRect(0, 0, width, height);
      target.drawImage(video, 0, 0, width, height);
      const data = target.getImageData(0, 0, width, height).data;
      if (data.some((value, index) => index % 4 === 3 && value !== 0)) return data;
      if (performance.now() >= deadline)
        throw new MotionError('视频帧尚未就绪，请重新定位或更换支持的素材。');
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          signal.removeEventListener('abort', cancel);
          resolve();
        }, 32);
        function cancel() {
          window.clearTimeout(timer);
          reject(signal.reason);
        }
        signal.addEventListener('abort', cancel, { once: true });
      });
    }
  }

  async function readColor(frame: number, signal: AbortSignal) {
    await seek(frame, signal);
    signal.throwIfAborted();
    if (!context) throw new MotionError('无法读取视频像素。');
    const data = await paint(context, signal);
    return { width: canvas.width, height: canvas.height, pixels: Uint8Array.from(data) };
  }

  return {
    async preview(frame: number, target: HTMLCanvasElement, signal: AbortSignal) {
      await seek(frame, signal);
      signal.throwIfAborted();
      const factor = Math.min(1, 960 / Math.max(width, height));
      target.width = Math.round(width * factor);
      target.height = Math.round(height * factor);
      const preview = target.getContext('2d');
      if (!preview) throw new MotionError('无法显示源画面。');
      await paint(preview, signal);
      return { width, height };
    },
    readColor,
    async read(frame: number, signal: AbortSignal) {
      const color = await readColor(frame, signal);
      const pixels = new Uint8Array(canvas.width * canvas.height);
      for (let i = 0; i < pixels.length; i++) {
        const index = i * 4;
        pixels[i] =
          (color.pixels[index] * 77 + color.pixels[index + 1] * 150 + color.pixels[index + 2] * 29) >> 8;
      }
      return { width: color.width, height: color.height, pixels };
    },
    close() {
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}
