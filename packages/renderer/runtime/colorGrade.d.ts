// 片段高级调色的工程契约，曲线输入输出均为 8 位色阶，色相用度，其余用百分比。
export type GradePoint = { x: number; y: number };
export type GradeChannel = 'master' | 'red' | 'green' | 'blue';
export type HueBand = 'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'purple' | 'magenta';
export type HueAdjustment = { hue?: number; saturation?: number; lightness?: number };
export type AdvancedGrade = {
  curves?: Partial<Record<GradeChannel, GradePoint[]>>;
  hsl?: Partial<Record<HueBand, HueAdjustment>>;
};

export const hueCenters: Readonly<Record<HueBand, number>>;
export const maxGradePoints: 17;
export function validateColorGrade(input: unknown): AdvancedGrade;
export function gradeCurve(points?: readonly GradePoint[]): (level: number) => number;
