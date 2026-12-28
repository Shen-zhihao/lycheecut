export const GEMINI_LINEART_ID = 'gemini-lineart';

export type LineartLayout = 'compare' | 'flow' | 'bars' | 'stack' | 'balance' | 'hub';

export interface LineartNode {
  id: string;
  label: string;
  value?: string;
  icon: string;
  tone: 'ink' | 'accent';
  size: number;
  score?: number;
  emphasis?: boolean;
  custom_paths?: string[];
}

export interface LineartLink {
  from: string;
  to: string;
  label?: string;
  tone: 'ink' | 'accent';
  style: 'straight' | 'curve' | 'dashed';
}

export interface GeminiLineartScene {
  start: number;
  end: number;
  title: string;
  note: string;
  layout: LineartLayout;
  nodes: LineartNode[];
  links: LineartLink[];
}

export function checkedScenes(scenes: unknown, maxEnd?: number): GeminiLineartScene[];
export function normalizeLineartDrawing(
  raw: unknown,
  maxEnd?: number,
  warnings?: string[],
): { topic: string; scenes: GeminiLineartScene[] };
export function readGeminiDrawing(
  text: string,
  duration?: number,
  warnings?: string[],
): { topic: string; scenes: GeminiLineartScene[] };
