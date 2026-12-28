// 模板工具函数：缓动、关键帧、确定性随机数、参数解析。
// 运行时通过 ctx.kit 传给模板，模板包不直接 import 运行时文件。

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, p) => a + (b - a) * p;

export const ease = {
  linear: (p) => p,
  inCubic: (p) => p * p * p,
  outCubic: (p) => 1 - Math.pow(1 - p, 3),
  inOutCubic: (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
  outExpo: (p) => (p >= 1 ? 1 : 1 - Math.pow(2, -10 * p)),
  inOutExpo: (p) => (p <= 0 ? 0 : p >= 1 ? 1 : p < 0.5 ? Math.pow(2, 20 * p - 10) / 2 : (2 - Math.pow(2, -20 * p + 10)) / 2),
  outBack: (p) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
  },
};

/** t 在 [start, start+dur] 内的进度（0～1），可选缓动。 */
export function progress(t, start, dur, fn = ease.linear) {
  if (dur <= 0) return t >= start ? 1 : 0;
  return fn(clamp((t - start) / dur));
}

/** 关键帧插值：frames = [[时间, 数值, 缓动名?], ...]，缓动作用于到达该帧的那一段。 */
export function keyframes(t, frames) {
  if (t <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    const [t1, v1, e] = frames[i];
    if (t <= t1) {
      const [t0, v0] = frames[i - 1];
      const fn = ease[e] || ease.inOutCubic;
      return lerp(v0, v1, fn((t - t0) / (t1 - t0 || 1)));
    }
  }
  return frames[frames.length - 1][1];
}

/** 多个时间段的“进入程度”（0～1），进出各有 trans 秒的过渡。 */
export function rangesAmount(t, ranges, trans) {
  let m = 0;
  for (const [a, b] of ranges) {
    const tr = Math.min(trans, (b - a) / 2);
    const up = progress(t, a, tr, ease.inOutCubic);
    const down = 1 - progress(t, b - tr, tr, ease.inOutCubic);
    m = Math.max(m, Math.min(up, down));
  }
  return m;
}

/** 确定性随机数（mulberry32）。同一种子永远得到同一序列。 */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function strSeed(s) {
  let h = 2166136261;
  for (const ch of String(s)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 解析字幕：每行“开始秒 结束秒 文字”。 */
export function parseCues(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(.+)$/);
    if (m) out.push({ start: +m[1], end: +m[2], text: m[3].trim() });
  }
  return out.sort((x, y) => x.start - y.start);
}

/** 解析时间段：每行“开始秒 结束秒”。 */
export function parseRanges(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
    if (m && +m[2] > +m[1]) out.push([+m[1], +m[2]]);
  }
  return out;
}

/**
 * 把 el 的字号从 baseSize 往下缩，直到 measureEl 的内容宽度不超过 maxWidth（只缩不放）。
 * measureEl 要是按内容撑开宽度的元素（inline-block、flex 行等）；省略时用 el 本身（el 需 nowrap 且宽度不小于 maxWidth）。
 */
export function fitText(el, maxWidth, baseSize, minSize = 12, measureEl = el) {
  let size = baseSize;
  el.style.fontSize = size + 'px';
  while (measureEl.scrollWidth > maxWidth && size > minSize) {
    size -= 2;
    el.style.fontSize = size + 'px';
  }
  return size;
}
