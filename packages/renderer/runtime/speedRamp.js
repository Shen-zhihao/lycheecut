// 按素材进度采样相对速度，累积每段耗时后归一化，使片段的入点、出点与占时固定。
import { automationValue, SPEED_MAX, SPEED_MIN } from './automation.js';

export const MAX_SPEED_POINTS = 32;

export function validateSpeedRamp(raw) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_SPEED_POINTS)
    throw Error(`自由变速曲线需要 2 至 ${MAX_SPEED_POINTS} 个节点。`);
  const points = [];
  let previous = -1;
  for (const point of raw) {
    if (
      !point ||
      typeof point !== 'object' ||
      Array.isArray(point) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(point)) ||
      Reflect.ownKeys(point).length !== 2 ||
      !Object.hasOwn(point, 'at') ||
      !Object.hasOwn(point, 'speed') ||
      !Number.isFinite(point.at) ||
      point.at < 0 ||
      point.at > 1 ||
      point.at <= previous ||
      !Number.isFinite(point.speed) ||
      point.speed < SPEED_MIN ||
      point.speed > SPEED_MAX
    )
      throw Error('曲线节点位置须严格递增，相对速度须在 0.25 至 4 倍之间。');
    points.push({ at: point.at, speed: point.speed });
    previous = point.at;
  }
  if (points[0].at !== 0 || previous !== 1) throw Error('自由变速曲线必须包含起点和终点。');
  return points;
}

function progress(t) {
  if (!Number.isFinite(t)) throw Error('片段变速进度无效。');
  return Math.min(1, Math.max(0, t));
}

function integrateRamp(raw) {
  const points = validateSpeedRamp(raw).map((point) => ({ ...point, gain: 1 }));
  if (points.every((point) => point.speed === points[0].speed)) return progress;
  // 与全局自动化共用速度插值。每两个节点独立用五点求积，极短的快慢变化也不跨过节点。
  const pace = (at) => 1 / automationValue(points, at).speed;
  function elapsed(a, b) {
    const step = (b - a) / 4;
    return (
      ((b - a) / 90) *
      (7 * (pace(a) + pace(b)) + 32 * (pace(a + step) + pace(b - step)) + 12 * pace((a + b) / 2))
    );
  }
  const samples = [{ at: 0, time: 0 }];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    const steps = a.speed === b.speed ? 1 : 128;
    for (let j = 1; j <= steps; j++) {
      const at = j === steps ? b.at : a.at + ((b.at - a.at) * j) / steps;
      const last = samples.at(-1);
      samples.push({ at, time: last.time + elapsed(last.at, at) });
    }
  }
  const duration = samples.at(-1).time;
  return (value) => {
    const t = progress(value);
    if (t === 0 || t === 1) return t;
    let left = 0,
      right = samples.length - 1;
    while (right - left > 1) {
      const mid = (left + right) >> 1;
      if (samples[mid].at <= t) left = mid;
      else right = mid;
    }
    const start = samples[left];
    return (start.time + elapsed(start.at, t)) / duration;
  };
}

export function createSpeedRamp(effects = {}) {
  const { ramp, speedRamp } = effects.disabled ? {} : effects;
  const bend = ramp === 'slowMiddle' ? -0.52 : ramp === 'fastMiddle' ? 0.52 : 0;
  let sourceToTimeline = progress;
  if (speedRamp !== undefined) sourceToTimeline = integrateRamp(speedRamp);
  else if (bend) {
    sourceToTimeline = (value) => {
      const t = progress(value);
      return t + (bend * Math.sin(2 * Math.PI * t)) / (2 * Math.PI);
    };
  }
  function timelineToSource(value) {
    const t = progress(value);
    if (t === 0 || t === 1 || sourceToTimeline === progress) return t;
    let left = 0,
      right = 1;
    for (let i = 0; i < 50; i++) {
      const mid = (left + right) / 2;
      if (sourceToTimeline(mid) < t) left = mid;
      else right = mid;
    }
    return (left + right) / 2;
  }
  return { sourceToTimeline, timelineToSource };
}

export function rampTime(points, t) {
  return createSpeedRamp({ speedRamp: points }).sourceToTimeline(t);
}

export function rampSource(points, t) {
  return createSpeedRamp({ speedRamp: points }).timelineToSource(t);
}
