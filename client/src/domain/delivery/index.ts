// 根据一次性导出设置计算成片参数和母版上的取景区域，时间区间使用输出帧。
import type { Timeline } from '@/domain/timeline';
import { profileProblem, type DeliveryProfile } from './profiles.ts';

export {
  bitrateForTarget,
  estimateBytes,
  exportExtension,
  isProRes,
  type DeliveryProfile,
} from './profiles.ts';

export type FollowPath = {
  axis: 'x' | 'y';
  points: { frame: number; offset: number }[];
};

// 跟随轨迹的零点是导出选区起点。预览和编码都以调速后的 30 fps 帧号插值。
export function followOffset(follow: FollowPath, frame: number) {
  const { points } = follow;
  const index = points.findIndex((point) => point.frame >= frame);
  if (index < 0) return points[points.length - 1].offset;
  if (index === 0) return points[0].offset;
  const a = points[index - 1],
    b = points[index];
  return a.offset + (b.offset - a.offset) * ((frame - a.frame) / (b.frame - a.frame));
}

export type Delivery = {
  follow?: FollowPath;
  width: number;
  height: number;
  x: number;
  y: number;
  start: number;
  end: number;
  loudness?: -14 | -16 | -23;
  profile?: DeliveryProfile;
};

export type DeliveryOptions = {
  follow?: FollowPath;
  size?: Pick<Delivery, 'width' | 'height'>;
  offset: number;
  rangeOnly: boolean;
  loudness?: Delivery['loudness'];
  profile?: DeliveryProfile;
};

export const originalDelivery: DeliveryOptions = { offset: 0.5, rangeOnly: false };

export function dragOffset(origin: number, delta: number, travel: number) {
  if (travel <= 0) return origin;
  return Math.max(0, Math.min(1, origin + delta / travel));
}

export function planDelivery(
  source: Pick<Timeline, 'width' | 'height' | 'fps'>,
  duration: number,
  range: Pick<Delivery, 'start' | 'end'> | undefined,
  options: DeliveryOptions
) {
  const { width, height } = options.size ?? source;
  const { rangeOnly, loudness, offset, profile, follow } = options;
  // 取景与选区始终沿用工程的 30 fps 时钟，目标帧率只在最终编码时使用。
  const total = duration > 0 ? Math.max(1, Math.round(duration * source.fps)) : 0;
  const frames = rangeOnly ? range : { start: 0, end: total };
  const validSize = [source.width, source.height, width, height].every(
    (side) => Number.isSafeInteger(side) && side >= 16 && side <= 4096 && side % 2 === 0
  );

  // 等比铺满后只裁一个方向。渲染器的 x/y 表示剩余可移动距离的比例。
  const ratio = validSize ? (width * source.height) / (height * source.width) : 1;
  const x = ratio < 1 ? offset : 0.5;
  const y = ratio > 1 ? offset : 0.5;
  const cropWidth = Math.min(1, ratio);
  const cropHeight = Math.min(1, 1 / ratio);
  const crop = {
    width: cropWidth,
    height: cropHeight,
    left: (1 - cropWidth) * x,
    top: (1 - cropHeight) * y,
  };

  let problem = '';
  let value: Delivery | undefined;
  if (!Number.isSafeInteger(total) || !total) {
    problem = '请先在时间线上加入片段。';
  } else if (!validSize || !Number.isFinite(offset) || offset < 0 || offset > 1) {
    problem = '请重新选择导出画幅并调整取景位置。';
  } else if (
    !frames ||
    !Number.isSafeInteger(frames.start) ||
    !Number.isSafeInteger(frames.end) ||
    frames.start < 0 ||
    frames.end > total ||
    frames.start >= frames.end
  ) {
    problem = '请在时间线上重新设置入点和出点，或选择全片。';
  } else if (
    follow !== undefined &&
    (!follow ||
      ratio === 1 ||
      follow.axis !== (ratio < 1 ? 'x' : 'y') ||
      (profile && profile.kind !== 'video') ||
      !Array.isArray(follow.points) ||
      follow.points.length < 2 ||
      follow.points.length > 30 ||
      follow.points.some(
        (point, i) =>
          !Number.isSafeInteger(point?.frame) ||
          point.frame < 0 ||
          point.frame >= frames.end - frames.start ||
          (i > 0 && point.frame <= follow.points[i - 1].frame) ||
          !Number.isFinite(point.offset) ||
          point.offset < 0 ||
          point.offset > 1
      ))
  ) {
    problem = '跟随范围与当前画幅不匹配，请重新分析取景。';
  } else if (profile !== undefined) {
    problem = profileProblem(profile);
  }
  if (
    !problem &&
    frames &&
    (profile !== undefined ||
      width !== source.width ||
      height !== source.height ||
      frames.start !== 0 ||
      frames.end !== total ||
      loudness !== undefined)
  ) {
    value = { width, height, x, y, start: frames.start, end: frames.end };
    if (follow)
      value.follow = {
        axis: follow.axis,
        points: follow.points.map(({ frame, offset }) => ({ frame, offset })),
      };
    if (loudness !== undefined) value.loudness = loudness;
    if (profile !== undefined) value.profile = { ...profile };
  }

  return { value, problem, crop, frames, width, height };
}
