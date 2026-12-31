// 竖屏的深色人物偶尔只分出下半身。复用人像会话做一次镜像复核，结果仍落在原图像素中心。
'use strict';
const { subjectInRegion } = require('./runtime/subjectTracking.js');

function mirroredResize(input, width, height, outWidth, outHeight, channels) {
  const output = new Uint8Array(outWidth * outHeight * channels);
  for (let y = 0; y < outHeight; y++) {
    const sy = Math.max(0, Math.min(height - 1, ((y + 0.5) * height) / outHeight - 0.5));
    const y0 = Math.floor(sy),
      y1 = Math.min(height - 1, y0 + 1),
      fy = sy - y0;
    for (let x = 0; x < outWidth; x++) {
      const sx = Math.max(0, Math.min(width - 1, ((outWidth - x - 0.5) * width) / outWidth - 0.5));
      const x0 = Math.floor(sx),
        x1 = Math.min(width - 1, x0 + 1),
        fx = sx - x0;
      for (let c = 0; c < channels; c++) {
        const left = (y0 * width + x0) * channels + c,
          right = (y0 * width + x1) * channels + c;
        const below = (y1 - y0) * width * channels;
        const top = input[left] + (input[right] - input[left]) * fx;
        const bottom = input[left + below] + (input[right + below] - input[left + below]) * fx;
        output[(y * outWidth + x) * channels + c] = Math.round(top + (bottom - top) * fy);
      }
    }
  }
  return output;
}

async function refinePortrait(rgb, width, height, alpha, segment) {
  if (height < width * 1.2) return alpha;
  let pixels = 0,
    upper = 0,
    left = width,
    right = 0,
    top = height,
    bottom = 0;
  const half = alpha.length / 2;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] < 128) continue;
    pixels++;
    if (i < half) upper++;
    const x = i % width,
      y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x + 1);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + 1);
  }
  // 仅复核集中在下半幅且足以定位的主体。构图采样使用更小的复核输入。
  if (pixels < Math.max(32, alpha.length * 0.005) || upper >= pixels * 0.25) return alpha;
  const side = height <= 224 ? 256 : 416;
  const mirrored = mirroredResize(rgb, width, height, side, side, 3);
  const checked = await segment(mirrored, side, side);
  const aligned = mirroredResize(checked, side, side, width, height, 1);
  const connected = subjectInRegion(aligned, width, height, {
    x: (50 * (left + right)) / width,
    y: (50 * (top + bottom)) / height,
    width: (100 * (right - left)) / width,
    height: (100 * (bottom - top)) / height,
  });
  if (!connected) return alpha;
  let shared = 0,
    added = 0,
    above = 0;
  for (let i = 0; i < connected.length; i++) {
    if (connected[i] < 128) continue;
    if (alpha[i] >= 128) shared++;
    else {
      added++;
      if (i < half) above++;
    }
  }
  // 必须认回原人物且确实找回上部轮廓。相邻陌生人或大块背景不能替换原主体。
  if (shared < pixels * 0.8 || added > pixels * 1.2 || above < pixels * 0.03) return alpha;
  for (let i = 0; i < connected.length; i++) connected[i] = Math.max(alpha[i], connected[i]);
  return connected;
}
module.exports = { refinePortrait };
