// 所有坐标位于旋转校正后的源画面。
export type FocusPoint = { frame: number; x: number; y: number; cut?: true };
export type FramingTrack = { points: FocusPoint[] };
export type FollowPace = 'steady' | 'normal' | 'fast';
export function validateFraming(track: unknown, fps: number): FramingTrack;
export function sampleFraming(track: FramingTrack, frame: number): { x: number; y: number };
export function planFraming(
  samples: (FocusPoint & { confidence: number })[],
  pace: FollowPace,
  fps: number
): FramingTrack;
export function framingWindow(
  focus: { x: number; y: number },
  sourceAspect: number,
  targetAspect: number
): { left: number; top: number; width: number; height: number };
