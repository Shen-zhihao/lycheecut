// 画面与声音淡变使用相同的曲线名称。
import type { FadeCurve } from '@/domain/timeline';

export const curveOptions = [
  ['linear', '线性'],
  ['in', '缓入'],
  ['out', '缓出'],
  ['smooth', '平滑'],
] as const satisfies readonly (readonly [FadeCurve, string])[];
