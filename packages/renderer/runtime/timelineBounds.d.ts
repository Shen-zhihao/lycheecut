// 时间线的主声标识与同轨叠化边界。
export function multicamMasterId(): string;
export function isMulticamMasterId(id: unknown): boolean;
export function sequenceLayers(
  instances: readonly { start: number; duration: number }[],
  tracks: number
): number[];
export function validClipOverlaps(
  clips: readonly {
    track: string;
    start: number;
    duration: number;
    fade_in: number;
  }[]
): boolean;
