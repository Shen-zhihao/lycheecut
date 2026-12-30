// 速度按相邻工程帧的数值差换算。长区间限制取样数，保留首末帧和保持段末尾的跳变。
import type { KeyframePoint } from '@/domain/timeline';
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime.ts';

// 按片内时间取样，额外保留所有关键帧及保持段跳变的前一帧。
export function graphSamples(offset: number, duration: number, ...channels: (KeyframePoint[] | undefined)[]) {
  const keys = new Set<number>();
  const jumps = new Set<number>();
  const frames = new Set<number>([offset]);
  const count = Math.min(128, duration - 1);
  for (let i = 1; i <= count; i++) frames.add(offset + Math.round((i * (duration - 1)) / count));
  for (const points of channels) {
    points?.forEach(({ frame, value }, index) => {
      const previous = points[index - 1];
      if (previous?.curve === 'bezier') {
        const first = Math.max(offset, previous.frame);
        const span = Math.min(frame, offset + duration - 1) - first;
        const steps = Math.min(12, span);
        for (let i = 1; i < steps; i++) frames.add(first + Math.round((i * span) / steps));
      }
      if (frame < offset || frame >= offset + duration) return;
      keys.add(frame);
      frames.add(frame);
      if (frame > offset && previous?.curve === 'hold' && previous.value !== value) {
        jumps.add(frame);
        frames.add(frame - 1);
      }
    });
  }
  return [...frames]
    .sort((left, right) => left - right)
    .map((frame) => ({
      frame,
      key: keys.has(frame),
      jump: jumps.has(frame),
    }));
}

export function curveSamples(start: KeyframePoint, end: KeyframePoint, fps: number) {
  const duration = end.frame - start.frame;
  const count = Math.min(duration, 128);
  const points = [start, end];
  const sample = (frame: number) => sampleKeyframes(points, start.frame + frame, start.value);
  const values = Array.from({ length: count + 1 }, (_, index) => sample((index * duration) / count));
  const speeds = Array.from({ length: count }, (_, index) => {
    const at = count === 1 ? 0 : Math.round((index * (duration - 1)) / (count - 1));
    return (sample(at + 1) - sample(at)) * fps;
  });
  return { values, speeds };
}
