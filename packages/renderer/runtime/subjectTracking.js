// 使用同一套连通区域、时间一致性与笔刷规则处理本机分割和可选模型输出。
import { decodeSubjectFrame, encodeSubjectFrame } from './subjectMask.js';
const round = (value) => Math.round(value * 10000) / 10000;
// 置信度是覆盖和时序一致性的估计，不把框内所有像素都视为前景。
export function observeSubject(alpha, width, height, frame, previous) {
  const rows = new Uint32Array(height),
    columns = new Uint32Array(width);
  let count = 0,
    solid = 0,
    intersection = 0;
  for (let index = 0; index < alpha.length; index++) {
    const value = alpha[index];
    if (value < 128) continue;
    count++;
    if (value >= 200) solid++;
    columns[index % width]++;
    rows[Math.floor(index / width)]++;
    if (previous && previous.alpha[index] >= 128) intersection++;
  }
  if (count < Math.max(16, alpha.length * 0.0007) || count > alpha.length * 0.985 || solid < count * 0.4)
    throw new Error(`片内第 ${frame} 帧没有清晰的主体，请缩短范围或更换起始画面。`);
  // 仅计算跟踪框时忽略极少数离散点。保留透明边缘、孔洞和原始八位数值。
  function span(histogram) {
    const tail = Math.floor(count * 0.002);
    let left = 0,
      right = histogram.length,
      remaining = tail;
    while (left < right && histogram[left] <= remaining) remaining -= histogram[left++];
    remaining = tail;
    while (right > left && histogram[right - 1] <= remaining) remaining -= histogram[--right];
    return {
      center: ((left + right) * 50) / histogram.length,
      length: ((right - left) * 100) / histogram.length,
    };
  }
  const horizontal = span(columns),
    vertical = span(rows);
  const region = {
    x: horizontal.center,
    y: vertical.center,
    width: horizontal.length,
    height: vertical.length,
  };
  let confidence = 0.65 + (0.35 * solid) / count;
  if (previous) {
    const overlap = (2 * intersection) / (count + previous.pixels);
    const area = Math.min(count, previous.pixels) / Math.max(count, previous.pixels);
    const distance = Math.hypot(
      (region.x - previous.region.x) / Math.max(region.width, previous.region.width),
      (region.y - previous.region.y) / Math.max(region.height, previous.region.height)
    );
    confidence *= 0.5 * overlap + 0.3 * area + 0.2 * Math.max(0, 1 - distance);
    if (confidence < 0.45 || distance > 0.6 || overlap < 0.25)
      throw new Error(`片内第 ${frame} 帧主体跟踪丢失，请在遮挡或切镜处分割后重新分析。`);
    // 两人接触时旧轮廓可能几乎完整地落在新蒙版内。宽高突变也应进入复核，不视为切镜。
    if (area < 0.9) {
      const widthRatio = region.width / previous.region.width;
      const heightRatio = region.height / previous.region.height;
      const sizeAgreement = Math.min(widthRatio, 1 / widthRatio, heightRatio, 1 / heightRatio);
      confidence = Math.min(confidence, overlap * sizeAgreement);
    }
  }
  return { region, pixels: count, alpha, confidence: round(confidence) };
}

// 在阈值以上标记连通区域，再按提示框内覆盖量选取目标。灰度边缘仍取模型原值。
export function isolateSubject(alpha, width, height, region) {
  const selected = subjectInRegion(alpha, width, height, region);
  if (!selected) throw Error('选框内未找到主体，请重新框选。');
  return selected;
}

export function subjectInRegion(alpha, width, height, region) {
  const left = ((region.x - region.width / 2) * width) / 100,
    right = ((region.x + region.width / 2) * width) / 100;
  const top = ((region.y - region.height / 2) * height) / 100,
    bottom = ((region.y + region.height / 2) * height) / 100;
  const ids = new Int32Array(alpha.length),
    queue = new Int32Array(alpha.length);
  let next = 0,
    best = 0,
    score = 0;
  for (let start = 0; start < alpha.length; start++) {
    if (ids[start] || alpha[start] < 128) continue;
    const id = ++next;
    ids[start] = id;
    queue[0] = start;
    let size = 1,
      inside = 0;
    for (let i = 0; i < size; i++) {
      const index = queue[i],
        x = index % width,
        y = Math.floor(index / width);
      if (x + 0.5 >= left && x + 0.5 < right && y + 0.5 >= top && y + 0.5 < bottom) inside++;
      for (const neighbor of [
        x ? index - 1 : -1,
        x + 1 < width ? index + 1 : -1,
        index - width,
        index + width,
      ]) {
        if (neighbor < 0 || neighbor >= alpha.length || ids[neighbor] || alpha[neighbor] < 128) continue;
        ids[neighbor] = id;
        queue[size++] = neighbor;
      }
    }
    const weight = inside / Math.sqrt(size);
    if (inside >= 8 && weight > score) {
      best = id;
      score = weight;
    }
  }
  if (!best) return;
  const selected = new Uint8Array(alpha.length);
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] !== best) continue;
    const x = i % width,
      y = Math.floor(i / width);
    for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
      for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
        const p = row * width + col;
        if (!ids[p] || ids[p] === best) selected[p] = alpha[p];
      }
    }
  }
  return selected;
}

// 只稳定运动补偿后相近的半透明边缘。硬边和新显露的背景不能叠出残影。
export function stabilizeAlpha(current, previous, width, height, dx, dy) {
  const result = current.slice();
  for (let i = 0; i < current.length; i++) {
    if (current[i] === 0 || current[i] === 255) continue;
    const x = (i % width) - dx,
      y = Math.floor(i / width) - dy;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const prior = previous[y * width + x];
    if (Math.abs(prior - current[i]) <= 84) result[i] = Math.round((current[i] * 3 + prior) / 4);
  }
  return result;
}
export function trackSubject(alpha, width, height, frame, previous) {
  const match = observeSubject(alpha, width, height, frame, previous);
  if (previous && match.confidence >= 0.65) {
    const dx = Math.round(((match.region.x - previous.region.x) * width) / 100);
    const dy = Math.round(((match.region.y - previous.region.y) * height) / 100);
    match.alpha = stabilizeAlpha(alpha, previous.alpha, width, height, dx, dy);
  }
  return match;
}

export function brushSubject(mask, frame, points, radius, restore) {
  const index = frame - mask.start;
  const { width, height } = mask;
  if (
    !Number.isInteger(index) ||
    !mask.frames[index] ||
    !points.length ||
    !Number.isInteger(radius) ||
    radius < 1 ||
    radius > 64 ||
    points.some(({ x, y }) => !(x >= 0 && x <= 1 && y >= 0 && y <= 1))
  )
    throw Error('请在当前蒙版内修补。');
  const pixels = decodeSubjectFrame(mask.frames[index], width, height);
  let prior;
  for (const point of points) {
    const x = point.x * (width - 1),
      y = point.y * (height - 1);
    const from = prior ?? { x, y };
    const steps = Math.max(1, Math.ceil(Math.hypot(x - from.x, y - from.y) / Math.max(0.5, radius / 2)));
    for (let step = 1; step <= steps; step++) {
      const cx = Math.round(from.x + ((x - from.x) * step) / steps),
        cy = Math.round(from.y + ((y - from.y) * step) / steps);
      for (let row = Math.max(0, cy - radius); row <= Math.min(height - 1, cy + radius); row++) {
        const half = Math.floor(Math.sqrt(radius ** 2 - (row - cy) ** 2));
        pixels.fill(
          restore !== mask.inverted ? 255 : 0,
          row * width + Math.max(0, cx - half),
          row * width + Math.min(width, cx + half + 1)
        );
      }
    }
    prior = { x, y };
  }
  const frames = mask.frames.slice();
  frames[index] = encodeSubjectFrame(pixels);
  if (frames.reduce((sum, item) => sum + item.length, 0) > 8 * 1024 * 1024)
    throw Error('蒙版过大，请缩短片段。');
  return { ...mask, frames };
}
