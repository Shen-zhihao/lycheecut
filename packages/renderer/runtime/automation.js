/** Global source-time envelopes. Source-time speed interpolation and integration
 * follow the design reviewed in OpenReel's MIT speed-engine; this smaller module
 * serves the existing MLT and HTML runtimes without importing another editor.
 */
export const SPEED_MIN = 0.25,
  SPEED_MAX = 4,
  GAIN_MAX = 2;
export function normalizeAutomation(value) {
  if (value === undefined || value === null) return { version: 1, points: [{ at: 0, speed: 1, gain: 1 }] };
  if (!value || value.version !== 1 || !Array.isArray(value.points) || value.points.length > 1000)
    throw Error('速度音量曲线格式无效，最多 1000 个控制点');
  const points = value.points
    .map((point) => {
      if (
        !point ||
        !Number.isFinite(point.at) ||
        point.at < 0 ||
        point.at > 7200 ||
        !Number.isFinite(point.speed) ||
        point.speed < SPEED_MIN ||
        point.speed > SPEED_MAX ||
        !Number.isFinite(point.gain) ||
        point.gain < 0 ||
        point.gain > GAIN_MAX
      )
        throw Error('控制点须为有效时间、0.25～4 倍速及 0～200% 音量');
      return { at: point.at, speed: point.speed, gain: point.gain };
    })
    .sort((a, b) => a.at - b.at);
  if (points.some((point, i) => i && point.at === points[i - 1].at)) throw Error('同一时间不能有重复控制点');
  if (!points.length || points[0].at > 0) points.unshift({ at: 0, speed: 1, gain: 1 });
  return { version: 1, points };
}
export function automationValue(points, sourceTime) {
  if (sourceTime <= points[0].at) return points[0];
  if (sourceTime >= points.at(-1).at) return points.at(-1);
  let left = 0,
    right = points.length - 1;
  while (right - left > 1) {
    const mid = (left + right) >> 1;
    if (points[mid].at <= sourceTime) left = mid;
    else right = mid;
  }
  const a = points[left],
    b = points[right],
    t = (sourceTime - a.at) / (b.at - a.at),
    smooth = t * t * (3 - 2 * t);
  return {
    at: sourceTime,
    speed: a.speed + (b.speed - a.speed) * smooth,
    gain: a.gain + (b.gain - a.gain) * smooth,
  };
}
export function hasAutomation(value) {
  return normalizeAutomation(value).points.some((point) => point.speed !== 1 || point.gain !== 1);
}
export function createTimeMap(value, sourceDuration, fps = 30) {
  if (
    !Number.isFinite(sourceDuration) ||
    sourceDuration < 0 ||
    sourceDuration > 7200 ||
    !Number.isFinite(fps) ||
    fps < 1 ||
    fps > 60
  )
    throw Error('曲线工程时长或帧率无效');
  const { points } = normalizeAutomation(value);
  // 恒速工程可直接换算。避免每次拖动都根据全片长度申请两张采样表。
  const speed = points[0].speed;
  if (points.every((point) => point.speed === speed)) {
    const clamp = (value, max) => {
      if (!Number.isFinite(value)) throw Error('定位时间无效');
      return Math.min(max, Math.max(0, value));
    };
    const duration = sourceDuration / speed;
    return {
      points,
      sourceDuration,
      duration,
      at: (time) => automationValue(points, time),
      toOutput: (time) => clamp(time, sourceDuration) / speed,
      toSource: (time) => clamp(time, duration) * speed,
    };
  }
  const steps = Math.max(1, Math.ceil(sourceDuration * fps * 4)),
    source = new Float64Array(steps + 1),
    output = new Float64Array(steps + 1);
  const dt = sourceDuration / steps;
  for (let i = 1; i <= steps; i++) {
    const a = (i - 1) * dt,
      b = i === steps ? sourceDuration : i * dt,
      mid = (a + b) / 2;
    source[i] = b;
    output[i] =
      output[i - 1] +
      ((b - a) / 6) *
        (1 / automationValue(points, a).speed +
          4 / automationValue(points, mid).speed +
          1 / automationValue(points, b).speed);
  }
  const duration = output[steps];
  function interpolate(xs, ys, time) {
    if (!Number.isFinite(time)) throw Error('定位时间无效');
    if (time <= 0 || sourceDuration === 0) return 0;
    if (time >= xs[steps]) return ys[steps];
    let low = 0,
      high = steps;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (xs[mid] <= time) low = mid;
      else high = mid;
    }
    return ys[low] + ((ys[high] - ys[low]) * (time - xs[low])) / (xs[high] - xs[low]);
  }
  return {
    points,
    sourceDuration,
    duration,
    at: (time) => automationValue(points, time),
    toOutput: (time) => interpolate(source, output, time),
    toSource: (time) => interpolate(output, source, time),
  };
}
export function setAutomationPoint(value, at, patch) {
  const { points } = normalizeAutomation(value),
    time = Math.round(at * 1e6) / 1e6,
    current = automationValue(points, time);
  const next = points.filter((p) => Math.abs(p.at - time) > 1e-6);
  next.push({ at: time, speed: patch.speed ?? current.speed, gain: patch.gain ?? current.gain });
  return normalizeAutomation({ version: 1, points: next });
}
export function removeAutomationPoint(value, at) {
  return normalizeAutomation({
    version: 1,
    points: normalizeAutomation(value).points.filter((p) => Math.abs(p.at - at) > 1e-6),
  });
}
// Editing can extend a timeline past its previous end. Playback stays clamped;
// pointer/property calculations extrapolate using the final held speed.
export function extendedSource(map, time) {
  return time > map.duration
    ? map.sourceDuration + (time - map.duration) * map.at(map.sourceDuration).speed
    : map.toSource(time);
}
export function extendedOutput(map, time) {
  return time > map.sourceDuration
    ? map.duration + (time - map.sourceDuration) / map.at(map.sourceDuration).speed
    : map.toOutput(time);
}
