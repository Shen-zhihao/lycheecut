export function validClipOverlaps(clips: readonly {
  track: string;
  start: number;
  duration: number;
  fade_in: number;
}[]): boolean;
