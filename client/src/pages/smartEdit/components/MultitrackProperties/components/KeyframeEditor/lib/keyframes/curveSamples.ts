// 速度按相邻工程帧的数值差换算。长区间限制取样数，保留首末帧和保持段末尾的跳变。
import type { KeyframePoint } from '@/domain/timeline';
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime.ts';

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
