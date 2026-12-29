// 多处停顿的原始区间、合并结果与配乐边界。
import type { VoiceEdge } from './pauseCut';
import type { Editing, Caption } from './editing';
export interface WholeCut {
  index: number;
  start: number;
  end: number;
}
interface Clip {
  id: string;
  track: string;
  asset: string;
  start: number;
  duration: number;
  in: number;
  fade_in: number;
  fade_out: number;
}
interface Timeline {
  tracks: { id: string; kind: string; hidden: boolean; muted: boolean }[];
  clips: Clip[];
}
export function pauseList(
  captions: Caption[],
  keepFrames: number,
  fps?: number
): (WholeCut & { leftEnd: number; rightStart: number })[];
interface Speech {
  unverified: { start: number; end: number }[];
  skipped: number;
  captions: Caption[];
  words: { start: number; end: number }[];
}
export function originalSegments(captions: Caption[], timeline?: Timeline): boolean;
export function alignedSegments(
  captions: Caption[],
  speech: Speech | undefined,
  timeline?: Timeline
): Caption[];
export function chooseGaps(
  captions: Caption[],
  keepFrames: number,
  speech: Speech | undefined,
  capacity: number,
  indices?: number[],
  fps?: number
): {
  chosen: ReturnType<typeof pauseList>;
  skipped: number;
  omitted: (WholeCut & { reason: 'excluded' | 'unverified' | 'speech' | 'capacity' })[];
};
export function chooseGapsInScope(
  captions: Caption[],
  keepFrames: number,
  speech: Speech | undefined,
  capacity: number,
  indices: number[]
): {
  chosen: ReturnType<typeof pauseList>;
  skipped: number;
  omitted: (WholeCut & { reason: 'excluded' | 'unverified' | 'speech' | 'capacity' })[];
};
export function checkLinearEdit(timeline: Timeline): void;
export function wholeSource(
  timeline: Timeline,
  editing: Editing,
  assets: Record<string, { kind: string; has_audio?: boolean; missing?: boolean }>
): { voice: Clip[]; masterVoice: Clip[]; music: Clip[]; frames: number };
export function mergeCuts<T extends Timeline>(
  timeline: T,
  editing: Editing,
  cuts: WholeCut[]
): { timeline: T; editing: Editing; frames: number };

export type PreserveReason = 'unverified' | 'audio_content' | 'short_pause' | 'clipped';
export type ReviewRow = {
  index: number;
  status: 'passed' | 'repaired' | 'preserved';
  start: number;
  end: number;
  outputFrame: number;
  attempts: { start: number; end: number; tail: VoiceEdge; head: VoiceEdge }[];
  reason?: PreserveReason;
};
export function reviewedCuts(
  list: ReturnType<typeof pauseList>,
  keepFrames: number,
  sourceFrames: number,
  value: unknown
): { cuts: WholeCut[]; rows: ReviewRow[]; removed: number };
