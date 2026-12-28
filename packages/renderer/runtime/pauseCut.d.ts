// 原速连续原声区间的边界、试剪和投影。
import type { Caption } from './editing';
export interface PauseScope { start: number; end: number; fps: 30; keepFrames: number }
export interface PauseBounds { leftEnd: number; rightStart: number }
export interface PauseCut { start: number; end: number; sourceFrames: number; music: false }
export type VoiceEdge = 'clear' | 'clipped' | 'unknown';
export function pauseBounds(captions: Caption[], scope: PauseScope): PauseBounds;
export function pauseCut(bounds: PauseBounds, keepFrames: number, sourceFrames: number, previous?: { head: VoiceEdge; tail: VoiceEdge }): PauseCut;
export function projectPause<T extends { id: string; start: number; duration: number; in: number }>(clips: T[], captions: Caption[], cut: PauseCut): { clips: T[]; captions: Caption[] };
