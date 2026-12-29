// 素材进度和片内时间进度均为 0～1，不含倒放、入点、恒速占时或全局时间换算。
export type SpeedPoint = {
  /** 素材在播放方向上的归一化进度，节点须严格递增且包含 0 和 1。 */
  at: number;
  /** 相对速率为 0.25～4。所有节点同比例缩放不改变节奏。 */
  speed: number;
};

export const MAX_SPEED_POINTS: 32;
/** 校验 2～32 个节点并返回副本。非法输入抛错，不会重排或补齐节点。 */
export function validateSpeedRamp(raw: unknown): SpeedPoint[];

/** 倒放时先翻转素材进度。返回值乘片长、加片段起点后，再应用全局变速。 */
export function rampTime(points: readonly SpeedPoint[], t: number): number;
/** 先撤销全局变速、减片段起点并除以片长。返回的素材进度在倒放时需翻转。 */
export function rampSource(points: readonly SpeedPoint[], t: number): number;

/** 批量映射时复用同一份积分表。原有三档预设和旁路也可直接传入。 */
export function createSpeedRamp(effects?: {
  disabled?: boolean;
  ramp?: 'normal' | 'slowMiddle' | 'fastMiddle';
  speedRamp?: readonly SpeedPoint[];
}): {
  sourceToTimeline: (progress: number) => number;
  timelineToSource: (progress: number) => number;
};
