// 与本机、时间线及渲染器共同使用的逐帧主体透明度。
export interface SubjectMask {
  version: 1;
  width: number;
  height: number;
  start: number;
  frames: string[];
  feather: number;
  inverted: boolean;
  mode: 'cutout' | 'blur';
}
type ClipRange = { in: number; duration: number; sourceDuration?: number };
export function encodeSubjectFrame(bytes: Uint8Array): string;
export function decodeSubjectFrame(encoded: string, width: number, height: number): Uint8Array;
export function subjectCovers(mask: SubjectMask, clip: ClipRange): boolean;
export function validateSubjectMask(raw: unknown, clip?: ClipRange, fps?: number): SubjectMask;
export function trimSubjectMask(mask: SubjectMask, start: number, duration: number): SubjectMask;
