// UI 与渲染共用片段局部帧采样。每段使用左侧关键帧的插值方式。
function cubic(t, first, second) {
  const rest = 1 - t;
  return 3 * rest * t * (rest * first + t * second) + t ** 3;
}

export function sampleKeyframes(points, frame, fallback) {
  if (!points?.length || !Number.isFinite(frame)) return fallback;
  if (frame <= points[0].frame) return points[0].value;
  if (frame >= points.at(-1).frame) return points.at(-1).value;
  let left = 0;
  let right = points.length - 1;
  while (right - left > 1) {
    const mid = (left + right) >> 1;
    if (points[mid].frame <= frame) left = mid;
    else right = mid;
  }
  const start = points[left];
  const end = points[right];
  if (frame === start.frame || start.curve === 'hold') return start.value;
  const fraction = (frame - start.frame) / (end.frame - start.frame);
  let progress = fraction;
  if (start.curve === 'bezier') {
    const [x1, y1, x2, y2] = start.ease ?? [0.25, 0.1, 0.25, 1];
    // 横轴是时间，先求曲线对应的参数，再取纵轴。竖直切线也能稳定求值。
    let low = 0;
    let high = 1;
    for (let i = 0; i < 26; i++) {
      const mid = (low + high) / 2;
      if (cubic(mid, x1, x2) < fraction) low = mid;
      else high = mid;
    }
    progress = cubic((low + high) / 2, y1, y2);
  }
  return start.value + (end.value - start.value) * progress;
}
