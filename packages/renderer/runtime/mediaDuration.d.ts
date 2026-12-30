export function checkedMediaDuration(
  container: number | undefined,
  track: number | undefined,
  kind: 'video' | 'audio'
): number;
export function probeMediaDuration(info: unknown, kind: 'video' | 'audio'): number;

export function videoInputOffset(
  video: { start_time?: number | string },
  format?: { start_time?: number | string }
): number;
