// 声明工程字幕、逐词时间和编辑配置的跨端契约。
import type { Automation, TimeMap } from './automation';
export interface CaptionWord {
  start: number;
  end: number;
  text: string;
  level: 'token';
}
export interface Caption {
  id: string;
  start: number;
  end: number;
  text: string;
  word_timing?: { start: number; end: number; words: CaptionWord[] };
}
// MCP 的可写字段仍由 CaptionStyle 限定，逐词选项只随工程样式传递。
export interface CaptionStyle {
  font_size: number;
  color: string;
  x: number;
  y: number;
  outline_width: number;
  outline_color: string;
  background: boolean;
}
export interface CaptionDisplayStyle extends CaptionStyle {
  word_mode?: 'sentence' | 'highlight' | 'reveal';
  highlight_color?: string;
}
export interface Editing {
  automation: Automation;
  captions: Caption[];
  caption_style: CaptionDisplayStyle;
}
export const captionDefaults: CaptionStyle;
export const captionHighlightColor: string;
export function projectSubtitleEnabled(current: unknown, given?: Record<string, unknown>): boolean;
export function normalizeEditing(value?: unknown): Editing;
export function normalizeCaptions(value?: unknown, duration?: number): Caption[];
export function reanchorTemplate(
  manifest: {
    id: string;
    duration: { mode: string };
    params: { key: string; type: string; label: string }[];
  },
  input: Record<string, unknown>,
  from: TimeMap,
  to: TimeMap,
  options?: { clip?: boolean }
): Record<string, unknown>;
export function remapCaptions(captions: Caption[], from: TimeMap, to: TimeMap): Caption[];
