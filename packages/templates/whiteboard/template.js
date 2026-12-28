// 手绘白板：把内容展开成“一支笔的操作序列”，renderFrame(t) 只根据 t 计算笔的进度。
import { ICONS } from './icons.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const SPEED = 800, CHAR_F = 3, GAP_F = 6, FILL_F = 8, ICON = 2.05, PANEL = 900, TOP = 170;
const END_WAIT = 24, ZOOM = 40, HOLD = 60;

export function parseSteps(v) {
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
}
const lenOf = (d) => { const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); return p.getTotalLength() || 1; };
const iconOf = (k) => ICONS[k] || ICONS.bulb;
const textDur = (s) => (Array.from(String(s || '')).length * CHAR_F) / 30;

// 笔画几何（纸面坐标）。duration 与 create 共用，保证时长一致。
function layout(params) {
  const steps = parseSteps(params.steps);
  const ops = [];
  const titleLen = Array.from(String(params.title || '')).length;
  ops.push({ kind: 'text', role: 'title', text: params.title, x: 170, y: TOP, size: 88 });
  ops.push({ kind: 'line', d: `M170 ${TOP + 106} C 360 ${TOP + 96} 560 ${TOP + 116} ${Math.min(980, 190 + titleLen * 52)} ${TOP + 102}`, color: 'accent' });
  let y = TOP + 200;
  steps.forEach((s, i) => {
    ops.push({ kind: 'text', text: s.text, x: 170, y, size: 72 });
    const ix = 540 - 100 * ICON, iy = y + 110;
    const icon = iconOf(s.icon);
    const fill = s.fill === true;
    icon.paths.forEach((d, k) => ops.push({ kind: 'icon', d, ox: ix, oy: iy, scale: ICON, fillAfter: fill && k === icon.paths.length - 1, step: i }));
    const ny = iy + 200 * ICON + 34;
    const note = String(s.note || '');
    const noteW = Array.from(note).reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 66 : 27), 0);
    const nx = 540 - noteW / 2;
    if (s.mark === 'highlight' && note) ops.push({ kind: 'line', d: `M${nx - 16} ${ny + 44} L${nx + noteW + 16} ${ny + 40}`, color: 'marker', width: 56 });
    if (note) ops.push({ kind: 'text', text: note, x: nx, y: ny, size: 66, color: s.mark === 'ring' ? 'accent' : 'pen' });
    if (s.mark === 'ring' && note) { const cx = 540, cy = ny + 36, rx = noteW / 2 + 54, ry = 62; ops.push({ kind: 'line', d: `M${cx - rx} ${cy} C ${cx - rx} ${cy - ry * 1.3} ${cx + rx} ${cy - ry * 1.3} ${cx + rx} ${cy} C ${cx + rx} ${cy + ry * 1.25} ${cx - rx + 8} ${cy + ry * 1.3} ${cx - rx - 10} ${cy - 8}`, color: 'accent' }); }
    if (i < steps.length - 1) { const ay = ny + 112; ops.push({ kind: 'line', d: `M540 ${ay} C 500 ${ay + 40} 590 ${ay + 72} 540 ${ay + 112} M516 ${ay + 86} L540 ${ay + 114} L566 ${ay + 88}`, color: 'pen' }); }
    y += PANEL;
  });
  let cursor = 0;
  for (const op of ops) {
    if (op.kind === 'text') op.len = 0, op.dur = textDur(op.text);
    else { op.len = lenOf(op.d) * (op.scale || 1); op.dur = op.len / SPEED; }
    op.start = cursor;
    op.end = cursor + op.dur;
    cursor = op.end + GAP_F / 30 + (op.fillAfter ? FILL_F / 30 : 0);
  }
  return { ops, steps, writeEnd: cursor, height: y - 40 };
}

export function duration(params) { return layout(params).writeEnd + (END_WAIT + ZOOM + HOLD) / 30; }

export function create({ root, params, kit }) {
  const { clamp, ease, rng, strSeed } = kit;
  const { ops, steps, writeEnd, height } = layout(params);
  const colors = { pen: params.color_pen, accent: params.color_accent, marker: params.color_marker };
  const sheetH = Math.max(1920, height + 200);
  const el = (cls, parent) => { const n = document.createElement('div'); n.className = cls; parent.appendChild(n); return n; };
  const svgEl = (tag, attrs, parent) => { const n = document.createElementNS(SVGNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent.appendChild(n); return n; };

  const box = el('wb', root);
  box.style.background = params.color_paper;
  const sheet = el('wb-sheet', box);
  sheet.style.height = sheetH + 'px';
  sheet.style.background = `linear-gradient(90deg, transparent 131px, #EFB9AE 131px 134px, transparent 134px), repeating-linear-gradient(0deg, transparent 0 63px, #EADFCB 63px 66px)`;
  const s = svgEl('svg', { width: 1080, height: sheetH }, sheet);
  // 填色层在线稿下面
  const under = svgEl('g', {}, s);
  const iconFills = new Map();
  steps.forEach((st, i) => {
    if (st.fill !== true) return;
    const icon = iconOf(st.icon);
    const op = ops.find((o) => o.kind === 'icon' && o.step === i);
    const [bx, by, br] = icon.blob;
    const r = rng(strSeed(st.icon + i));
    const pts = Array.from({ length: 12 }, (_, k) => { const a = (k / 12) * Math.PI * 2; const rr = br * (0.92 + r() * 0.16); return [bx + Math.cos(a) * rr, by + Math.sin(a) * rr]; });
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    pts.forEach((p, k) => { const n = pts[(k + 1) % 12]; d += ` Q${p[0]} ${p[1]} ${(p[0] + n[0]) / 2} ${(p[1] + n[1]) / 2}`; });
    iconFills.set(i, svgEl('path', { d: d + 'Z', fill: st.color || '#FFD9A0', transform: `translate(${op.ox} ${op.oy}) scale(${ICON})`, opacity: 0 }, under));
  });
  const over = svgEl('g', { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, s);

  for (const op of ops) {
    if (op.kind === 'text') {
      const n = el('wb-text', sheet);
      n.style.cssText += `left:${op.x}px;top:${op.y}px;font-size:${op.size}px;color:${colors[op.color] || colors.pen}`;
      op.chars = Array.from(String(op.text || '')).map((c) => { const sp = document.createElement('span'); sp.textContent = c; n.appendChild(sp); return sp; });
      op.node = n;
      op.w = n.offsetWidth;
      continue;
    }
    const p = svgEl('path', { d: op.d, stroke: colors[op.color] || colors.pen, 'stroke-width': op.width || (op.kind === 'icon' ? 6 / ICON : 6) }, over);
    if (op.width) under.appendChild(p);
    if (op.kind === 'icon') p.setAttribute('transform', `translate(${op.ox} ${op.oy}) scale(${ICON})`);
    const raw = p.getTotalLength() || 1;
    p.style.strokeDasharray = `${raw} ${raw}`;
    p.style.strokeDashoffset = String(raw);
    op.p = p; op.raw = raw;
  }

  const pencil = svgEl('svg', { class: 'wb-pencil', viewBox: '0 0 1080 1920' }, box);
  const pg = svgEl('g', {}, pencil);
  svgEl('polygon', { points: '0,0 18,52 50,40', fill: '#F3D3A8' }, pg);
  svgEl('polygon', { points: '0,0 7,20 18,16', fill: '#3A3A3A' }, pg);
  svgEl('polygon', { points: '18,52 50,40 186,392 154,404', fill: '#F2C94C' }, pg);
  svgEl('polygon', { points: '34,46 50,40 186,392 170,398', fill: '#E3B02F' }, pg);
  svgEl('polygon', { points: '154,404 186,392 196,418 164,430', fill: '#BFC4CB' }, pg);
  svgEl('polygon', { points: '164,430 196,418 204,440 172,452', fill: '#EF8FA0' }, pg);

  const posAt = (t) => {
    let last = { x: 170, y: TOP + 40 };
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (t < op.start) {
        const pEnd = i ? ops[i - 1].end : 0;
        const a = i ? endPoint(ops[i - 1]) : last;
        const b = startPoint(op);
        const m = clamp((t - pEnd) / Math.max(1e-3, op.start - pEnd));
        return { x: a.x + (b.x - a.x) * m, y: a.y + (b.y - a.y) * m };
      }
      if (t <= op.end) return pointOn(op, clamp((t - op.start) / Math.max(1e-3, op.dur)));
      last = endPoint(op);
    }
    return last;
  };
  const toSheet = (op, pt) => (op.kind === 'icon' ? { x: op.ox + pt.x * ICON, y: op.oy + pt.y * ICON } : pt);
  function pointOn(op, p) {
    if (op.kind === 'text') { const x = op.x + op.w * p; return { x, y: op.y + op.size * 0.8 }; }
    return toSheet(op, op.p.getPointAtLength(op.raw * p));
  }
  const startPoint = (op) => pointOn(op, 0);
  const endPoint = (op) => pointOn(op, 1);

  const camAt = (t) => {
    let sum = 0;
    for (let i = -3; i <= 3; i++) sum += posAt(clamp(t + (i * 0.35) / 3, 0, writeEnd)).y;
    return clamp(sum / 7 - 960, 0, sheetH - 1920);
  };

  function renderFrame(t) {
    for (const op of ops) {
      const p = clamp((t - op.start) / Math.max(1e-3, op.dur));
      if (op.kind === 'text') {
        const total = op.chars.length;
        op.chars.forEach((c, i) => {
          const a = clamp(p * total - i);
          c.style.clipPath = a <= 0 ? 'inset(0 100% 0 0)' : a >= 1 ? 'none' : `inset(0 ${(100 * (1 - a)).toFixed(1)}% 0 0)`;
        });
      } else {
        op.p.style.strokeDashoffset = (op.raw * (1 - p)).toFixed(2);
        op.p.style.visibility = p > 0 ? 'visible' : 'hidden';
        if (op.fillAfter) iconFills.get(op.step).setAttribute('opacity', clamp((t - op.end) / (FILL_F / 30)));
      }
    }
    const zoomP = ease.inOutCubic(clamp((t - writeEnd - END_WAIT / 30) / (ZOOM / 30)));
    const cam = camAt(t);
    const fit = Math.min(1, 1820 / sheetH);
    const scale = 1 + (fit - 1) * zoomP;
    const y = -cam * (1 - zoomP) + 50 * zoomP;
    sheet.style.transform = `translateY(${y}px) scale(${scale})`;
    const on = t <= writeEnd + END_WAIT / 30;
    pencil.style.display = on ? '' : 'none';
    if (on) { const tip = posAt(t); pg.setAttribute('transform', `translate(${tip.x} ${tip.y + y})`); }
  }
  return { renderFrame };
}
