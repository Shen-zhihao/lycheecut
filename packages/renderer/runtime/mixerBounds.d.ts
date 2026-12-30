// 混音字段和声部引用的输入校验。
export function validMixChannel(channel: unknown): boolean;
export function validRouting(timeline: unknown): boolean;
import type { MixChannel, ProcessorId } from '../../editor-core/src/timeline';
export const processors: readonly ProcessorId[];
export function orderedProcessors(channel: MixChannel): ProcessorId[];
export function validStem(clip: unknown): boolean;
