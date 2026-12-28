// 使用剪辑核心的关键帧契约，采样不修改输入。
import type { KeyframePoint } from '../../editor-core/src/timeline.ts';

export function sampleKeyframes(
  points: readonly KeyframePoint[] | undefined,
  frame: number,
  fallback: number
): number;
