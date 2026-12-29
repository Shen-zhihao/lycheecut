// 素材游标与入出点按工程帧率标记源帧，写入工程时采用左闭右开区间。
import type { FrameRange } from '@/domain/multitrack';
import type { LocalAsset } from '@/native';

// 与工程裁剪校验使用同一时长容差，先取绝对帧再相减，避免尾块在舍入边界少算一帧。
const endFrame = (seconds: number, fps: number) => Math.floor(seconds * fps + 0.01);

export function sourceFrames(asset: LocalAsset, fps = 30) {
  const frames = asset.kind === 'image' ? 5 * fps : endFrame(asset.duration ?? 0, fps);
  return Number.isSafeInteger(frames) && frames > 0 ? frames : 0;
}

export function scrubFrame(fraction: number, frames: number) {
  return Math.max(0, Math.min(frames - 1, Math.floor(fraction * frames)));
}

export function markSource(range: FrameRange, mark: 'i' | 'o', frame: number, frames: number): FrameRange {
  if (mark === 'i') return { start: frame, end: frame < range.end ? range.end : frames };
  return { start: frame >= range.start ? range.start : 0, end: frame + 1 };
}

export type SourcePreview = { url: string; name: string; time: number };
export type ThumbnailWindow = { start: number; end: number; count: number };

// 复用时间线的半秒对齐窗口。滑看按块采样，点击或键盘定位后按帧细看。
export function thumbnailWindow(
  asset: LocalAsset,
  frame: number,
  precise: boolean,
  fps = 30
): ThumbnailWindow {
  if (asset.kind === 'image') return { start: 0, end: 1, count: 1 };
  const span = precise ? Math.min(16, Math.floor(fps / 2)) / fps : 60;
  const start = Math.floor(frame / Math.round(fps * span)) * span;
  const end = Math.min(start + span, asset.duration ?? 0);
  const count = Math.min(precise ? 16 : 12, Math.max(1, endFrame(end, fps) - Math.round(start * fps)));
  return { start, end, count };
}

export function samplePreview(
  window: ThumbnailWindow,
  images: string[],
  frame: number,
  name: string,
  fps = 30
): SourcePreview | undefined {
  const first = Math.round(window.start * fps);
  const end = endFrame(window.end, fps);
  if (frame < first || frame >= end || images.length !== window.count) return;
  const index = Math.floor(((frame - first) * window.count) / (end - first));
  const url = images[index];
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/u.test(url)) return;
  return { url, time: frame / fps, name };
}

export type SourceCursor = { frame: number; precise: boolean };
export type SourceSelection = FrameRange & { slot: string; assetId: string; frame: number };
