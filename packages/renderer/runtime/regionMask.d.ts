// 钢笔蒙版使用画布百分比坐标，关键帧为片段局部源帧，片头为 0，末帧为 duration - 1。
export type RegionMaskPoint = { x: number; y: number };

export type RegionMask = {
  points: RegionMaskPoint[];
  keyframes?: { frame: number; points: RegionMaskPoint[] }[];
  mode: 'cutout' | 'blur' | 'grade';
  feather: number;
  inverted: boolean;
  blur?: number;
  exposure?: number;
  saturation?: number;
};

export function validateRegionMask(raw: unknown): RegionMask;
export function sampleMask(mask: RegionMask, localFrame: number): RegionMaskPoint[];
