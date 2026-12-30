// 取景焦点用原素材帧号和归一化坐标表示。切镜两侧分别采样，裁剪、倒放、变速不重写轨迹。
const invalid = '智能构图轨迹无效，请重新分析。';
const unit = (value) => Number.isFinite(value) && value >= 0 && value <= 1;
const round = (value) => Math.round(value * 10000) / 10000;
export function validateFraming(track, fps) {
  if (
    !track ||
    Object.keys(track).length !== 1 ||
    !Array.isArray(track.points) ||
    track.points.length < 1 ||
    track.points.length > 32
  )
    throw Error(invalid);
  let previous = -1;
  for (const point of track.points) {
    if (
      !point ||
      !Number.isSafeInteger(point.frame) ||
      point.frame <= previous ||
      point.frame >= 3600 * fps ||
      !unit(point.x) ||
      !unit(point.y) ||
      (point.cut !== undefined && point.cut !== true) ||
      Object.keys(point).some((key) => !['frame', 'x', 'y', 'cut'].includes(key))
    )
      throw Error(invalid);
    previous = point.frame;
  }
  return track;
}

function interpolate(left, right, frame) {
  if (!right || right.cut || frame <= left.frame) return { x: left.x, y: left.y };
  const t = (frame - left.frame) / (right.frame - left.frame);
  return { x: left.x + (right.x - left.x) * t, y: left.y + (right.y - left.y) * t };
}
export function sampleFraming(track, frame) {
  const { points } = track;
  const index = points.findLastIndex((p) => p.frame <= frame);
  return interpolate(points[Math.max(index, 0)], points[index + 1], frame);
}

// 先限制相机速度，再按最大偏差补点。保留每个硬切和切前机位，避免插值扫过无关画面。
export function planFraming(samples, pace, fps) {
  const settings = { steady: [0.026, 0.24, 0.51], normal: [0.014, 0.58, 0.28], fast: [0.006, 1.2, 0.12] };
  if (!Object.hasOwn(settings, pace) || !samples.length) throw Error(invalid);
  const [dead, velocity, lag] = settings[pace];
  const filtered = [];
  const keep = new Set([0, samples.length - 1]);
  for (const [index, { frame, x, y, confidence, cut }] of samples.entries()) {
    const previous = filtered.at(-1);
    if (
      !unit(x) ||
      !unit(y) ||
      !unit(confidence) ||
      !Number.isSafeInteger(frame) ||
      (previous && previous.frame >= frame)
    )
      throw Error(invalid);
    // 仅前后样本相互支持时滤掉一个离群点。不能让切镜后的画面反向影响上一镜。
    const before = samples[index - 1],
      after = samples[index + 1];
    const spike =
      before &&
      after &&
      !cut &&
      !after.cut &&
      before.confidence >= 0.18 &&
      after.confidence >= 0.18 &&
      Math.hypot(before.x - after.x, before.y - after.y) < 0.055 &&
      Math.hypot(x - before.x, y - before.y) > 0.15;
    const reliable = confidence >= 0.18 && !spike;
    if (!previous || cut) {
      if (previous) {
        keep.add(filtered.length - 1);
        keep.add(filtered.length);
      }
      filtered.push({
        frame,
        x: reliable ? round(x) : 0.5,
        y: reliable ? round(y) : 0.5,
        ...(cut && previous ? { cut: true } : {}),
      });
      continue;
    }
    const dt = (frame - previous.frame) / fps;
    const move = (start, target) => {
      const delta = target - start;
      if (!reliable || Math.abs(delta) <= dead) return start;
      const distance = Math.min(Math.abs(delta) * (1 - Math.exp(-dt / lag)), velocity * dt);
      return round(start + Math.sign(delta) * distance);
    };
    filtered.push({ frame, x: move(previous.x, x), y: move(previous.y, y) });
  }
  if (keep.size > 32) throw Error('切镜过多，请分割片段后重新构图。');
  while (keep.size < 32) {
    const anchors = [...keep].sort((a, b) => a - b);
    let worst = 0.003,
      chosen = -1;
    for (let i = 1; i < anchors.length; i++) {
      const start = anchors[i - 1],
        end = anchors[i];
      for (let j = start + 1; j < end; j++) {
        const point = filtered[j];
        const line = interpolate(filtered[start], filtered[end], point.frame);
        const error = Math.hypot(point.x - line.x, point.y - line.y);
        if (error > worst) {
          worst = error;
          chosen = j;
        }
      }
    }
    if (chosen < 0) break;
    keep.add(chosen);
  }
  return validateFraming({ points: filtered.filter((_, i) => keep.has(i)) }, fps);
}

// 将焦点转换为实际留在画面内的裁切窗口。预览叠框和图文绑定共用此函数。
export function framingWindow(focus, sourceAspect, targetAspect) {
  const width = Math.min(1, targetAspect / sourceAspect),
    height = Math.min(1, sourceAspect / targetAspect);
  return {
    left: Math.max(0, Math.min(1 - width, focus.x - width / 2)),
    top: Math.max(0, Math.min(1 - height, focus.y - height / 2)),
    width,
    height,
  };
}
