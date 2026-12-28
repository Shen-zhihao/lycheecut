// 竖屏数据阶梯：renderFrame(t) 是 t 的纯函数，所有数字来自参数。
const SVGNS = 'http://www.w3.org/2000/svg';
const INTRO = 60 / 30;
const OUTRO = 159 / 30;
const L = 110, R = 960, BASE = 1530, TOP = 640;

export function parsePoints(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/\r?\n/).map((line) => line.split('|').map((s) => Number(s.trim())));
  return list.map((p) => (Array.isArray(p) ? { x: p[0], v: p[1] } : p)).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.v)).sort((a, b) => a.x - b.x);
}
export function duration(params) {
  const pts = parsePoints(params.points);
  if (pts.length < 2) return INTRO + OUTRO;
  return INTRO + (pts[pts.length - 1].x - pts[0].x) / Math.max(1, Number(params.speed) || 28) + OUTRO;
}

export function create({ root, params, kit, duration: total }) {
  const { clamp, progress, ease } = kit;
  const pts = parsePoints(params.points);
  const speed = Math.max(1, Number(params.speed) || 28);
  const crawl = pts.length > 1 ? (pts[pts.length - 1].x - pts[0].x) / speed : 0;
  const crawlEnd = INTRO + crawl;
  const step = Math.max(1, Number(params.tick_step) || 50);
  const x0 = Math.floor(pts[0].x / step) * step;
  const startSpan = Math.max(step * 2, (pts[1] ? pts[1].x - pts[0].x : step) * 0.9);
  const stepAt = pts.map((p) => INTRO + (p.x - pts[0].x) / speed);
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

  const el = (tag, cls, parent, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
  const svgEl = (tag, attrs, parent) => { const n = document.createElementNS(SVGNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent.appendChild(n); return n; };

  const box = el('div', 'ds', root);
  box.style.background = params.color_paper;
  box.style.color = params.color_ink;
  const s = svgEl('svg', { viewBox: '0 0 1080 1920' }, box);
  const defs = svgEl('defs', {}, s);
  const grad = svgEl('radialGradient', { id: 'ds-glow' }, defs);
  svgEl('stop', { offset: '0', 'stop-color': params.color_accent, 'stop-opacity': '.42' }, grad);
  svgEl('stop', { offset: '1', 'stop-color': params.color_accent, 'stop-opacity': '0' }, grad);
  const area = svgEl('path', { fill: params.color_fill }, s);
  svgEl('line', { x1: L, x2: R + 60, y1: BASE, y2: BASE, stroke: params.color_ink, 'stroke-width': 3 }, s);
  const line = svgEl('path', { fill: 'none', stroke: params.color_ink, 'stroke-width': 5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, s);
  const firstRun = svgEl('path', { fill: 'none', stroke: params.color_ink, 'stroke-width': 11, 'stroke-linecap': 'round' }, s);
  const lastRun = svgEl('path', { fill: 'none', stroke: params.color_accent, 'stroke-width': 8, 'stroke-linecap': 'round' }, s);
  const glow = svgEl('circle', { r: 52, fill: 'url(#ds-glow)' }, s);
  const dot = svgEl('circle', { r: 11, fill: params.color_accent }, s);

  const ticks = [];
  for (let y = x0; y <= pts[pts.length - 1].x + step; y += step) { const n = el('div', 'ds-tick', box, String(y)); n.style.top = BASE + 14 + 'px'; n.style.color = '#8A8478'; ticks.push({ y, n }); }
  const labels = pts.map((p) => { const n = el('div', 'ds-lab', box); const b = el('b', '', n, fmt(p.v) + params.unit_short); const sub = el('span', '', n, String(p.x)); sub.style.cssText = 'font-size:24px;color:#8A8478'; return { n, b }; });
  const runs = pts.slice(1).map((p, i) => ({ n: el('div', 'ds-run', box), gap: p.x - pts[i].x }));

  const t1 = el('div', 'ds-t ds-small', box); t1.style.cssText += 'top:170px;font-size:34px;color:#8A8478';
  const big = el('div', 'ds-t ds-big', box); big.style.cssText += 'top:220px;font-size:150px';
  const t2 = el('div', 'ds-t ds-big', box); t2.style.cssText += 'top:384px;font-size:88px';
  const t3 = el('div', 'ds-t ds-small', box); t3.style.cssText += 'top:384px;font-size:34px';
  const foot = el('div', 'ds-t ds-small', box); foot.style.cssText += 'top:1630px;font-size:26px;color:#8A8478';

  const stepsDone = (t) => { let n = 0; while (n < pts.length && stepAt[n] <= t + 1e-6) n++; return n; };
  const vMaxAt = (t) => {
    const n = clamp(stepsDone(t), 1, pts.length);
    const target = (i) => Math.max(pts[0].v * 1.8, pts[Math.max(i - 1, 0)].v * 1.2);
    return target(n - 1) + (target(n) - target(n - 1)) * progress(t, stepAt[n - 1], 10 / 30, ease.outCubic);
  };

  function renderFrame(t) {
    const cur = pts[0].x + clamp(t - INTRO, 0, crawl) * speed;
    const span = Math.max(startSpan, (cur - x0) * 1.06);
    const X = (x) => L + ((x - x0) / span) * (R - L);
    const vMax = vMaxAt(t);
    const Y = (v) => BASE - (v / vMax) * (BASE - TOP);
    const n = clamp(stepsDone(t), 1, pts.length);
    let d = `M${X(pts[0].x).toFixed(1)} ${Y(pts[0].v).toFixed(1)}`;
    for (let i = 1; i < n; i++) d += ` H${X(pts[i].x).toFixed(1)} V${Y(pts[i].v).toFixed(1)}`;
    d += ` H${X(cur).toFixed(1)}`;
    line.setAttribute('d', d);
    area.setAttribute('d', `${d} V${BASE} H${X(pts[0].x).toFixed(1)} Z`);
    const hx = X(cur), hy = Y(pts[n - 1].v);
    for (const c of [glow, dot]) { c.setAttribute('cx', hx); c.setAttribute('cy', hy); }
    for (const { y, n: node } of ticks) { const x = X(y); const on = x >= L - 20 && x <= R + 50; node.style.display = on ? '' : 'none'; node.style.left = x + 'px'; }
    labels.forEach((l, i) => {
      const on = i < n;
      l.n.style.display = on ? '' : 'none';
      if (!on) return;
      const narrow = i > 0 && X(pts[i].x) - X(pts[i - 1].x) < 170;
      l.n.style.left = (narrow ? X(pts[i].x) - 150 : X(pts[i].x) + 4) + 'px';
      l.n.style.top = Y(pts[i].v) - 58 + 'px';
    });
    runs.forEach((r, i) => {
      const done = i + 1 < n || (i + 1 === n && cur > pts[i + 1 - 0].x - 1e-6);
      const active = i < n;
      r.n.style.display = active ? '' : 'none';
      if (!active) return;
      const a = X(pts[i].x), b = i + 1 < n ? X(pts[i + 1].x) : hx;
      const w = b - a;
      const known = i + 1 < n;
      const gap = known ? r.gap : Math.round(cur - pts[i].x);
      r.n.textContent = w >= 170 ? `${gap} ${params.gap_unit}` : String(gap);
      r.n.style.opacity = w < 30 ? 0 : 1;
      if (w >= 110) { r.n.style.left = a + w / 2 + 'px'; r.n.style.top = (Y(pts[i].v) + BASE) / 2 < Y(pts[i].v) + 56 ? Y(pts[i].v) + 40 + 'px' : Y(pts[i].v) + 46 + 'px'; r.n.style.fontSize = '40px'; }
      else { r.n.style.left = b + 26 + 'px'; r.n.style.top = (Y(pts[i].v) + Y(i + 1 < n ? pts[i + 1].v : pts[i].v)) / 2 + 'px'; r.n.style.fontSize = '22px'; }
    });

    const outroA = t >= crawlEnd + 9 / 30, outroB = t >= crawlEnd + 45 / 30, ended = t >= crawlEnd + 90 / 30;
    firstRun.style.display = outroA && pts[1] ? '' : 'none';
    lastRun.style.display = outroB && pts.length > 1 ? '' : 'none';
    if (pts[1]) firstRun.setAttribute('d', `M${X(pts[0].x)} ${Y(pts[0].v)} H${X(pts[1].x)}`);
    if (pts.length > 1) { const m = pts.length - 1; lastRun.setAttribute('d', `M${X(pts[m - 1].x)} ${Y(pts[m - 1].v)} H${X(pts[m].x)} V${Y(pts[m].v)}`); }

    if (t < INTRO) {
      t1.textContent = params.intro_kicker; big.textContent = String(pts[0].x); big.style.color = params.color_ink;
      t2.textContent = ''; t3.textContent = params.intro_sub; t3.style.color = params.color_ink;
    } else if (!outroA) {
      t1.textContent = params.label; big.textContent = `${fmt(pts[n - 1].v)} ${params.unit_long}`; big.style.color = params.color_ink;
      t2.textContent = String(Math.floor(cur)); t2.style.color = params.color_accent; t3.textContent = '';
    } else {
      t1.textContent = params.cmp_a_label; big.textContent = params.cmp_a_value;
      big.style.color = params.color_ink;
      t3.textContent = outroB ? params.cmp_b_label : ''; t3.style.top = '384px'; t3.style.color = params.color_ink;
      t2.textContent = outroB ? params.cmp_b_value : ''; t2.style.top = '430px'; t2.style.color = params.color_accent;
      return applyFoot(ended);
    }
    t2.style.top = '384px';
    applyFoot(false, t);
  }
  function applyFoot(ended) {
    foot.textContent = ended ? params.conclusion : params.footnote;
    foot.style.color = ended ? params.color_ink : '#8A8478';
    foot.style.fontWeight = ended ? 900 : 600;
    foot.style.fontSize = ended ? '48px' : '26px';
  }
  return { renderFrame };
}
