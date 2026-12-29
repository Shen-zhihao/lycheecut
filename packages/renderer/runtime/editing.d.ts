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
// 附加语言轨与主轨共用源时钟。独立字幕导出的 profile.trackId 缺省或 primary 均选主轨。
export interface LanguageCaptionTrack {
  id: string;
  language: string;
  label: string;
  enabled: boolean;
  captions: Caption[];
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
  // 主轨默认显示，附加轨按数组顺序从下向上叠放。总开关仍为工程的 subtitles。
  caption_primary_enabled?: boolean;
  caption_tracks?: LanguageCaptionTrack[];
  caption_style: CaptionDisplayStyle;
}
export const captionDefaults: CaptionStyle;
export const captionHighlightColor: string;
export const maxLanguageCaptionTracks: 4;
export function normalizeCaptionTracks(value: unknown): LanguageCaptionTrack[];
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
