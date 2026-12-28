// 读取本地三维 .cube，按红通道最快的顺序保留 RGB 网格，工程不记录源文件路径。
import type { ClipEffects } from '@/domain/timeline';

type Lut = NonNullable<ClipEffects['lut']>;
const numberToken = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function components(tokens: string[], count: number) {
  if (tokens.length !== count || !tokens.every((token) => numberToken.test(token))) {
    throw Error('LUT 数据行需要完整的数值。');
  }
  const values = tokens.map(Number);
  if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
    throw Error('LUT 的 RGB 数值须在 0 到 1 之间。');
  }
  return values;
}

// 只记录目标采样点两侧的权重，避免按文件声明的任意阶数分配立方体。
function sampleWeights(sourceSize: number, size: number) {
  const weights = new Map<number, { index: number; weight: number }[]>();
  for (let index = 0; index < size; index++) {
    const position = (index * (sourceSize - 1)) / (size - 1);
    for (let input = Math.floor(position); input <= Math.ceil(position); input++) {
      const row = weights.get(input) ?? [];
      row.push({ index, weight: 1 - Math.abs(position - input) });
      weights.set(input, row);
    }
  }
  return weights;
}

export function parseCube(name: string, source: string): Lut {
  const filename = name.split(/[\\/]/).at(-1)?.trim();
  if (!filename || !/\.cube$/i.test(filename)) throw Error('请选择 .cube 文件。');
  let sourceSize = 0;
  let size = 0;
  let rows = 0;
  let weights: ReturnType<typeof sampleWeights> | undefined;
  let values: number[] = [];
  const headers = new Set<string>();
  for (const [line] of source.matchAll(/[^\r\n]+/g)) {
    const content = line.split('#', 1)[0].trim();
    if (!content) continue;
    const tokens = content.split(/\s+/);
    const key = tokens[0].toUpperCase();
    if (/^[A-Z_]/.test(key)) {
      if (rows || headers.has(key)) throw Error('LUT 文件头重复或位置错误。');
      headers.add(key);
      if (key === 'TITLE') continue;
      if (key === 'LUT_3D_SIZE') {
        sourceSize = Number(tokens[1]);
        if (
          tokens.length !== 2 ||
          !/^\d+$/.test(tokens[1]) ||
          !Number.isSafeInteger(sourceSize ** 3) ||
          sourceSize < 2
        ) {
          throw Error('三维 LUT 的阶数须为不小于 2 的整数。');
        }
        size = Math.min(sourceSize, 17);
        weights = sampleWeights(sourceSize, size);
        values = Array<number>(size ** 3 * 3).fill(0);
        continue;
      }
      if (key === 'DOMAIN_MIN' || key === 'DOMAIN_MAX' || key === 'LUT_3D_INPUT_RANGE') {
        const domain =
          key === 'LUT_3D_INPUT_RANGE' ? [0, 1] : Array<number>(3).fill(key === 'DOMAIN_MIN' ? 0 : 1);
        if (components(tokens.slice(1), domain.length).some((value, index) => value !== domain[index])) {
          throw Error('仅支持输入范围为 0 到 1 的 LUT。');
        }
        continue;
      }
      throw Error('仅支持标准三维 .cube 文件。');
    }
    if (!weights || rows >= sourceSize ** 3) throw Error('LUT 阶数缺失或数据行过多。');
    const rgb = components(tokens, 3);
    const red = weights.get(rows % sourceSize);
    const green = weights.get(Math.floor(rows / sourceSize) % sourceSize);
    const blue = weights.get(Math.floor(rows / (sourceSize * sourceSize)));
    rows++;
    if (!red || !green || !blue) continue;
    // 三轴权重乘积即三线性插值。17 阶以下每个样本只写一次，权重为 1。
    for (const b of blue)
      for (const g of green)
        for (const r of red) {
          const offset = ((b.index * size + g.index) * size + r.index) * 3;
          const weight = b.weight * g.weight * r.weight;
          for (let channel = 0; channel < 3; channel++) values[offset + channel] += rgb[channel] * weight;
        }
  }
  if (!size || rows !== sourceSize ** 3) throw Error('LUT 数据不完整，请核对阶数和 RGB 行数。');
  return { name: filename, size, values };
}
