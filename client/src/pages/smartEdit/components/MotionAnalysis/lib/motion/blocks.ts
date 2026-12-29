// 在框内分区取角点，按去均值归一化相关性匹配特征块，剔除重复纹理与离群位移。
export type GrayFrame = { width: number; height: number; pixels: Uint8Array };
export type Region = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type Block = Point & { pattern: Float32Array };
const radius = 5;
const size = radius * 2 + 1;
const area = size * size;

// 梯度矩阵的两个主方向都要有细节，避免把一条长边当作可定位的目标。
function detail({ width, pixels }: GrayFrame, x: number, y: number) {
  let xx = 0,
    xy = 0,
    yy = 0;
  for (let row = y - 4; row <= y + 4; row += 2) {
    for (let col = x - 4; col <= x + 4; col += 2) {
      const i = row * width + col;
      const dx = pixels[i + 1] - pixels[i - 1];
      const dy = pixels[i + width] - pixels[i - width];
      xx += dx * dx;
      yy += dy * dy;
      xy += dx * dy;
    }
  }
  return (xx * yy - xy * xy) / (xx + yy + 1);
}

export function selectBlocks(image: GrayFrame, region: Region) {
  const { width, height, pixels } = image;
  const spanX = (region.width * width) / 100;
  const spanY = (region.height * height) / 100;
  const left = (region.x * width) / 100 - spanX / 2;
  const top = (region.y * height) / 100 - spanY / 2;
  if (
    ![spanX, spanY, left, top].every(Number.isFinite) ||
    left < -1e-6 ||
    top < -1e-6 ||
    left + spanX > width + 1e-6 ||
    top + spanY > height + 1e-6 ||
    Math.min(spanX, spanY) < size + 2
  )
    return [];
  const blocks: Block[] = [];
  const columns = spanX > 120 ? 4 : 3;
  const stride = Math.max(1, Math.floor(Math.min(spanX, spanY) / 40));
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < columns; col++) {
      const firstX = Math.max(radius, Math.ceil(left + (spanX * col) / columns));
      const firstY = Math.max(radius, Math.ceil(top + (spanY * row) / 3));
      const endX = Math.min(width - radius, left + (spanX * (col + 1)) / columns);
      const endY = Math.min(height - radius, top + (spanY * (row + 1)) / 3);
      let best: Point | undefined;
      let score = 350;
      for (let y = firstY; y < endY; y += stride) {
        for (let x = firstX; x < endX; x += stride) {
          const strength = detail(image, x, y);
          if (strength <= score || blocks.some((b) => (b.x - x) ** 2 + (b.y - y) ** 2 < radius ** 2))
            continue;
          best = { x, y };
          score = strength;
        }
      }
      if (!best) continue;
      const pattern = new Float32Array(area);
      let sum = 0,
        squares = 0,
        i = 0;
      for (let y = best.y - radius; y <= best.y + radius; y++) {
        for (let x = best.x - radius; x <= best.x + radius; x++) {
          const value = pixels[y * width + x];
          pattern[i++] = value;
          sum += value;
          squares += value * value;
        }
      }
      const norm = Math.sqrt(squares - (sum * sum) / area);
      if (norm < 5 * size) continue;
      for (let j = 0; j < area; j++) pattern[j] = (pattern[j] - sum / area) / norm;
      blocks.push({ ...best, pattern });
    }
  }
  // 起始画面就存在相似副本的块不能作为后续投票的依据。
  return blocks.filter((block) => (match(image, block, { x: 0, y: 0 })?.confidence ?? 0) > 0.7);
}

function correlation({ width, pixels }: GrayFrame, pattern: Float32Array, x: number, y: number) {
  let sum = 0,
    squares = 0,
    product = 0,
    i = 0;
  for (let row = y - radius; row <= y + radius; row++) {
    let index = row * width + x - radius;
    for (let col = 0; col < size; col++) {
      const value = pixels[index++];
      sum += value;
      squares += value * value;
      product += pattern[i++] * value;
    }
  }
  const energy = squares - (sum * sum) / area;
  return energy < 16 * area ? 0 : product / Math.sqrt(energy);
}

function refine(a: number, peak: number, b: number) {
  const bend = 2 * peak - a - b;
  return bend > 1e-6 ? (b - a) / (2 * bend) : 0;
}

function match(image: GrayFrame, block: Block, previous: Point) {
  const reach = Math.max(12, Math.round(Math.max(image.width, image.height) / 24));
  const x = block.x + Math.round(previous.x),
    y = block.y + Math.round(previous.y);
  const left = Math.max(radius, x - reach),
    right = Math.min(image.width - radius - 1, x + reach);
  const top = Math.max(radius, y - reach),
    bottom = Math.min(image.height - radius - 1, y + reach);
  if (right < left || bottom < top) return;
  const stride = right - left + 1;
  const scores = new Float32Array(stride * (bottom - top + 1));
  let peak = 0,
    bestX = x,
    bestY = y,
    index = 0;
  for (let row = top; row <= bottom; row++) {
    for (let col = left; col <= right; col++) {
      const score = correlation(image, block.pattern, col, row);
      scores[index++] = score;
      if (score > peak) {
        peak = score;
        bestX = col;
        bestY = row;
      }
    }
  }
  if (peak < 0.65) return;
  let rival = 0;
  for (let i = 0; i < scores.length; i++) {
    if (
      scores[i] > rival &&
      (Math.abs(left + (i % stride) - bestX) > 2 || Math.abs(top + Math.floor(i / stride) - bestY) > 2)
    )
      rival = scores[i];
  }
  if (peak - rival < 0.055) return;
  const at = (bestY - top) * stride + bestX - left;
  return {
    x: bestX - block.x + (bestX > left && bestX < right ? refine(scores[at - 1], peak, scores[at + 1]) : 0),
    y:
      bestY -
      block.y +
      (bestY > top && bestY < bottom ? refine(scores[at - stride], peak, scores[at + stride]) : 0),
    confidence: Math.min(1, peak) * Math.min(1, (peak - rival) / 0.16),
  };
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return (values[middle] + values[values.length - 1 - middle]) / 2;
}

export function displacement(image: GrayFrame, blocks: Block[], previous: Point) {
  const matches = blocks.map((block) => match(image, block, previous)).filter((item) => item !== undefined);
  const required = Math.max(2, Math.ceil(blocks.length * 0.45));
  if (matches.length < required) return;
  const x = median(matches.map((p) => p.x)),
    y = median(matches.map((p) => p.y));
  const votes = matches.filter((p) => Math.hypot(p.x - x, p.y - y) <= 2.5);
  if (votes.length < required || votes.length <= matches.length / 2) return;
  const confidence =
    votes.reduce((sum, p) => sum + p.confidence, 0) / Math.sqrt(votes.length * blocks.length);
  if (confidence < 0.45) return;
  return { x: median(votes.map((p) => p.x)), y: median(votes.map((p) => p.y)), confidence };
}
