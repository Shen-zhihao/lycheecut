// 图文独立使用时间线源帧和画布百分比，按从底到顶的顺序存储。
import {
  bindGraphic,
  timelineLimits,
  sliceMotion,
  type TimelineFps,
  type TimelineGraphic,
  type GraphicMotionPoint,
} from '@/domain/timeline';
import type { LocalAsset } from '@/native';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';

export const graphicLimit = 64;
export type GraphicPreset = 'title' | 'price' | 'badge' | 'rectangle' | 'ellipse' | { asset: string };
export type GraphicChange = (current: TimelineGraphic) => TimelineGraphic | undefined;
export type GraphicEdit =
  | { type: 'add'; graphic: TimelineGraphic }
  | { type: 'remove'; id: string }
  | { type: 'update'; id: string; change: GraphicChange }
  | { type: 'move'; id: string; direction: 1 | -1 };

export function graphicImages(assets: Record<string, LocalAsset>) {
  const seen = new Set<string>();
  return Object.entries(assets).flatMap(([slot, asset]) => {
    if (
      !/^(?:lib_|asset_)[a-z0-9_]+$/.test(slot) ||
      slot.length > 32 ||
      asset.kind !== 'image' ||
      !availableMedia(asset) ||
      seen.has(asset.asset_id)
    )
      return [];
    seen.add(asset.asset_id);
    return [{ value: slot, label: asset.name }];
  });
}

export function createGraphic(
  preset: GraphicPreset,
  id: string,
  start: number,
  fps: TimelineFps
): TimelineGraphic | undefined {
  const remaining = timelineLimits.projectSeconds * fps - start;
  if (!Number.isSafeInteger(start) || start < 0 || remaining < 1) return;
  const base = { id, start, duration: Math.min(fps * 3, remaining), opacity: 100, x: 50, y: 50 };
  if (typeof preset === 'object')
    return { ...base, kind: 'image', asset: preset.asset, width: 35, height: 35 };
  if (preset === 'rectangle' || preset === 'ellipse')
    return { ...base, kind: 'shape', shape: preset, width: 36, height: 18, color: '#F6BD46' };
  const text = { ...base, kind: 'text', align: 'center', color: '#FFFFFF' } as const;
  if (preset === 'price')
    return { ...text, text: '¥99', fontSize: 6, background: '#C63527', width: 38, height: 12, x: 24, y: 78 };
  if (preset === 'badge')
    return { ...text, text: '新品', fontSize: 4.5, background: '#20242C', width: 24, height: 8, x: 83, y: 9 };
  return { ...text, text: '标题', fontSize: 7, width: 80, height: 20 };
}

export function editGraphics(graphics: TimelineGraphic[] = [], edit: GraphicEdit) {
  if (edit.type === 'add') {
    if (graphics.length >= graphicLimit || graphics.some((graphic) => graphic.id === edit.graphic.id))
      return graphics;
    return [...graphics, edit.graphic];
  }
  const index = graphics.findIndex((graphic) => graphic.id === edit.id);
  if (index < 0) return graphics;
  if (edit.type === 'remove')
    return graphics
      .filter((graphic) => graphic.id !== edit.id)
      .map((item) => (item.parentId === edit.id ? bindGraphic(graphics, item, undefined, item.start) : item));
  const current = graphics[index];
  if (edit.type === 'update') {
    const next = edit.change(current);
    if (!next || next === current) return graphics;
    return graphics.map((graphic) => (graphic === current ? next : graphic));
  }
  const target = index + edit.direction;
  if (!graphics[target]) return graphics;
  const reordered = graphics.slice();
  reordered[index] = graphics[target];
  reordered[target] = current;
  return reordered;
}

export function setMotionPoint(layer: TimelineGraphic, point: GraphicMotionPoint) {
  if (
    !Number.isSafeInteger(point.frame) ||
    point.frame < 0 ||
    point.frame >= layer.duration ||
    ![point.x, point.y].every((value) => Number.isFinite(value) && Math.abs(value) <= 100)
  )
    return layer;
  const path = (layer.motionPath ?? []).filter((item) => item.frame !== point.frame);
  if (path.length >= 32) return layer;
  return { ...layer, motionPath: [...path, point].sort((left, right) => left.frame - right.frame) };
}

export function removeMotionPoint(layer: TimelineGraphic, frame: number) {
  if (!layer.motionPath?.some((item) => item.frame === frame)) return layer;
  const next: TimelineGraphic = {
    ...layer,
    motionPath: layer.motionPath.filter((item) => item.frame !== frame),
  };
  if (!next.motionPath?.length) delete next.motionPath;
  return next;
}

export function graphicTextProblem(text: string) {
  if (!text.trim()) return '请填写文字内容。';
  if (Array.from(text).length > 200 || text.split('\n').length > 4) return '最多输入 200 个字符、4 行。';
  if (/[\p{Cc}\p{Cs}]/u.test(text.replaceAll('\n', ''))) return '请去掉制表符或无效字符。';
}

export function safePosition(size: number, side: 'start' | 'center' | 'end') {
  if (side === 'center') return 50;
  if (size > 90) return;
  return side === 'start' ? 5 + size / 2 : 95 - size / 2;
}

export function motionLimit(graphic: TimelineGraphic) {
  return Math.min(120, Math.floor(graphic.duration / (graphic.entrance && graphic.exit ? 2 : 1)));
}

function fitMotion(graphic: TimelineGraphic) {
  if (!graphic.entrance && !graphic.exit) {
    delete graphic.motionFrames;
    return graphic;
  }
  const limit = motionLimit(graphic);
  if (limit < 1) return;
  graphic.motionFrames = Math.min(graphic.motionFrames ?? 12, limit);
  return graphic;
}

export function setGraphicMotion(
  graphic: TimelineGraphic,
  side: 'entrance' | 'exit',
  motion: TimelineGraphic['entrance']
) {
  if (graphic[side] === motion) return graphic;
  const next = { ...graphic };
  if (motion) next[side] = motion;
  else delete next[side];
  return fitMotion(next);
}

export function markGraphic(graphic: TimelineGraphic, point: 'in' | 'out', frame: number, maximum: number) {
  return point === 'in'
    ? retimeGraphic(graphic, frame, graphic.start + graphic.duration, maximum)
    : retimeGraphic(graphic, graphic.start, frame + 1, maximum);
}

export function retimeGraphic(graphic: TimelineGraphic, start: number, end: number, maximum: number) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= end ||
    end > maximum
  )
    return;
  const duration = end - start;
  if (start === graphic.start && duration === graphic.duration) return graphic;
  const next = { ...graphic, start, duration };
  if (graphic.motionPath && duration !== graphic.duration) {
    next.motionPath = sliceMotion(graphic.motionPath, start - graphic.start, duration);
    if (next.motionPath.length > 32) return;
  }
  return fitMotion(next);
}
