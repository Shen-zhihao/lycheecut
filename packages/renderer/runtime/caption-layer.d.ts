import type { Caption, CaptionStyle } from './editing';
export const captionFont: string;
export function captionDisplayEnd(captions: Caption[], index: number): number;
export function captionLayout(text: string, style: CaptionStyle, width: number, height: number): {
  text: string; size: number; x: number; y: number;
};
export function paintCaption(layer: HTMLElement, captions: Caption[], time: number, style: CaptionStyle, enabled: boolean): void;
