// 校验预览页的固定分箱和采样总数，汇总亮度范围与黑白场占比。
export const columns = 96;
export const levels = 101;
export const samples = 192 * 108;

export type ScopeSignal = {
  frame: number;
  waveform: Uint16Array;
  histogram: Uint16Array;
  vectors: Uint16Array;
  low: number;
  high: number;
  black: number;
  white: number;
};

function counts(value: unknown, groups: number, size: number, total: number): value is Uint16Array {
  // 独立工作区的消息可能来自另一个窗口，不能依赖当前窗口的构造函数。
  if (!ArrayBuffer.isView(value) || Object.prototype.toString.call(value) !== '[object Uint16Array]')
    return false;
  const bins = value as Uint16Array;
  if (bins.length !== groups * size) return false;
  for (let base = 0; base < bins.length; base += size) {
    let sum = 0;
    for (let i = base; i < base + size; i++) sum += bins[i];
    if (sum !== total) return false;
  }
  return true;
}

export function readScopeSignal(data: Record<string, unknown>, totalFrames: number): ScopeSignal | undefined {
  const { frame, waveform, histogram, vectors } = data;
  if (
    typeof frame !== 'number' ||
    !Number.isSafeInteger(frame) ||
    frame < 0 ||
    frame >= totalFrames ||
    !counts(waveform, 4 * columns, levels, samples / columns) ||
    !counts(histogram, 3, 256, samples) ||
    !counts(vectors, 1, levels * levels, samples)
  )
    return;
  let low = 100;
  let high = 0;
  let black = 0;
  let white = 0;
  for (let index = 0; index < columns * levels; index++) {
    const count = waveform[index];
    if (!count) continue;
    const level = index % levels;
    low = Math.min(low, level);
    high = Math.max(high, level);
    if (level <= 1) black += count;
    if (level >= 99) white += count;
  }
  return { frame, waveform, histogram, vectors, low, high, black, white };
}
