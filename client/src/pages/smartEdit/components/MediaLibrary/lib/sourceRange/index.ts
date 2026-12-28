// 素材游标与入出点始终使用 30 fps 的源帧，写入工程时采用左闭右开区间。
import type { FrameRange } from '@/domain/multitrack';
import type { LocalAsset } from '@/native';

// 与工程裁剪校验使用同一时长容差，先取绝对帧再相减，避免尾块在舍入边界少算一帧。
const endFrame = (seconds: number) => Math.floor(seconds * 30 + 0.01);

export function sourceFrames(asset: LocalAsset) {
  const frames = asset.kind === 'image' ? 150 : endFrame(asset.duration ?? 0);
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
export function thumbnailWindow(asset: LocalAsset, frame: number, precise: boolean): ThumbnailWindow {
  if (asset.kind === 'image') return { start: 0, end: 1, count: 1 };
  const span = precise ? 0.5 : 60;
  const start = Math.floor(frame / (30 * span)) * span;
  const end = Math.min(start + span, asset.duration ?? 0);
  const count = Math.min(precise ? 15 : 12, Math.max(1, endFrame(end) - start * 30));
  return { start, end, count };
}

export function samplePreview(
  window: ThumbnailWindow,
  images: string[],
  frame: number,
  name: string
): SourcePreview | undefined {
  const first = window.start * 30;
  const end = endFrame(window.end);
  if (frame < first || frame >= end || images.length !== window.count) return;
  const index = Math.floor(((frame - first) * window.count) / (end - first));
  const url = images[index];
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/u.test(url)) return;
  return { url, time: frame / 30, name };
}

export type SourceCursor = { frame: number; precise: boolean };
export type SourceSelection = FrameRange & { slot: string; assetId: string; frame: number };
