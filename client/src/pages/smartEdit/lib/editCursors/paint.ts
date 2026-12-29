// 在透明工作区图层绘制光标、拖拽反馈与动作标签。这里不持有工程写入入口。
import { labels, sampleCursor, type CursorKind, type CursorSlot } from './index';
import type { Anchor, Box, Point, Stage } from './anchors';

const colors: Record<CursorKind, string> = {
  caption: '#bf9aff',
  style: '#d5a6ff',
  transcript: '#ba9aff',
  cut: '#63bdff',
  split: '#6acaff',
  volume: '#65e4b7',
  effects: '#ffad66',
  overlay: '#ffa46b',
  import: '#ffe279',
};
const agentColors: Record<string, string> = {
  Claude: '#ffa476',
  ChatGPT: '#70e4c6',
  Codex: '#88c6ff',
  Cursor: '#e1dbfd',
  Gemini: '#c3a1ff',
};
const ease = (x: number) => x * x * (3 - 2 * x);
const mix = (p: Point, q: Point, t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));

function fly(from: Point, to: Point, t: number, index: number) {
  const point = mix(from, to, t);
  const length = Math.min(125, Math.hypot(to.x - from.x, to.y - from.y) * 0.26);
  const arc = Math.sin(t * Math.PI) * length;
  const angle = 2.39996 * index + 0.7;
  return { x: point.x + Math.cos(angle) * arc, y: point.y + Math.sin(angle) * arc * 0.6 };
}
function rounded(c: CanvasRenderingContext2D, r: Box, radius: number) {
  c.beginPath();
  c.roundRect(r.x, r.y, r.width, r.height, radius);
}
function ripple(c: CanvasRenderingContext2D, p: Point, k: number, color: string) {
  if (k < 0 || k >= 1) return;
  c.save();
  c.strokeStyle = color;
  c.lineWidth = 2 * (1 - k) + 0.5;
  c.globalAlpha = 0.9 * (1 - k);
  c.beginPath();
  c.arc(p.x, p.y, 4 + 24 * (1 - (1 - k) ** 3), 0, Math.PI * 2);
  c.stroke();
  c.restore();
}

function feedback(c: CanvasRenderingContext2D, slot: CursorSlot, anchor: Anchor, t: number, color: string) {
  const { grab, drop, region } = anchor;
  const u = clamp((t - slot.grab) / (slot.release - slot.grab), 0, 1);
  const point = mix(grab, drop, ease(u));
  const opacity = clamp((t - slot.grab + 120) / 120, 0, 1) * clamp(1 - (t - slot.release) / 410, 0, 1);
  if (!opacity) return;
  c.save();
  c.globalAlpha = opacity;
  c.strokeStyle = color;
  c.lineWidth = 1.8;
  const kind = slot.step.kind;
  if (kind === 'cut' || kind === 'split') {
    const r = {
      x: Math.min(grab.x, drop.x),
      y: region.y,
      width: Math.max(3, Math.abs(grab.x - drop.x)),
      height: region.height,
    };
    c.fillStyle = color + '35';
    if (kind === 'cut') {
      c.fillRect(drop.x, r.y, point.x - drop.x, r.height);
      c.save();
      c.beginPath();
      c.rect(drop.x, r.y, point.x - drop.x, r.height);
      c.clip();
      c.strokeStyle = color + '96';
      c.lineWidth = 1;
      c.beginPath();
      for (let x = drop.x - r.height; x < r.x + r.width + r.height; x += 7) {
        c.moveTo(x, r.y + r.height);
        c.lineTo(x + r.height, r.y);
      }
      c.stroke();
      c.restore();
    }
    c.beginPath();
    c.moveTo(drop.x, r.y - 3);
    c.lineTo(drop.x, r.y + r.height + 3);
    c.stroke();
    c.fillStyle = color;
    c.fillRect(point.x - 2, r.y, 4, kind === 'cut' ? r.height : r.height * u);
  } else {
    rounded(c, region, 7);
    c.fillStyle = color + '2b';
    c.fill();
    c.stroke();
    if (kind === 'volume') {
      const level = clamp(point.y, region.y + 1, region.y + region.height - 1);
      c.beginPath();
      c.moveTo(region.x, level);
      c.lineTo(region.x + region.width, level);
      c.stroke();
    } else if (kind === 'overlay' || kind === 'import') {
      const w = Math.max(36, Math.min(region.width, 94)),
        h = Math.min(44, region.height);
      rounded(c, { x: point.x - w / 2, y: point.y - h / 2, width: w, height: h }, 6);
      c.fillStyle = color + '77';
      c.fill();
      c.stroke();
      c.fillStyle = '#18212cca';
      for (let x = point.x - w / 2 + 4; x < point.x + w / 2 - 3; x += 8) {
        c.fillRect(x, point.y - h / 2 + 3, 4, 2);
        c.fillRect(x, point.y + h / 2 - 5, 4, 2);
      }
    } else {
      c.fillStyle = color;
      c.fillRect(grab.x, point.y + 7, point.x - grab.x, 2);
    }
  }
  c.restore();
  ripple(c, grab, (t - slot.grab) / 390, color);
  ripple(c, drop, (t - slot.release) / 420, color);
}
function arrow(c: CanvasRenderingContext2D, point: Point, scale: number, color: string) {
  c.save();
  c.translate(point.x, point.y);
  c.scale(scale, scale);
  c.fillStyle = color;
  c.strokeStyle = '#141b2b';
  c.lineWidth = 2.3;
  c.lineJoin = 'round';
  c.shadowColor = '#0007';
  c.shadowBlur = 6;
  c.shadowOffsetY = 3;
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(3.8, 20.5);
  c.lineTo(8.6, 15.7);
  c.lineTo(12.1, 23);
  c.lineTo(16, 21.1);
  c.lineTo(12.4, 14.1);
  c.lineTo(19.6, 13.4);
  c.closePath();
  c.stroke();
  c.fill();
  c.restore();
}
function badge(
  c: CanvasRenderingContext2D,
  title: string,
  color: string,
  p: Point,
  stage: Stage,
  placed: Box[],
  logo: HTMLImageElement | null
) {
  c.font = '600 12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  const showLogo = logo?.complete && logo.naturalWidth > 0;
  const textOffset = showLogo ? 27 : 9;
  const width = Math.ceil(c.measureText(title).width) + textOffset + 10;
  for (const dy of [19, -32, 48, -61, 77, -90]) {
    const x = clamp(p.x + width + 26 > stage.width ? p.x - width - 5 : p.x + 14, 6, stage.width - width - 6);
    const y = p.y + dy;
    if (
      y < 4 ||
      y + 24 > stage.height - 3 ||
      placed.some((r) => r.x < x + width + 4 && r.x + r.width + 4 > x && r.y < y + 26 && r.y + 26 > y)
    )
      continue;
    const box = { x, y, width, height: 23 };
    placed.push(box);
    rounded(c, box, 8);
    c.fillStyle = color;
    c.shadowColor = '#0004';
    c.shadowBlur = 10;
    c.shadowOffsetY = 3;
    c.fill();
    c.shadowBlur = 0;
    c.shadowOffsetY = 0;
    c.shadowColor = 'transparent';
    c.fillStyle = '#101821';
    c.textBaseline = 'middle';
    if (showLogo) c.drawImage(logo, x + 5, y + 4, 16, 16);
    c.fillText(title, x + textOffset, y + 12);
    break;
  }
}
export function paintFrame(
  c: CanvasRenderingContext2D,
  stage: Stage,
  slots: CursorSlot[],
  time: number,
  agent?: string,
  parked?: Point,
  logo: HTMLImageElement | null = null
) {
  c.clearRect(0, 0, stage.width, stage.height);
  const placed: Box[] = [];
  let count = 0;
  for (const [index, slot] of slots.entries()) {
    const sample = sampleCursor(slot, time);
    if (!sample || (agent && index < slots.length - 1 && time === slot.finish)) continue;
    count++;
    const { step } = slot,
      anchor = stage.anchors[index];
    const color = agent
      ? (agentColors[agent] ?? '#91ceff')
      : slot.edge === 'left'
        ? '#87dcff'
        : colors[step.kind];
    const start = agent
      ? ((index === 0 ? parked : stage.anchors[index - 1].drop) ?? stage.origin)
      : stage.origin;
    const { grab, drop } = anchor;
    const phase = sample.stage;
    const t = ease(sample.progress);
    const location = (k: number) => {
      if (phase === 'fly') return fly(start, grab, k, index);
      if (phase === 'drag') return mix(grab, drop, k);
      if (phase === 'park' || agent) return drop;
      return fly(drop, stage.origin, k, index + 3);
    };
    const p = location(t);
    const point = { x: clamp(p.x, 3, stage.width - 20), y: clamp(p.y, 2, stage.height - 25) };
    feedback(c, slot, anchor, time, color);
    c.save();
    const appearing = index > 0 && agent ? 1 : clamp((time - slot.begin) / 118, 0, 1);
    const exiting = phase === 'return' && !agent ? clamp((t - 0.62) / 0.38, 0, 1) : 0;
    c.globalAlpha = appearing * (1 - exiting);
    if (phase === 'fly' || phase === 'return') {
      c.lineWidth = 1.6;
      c.lineCap = 'round';
      const tail = location(Math.max(0, t - 0.12));
      const gradient = c.createLinearGradient(tail.x, tail.y, point.x, point.y);
      gradient.addColorStop(0, color + '00');
      gradient.addColorStop(1, color + 'ad');
      c.strokeStyle = gradient;
      c.beginPath();
      c.moveTo(tail.x, tail.y);
      for (let j = 1; j <= 8; j++) {
        const q = location(Math.max(0, t - 0.12 + 0.015 * j));
        c.lineTo(q.x, q.y);
      }
      c.stroke();
    }
    arrow(c, point, (0.54 + 0.46 * appearing) * (1 - exiting * 0.45) * (phase === 'drag' ? 0.87 : 1), color);
    const value =
      step.kind === 'volume' &&
      step.volume !== undefined &&
      phase === 'drag' &&
      step.previousVolume !== undefined
        ? Math.round((step.previousVolume + (step.volume - step.previousVolume) * t) * 10) / 10
        : step.volume;
    const title =
      slot.edge === 'left'
        ? '定位切点'
        : slot.edge === 'right'
          ? '收拢片段'
          : step.kind === 'volume' && value !== undefined
            ? `音量 ${value} dB`
            : step.count
              ? `${labels[step.kind]} · ${step.count} 句`
              : labels[step.kind];
    if (phase !== 'return' || agent || t < 0.33)
      badge(c, agent ? agent + ' · ' + title : title, color, point, stage, placed, logo);
    c.restore();
  }
  return count;
}
export function paintParked(
  c: CanvasRenderingContext2D,
  stage: Stage,
  point: Point,
  agent: string,
  logo: HTMLImageElement | null
) {
  c.clearRect(0, 0, stage.width, stage.height);
  const color = agentColors[agent] ?? '#91ceff';
  arrow(c, point, 0.86, color);
  badge(c, agent, color, point, stage, [], logo);
}
