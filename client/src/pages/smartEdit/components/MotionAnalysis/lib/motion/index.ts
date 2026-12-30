// 从框选帧向两端跟踪，保留首尾、起始点和偏离线性插值最大的关键帧。
import { displacement, selectBlocks, type GrayFrame, type Region } from './blocks';

export type { Region };
type Sample = { frame: number; x: number; y: number; confidence: number; width?: number; height?: number };
export type MotionResult = {
  clipId: string;
  kind: 'track' | 'stabilize';
  width: number;
  height: number;
  samples: Sample[];
  box: { width: number; height: number };
};
type MotionRequest = Pick<MotionResult, 'clipId' | 'kind' | 'width' | 'height'> & {
  duration: number;
  fps: number;
  anchor: number;
  region: Region;
};

export class MotionError extends Error {}

export function simplifyTrajectory(points: Sample[], anchor: number, tolerance: number) {
  const selected = points.filter((p, i) => !i || i === points.length - 1 || p.frame === anchor);
  const weakest = points.reduce((a, b) => (a.confidence < b.confidence ? a : b));
  if (weakest.confidence < 0.65 && !selected.includes(weakest)) {
    selected.push(weakest);
    selected.sort((a, b) => a.frame - b.frame);
  }
  while (selected.length < 32) {
    let split: Sample | undefined;
    let worst = tolerance;
    let segment = 1;
    for (const p of points) {
      while (p.frame > selected[segment].frame) segment++;
      const from = selected[segment - 1],
        to = selected[segment];
      const t = (p.frame - from.frame) / (to.frame - from.frame);
      const deviation = (start = 0, end = 0, actual = 0) => actual - start - t * (end - start);
      const error = Math.hypot(
        deviation(from.x, to.x, p.x),
        deviation(from.y, to.y, p.y),
        deviation(from.width, to.width, p.width) / 2,
        deviation(from.height, to.height, p.height) / 2
      );
      if (error > worst) {
        worst = error;
        split = p;
      }
    }
    if (!split) break;
    selected.push(split);
    selected.sort((a, b) => a.frame - b.frame);
  }
  return selected;
}

export async function analyzeMotion(
  request: MotionRequest,
  read: (frame: number) => Promise<GrayFrame>,
  signal: AbortSignal,
  progress: (fraction: number) => void
): Promise<MotionResult> {
  const { clipId, kind, duration, fps, anchor, region, width, height } = request;
  signal.throwIfAborted();
  const image = await read(anchor);
  signal.throwIfAborted();
  const blocks = selectBlocks(image, region);
  if (blocks.length < 2) throw new MotionError('框选范围过小或纹理不足，请扩大选区并包含清晰的边角。');

  // 每秒最多取 30 帧，两个方向各自从原图起步。模板固定在起始帧，避免累加相邻帧的定位误差。
  const last = duration - 1;
  const steps = Math.min(last, Math.ceil((last * 30) / fps));
  const frames = Array.from({ length: steps + 1 }, (_, i) => Math.round((i * last) / steps));
  const before = frames.filter((f) => f < anchor).reverse();
  const after = frames.filter((f) => f > anchor);
  const points: Sample[] = [{ frame: anchor, x: 0, y: 0, confidence: 1 }];
  const count = before.length + after.length + 1;
  progress(1 / count);
  for (const direction of [after, before]) {
    let previous = points[0];
    for (const frame of direction) {
      signal.throwIfAborted();
      const current = await read(frame);
      signal.throwIfAborted();
      if (current.width !== image.width || current.height !== image.height)
        throw new MotionError('源画面尺寸发生变化，请分段分析。');
      const shift = displacement(current, blocks, previous);
      if (!shift) throw new MotionError(`片段第 ${frame} 帧跟踪丢失，请避开遮挡、重复纹理或切镜后重新框选。`);
      previous = { frame, ...shift };
      points.push(previous);
      progress(points.length / count);
    }
  }
  signal.throwIfAborted();
  points.sort((a, b) => a.frame - b.frame);
  const stabilize = kind === 'stabilize';
  // 防抖保留原始运动方向，零点始终是片段第 0 帧，位移的分母是全幅而非框选区域。
  const originX = stabilize ? 50 - (points[0].x * 100) / image.width : region.x;
  const originY = stabilize ? 50 - (points[0].y * 100) / image.height : region.y;
  const normalized = points.map(({ frame, x, y, confidence }) => {
    const position = {
      frame,
      x: originX + (x * 100) / image.width,
      y: originY + (y * 100) / image.height,
      confidence,
    };
    if (position.x < 0 || position.x > 100 || position.y < 0 || position.y > 100)
      throw new MotionError(`片段第 ${frame} 帧位移超出画面，请缩短片段。`);
    return position;
  });
  const keys = new Set(simplifyTrajectory(points, anchor, stabilize ? 0.45 : 1).map((p) => p.frame));
  const samples = normalized
    .filter((p) => keys.has(p.frame))
    .map(({ frame, x, y, confidence }) => ({
      frame,
      x: +x.toFixed(4),
      y: +y.toFixed(4),
      confidence: +confidence.toFixed(3),
    }));
  return { clipId, kind, width, height, samples, box: { width: region.width, height: region.height } };
}
