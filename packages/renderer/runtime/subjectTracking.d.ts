// 主体观察框用左上角为原点的百分比中心和宽高描述。
import type { SubjectMask } from './subjectMask.js';
type Region = { x: number; y: number; width: number; height: number };
export type SubjectObservation = { region: Region; pixels: number; alpha: Uint8Array; confidence: number };
export function observeSubject(
  alpha: Uint8Array,
  width: number,
  height: number,
  frame: number,
  previous?: SubjectObservation
): SubjectObservation;
export const trackSubject: typeof observeSubject;
export function isolateSubject(alpha: Uint8Array, width: number, height: number, region: Region): Uint8Array;
export function subjectInRegion(
  alpha: Uint8Array,
  width: number,
  height: number,
  region: Region
): Uint8Array | undefined;
export function stabilizeAlpha(
  current: Uint8Array,
  previous: Uint8Array,
  width: number,
  height: number,
  dx: number,
  dy: number
): Uint8Array;
export function brushSubject(
  mask: SubjectMask,
  frame: number,
  points: { x: number; y: number }[],
  radius: number,
  restore: boolean
): SubjectMask;
