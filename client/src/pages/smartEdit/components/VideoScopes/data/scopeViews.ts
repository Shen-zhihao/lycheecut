// 示波器图表选择与各视图的读数单位。
export const scopeViews = [
  { value: 'waveform', label: '亮度波形', scale: '亮度波形图 · IRE / 水平位置' },
  { value: 'vectors', label: '矢量示波器', scale: 'Cb →  Cr ↑ · 75% / 100% 色靶' },
  { value: 'histogram', label: 'RGB 直方图', scale: '采样占比 / RGB 码值' },
  { value: 'parade', label: '通道分量', scale: 'RGB 通道分量图 · 0–100%' },
] as const;

export type ScopeView = (typeof scopeViews)[number]['value'];

export const histogramChannels = ['RGB', 'R', 'G', 'B'] as const;
export type HistogramChannel = (typeof histogramChannels)[number];
