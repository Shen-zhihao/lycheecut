import type { CaptionStyle } from '../../renderer/runtime/editing';

export function captionStyleChange(current: CaptionStyle, style: unknown) {
  const mapped: Partial<CaptionStyle> = {};
  if (style !== undefined) {
    if (!style || typeof style !== 'object' || Array.isArray(style)) return { code: 'invalid_input' };
    const entries = Object.entries(style);
    if (!entries.length) return { code: 'invalid_input' };
    for (const [key, value] of entries) {
      if (key === 'fontSize') {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 18 || value > 120) return { code: 'invalid_input' };
        mapped.font_size = value;
      } else if (key === 'color' || key === 'outlineColor') {
        if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) return { code: 'invalid_input' };
        mapped[key === 'color' ? 'color' : 'outline_color'] = value;
      } else if (key === 'x' || key === 'y') {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 5 || value > 95) return { code: 'invalid_input' };
        mapped[key] = value;
      } else if (key === 'outlineWidth') {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 12) return { code: 'invalid_input' };
        mapped.outline_width = value;
      } else if (key === 'background') {
        if (typeof value !== 'boolean') return { code: 'invalid_input' };
        mapped.background = value;
      } else return { code: 'invalid_input' };
    }
  }
  const nextStyle = { ...current, ...mapped };
  const changes: { kind: string; frame: number; label: string }[] = [];
  const labels: Record<keyof CaptionStyle, string> = {
    font_size: '字号', color: '文字颜色', x: '水平位置', y: '垂直位置',
    outline_width: '描边宽度', outline_color: '描边颜色', background: '半透明背景',
  };
  for (const key of Object.keys(labels) as (keyof CaptionStyle)[]) {
    if (nextStyle[key] !== current[key]) changes.push({ kind: 'caption_style', frame: 0, label: `字幕${labels[key]}已调整` });
  }
  return { nextStyle, changes };
}
