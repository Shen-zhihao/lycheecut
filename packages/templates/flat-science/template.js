// 扁平科普动画：场景数据驱动，部件都是平色矢量；renderFrame(t) 是 t 的纯函数。
const SVGNS = 'http://www.w3.org/2000/svg';
const TRANS = 14 / 30, ENTER = 12 / 30, STAGGER = 3 / 30;
const BG = { sky: '#6CB2F0', space: '#1C0E59', sea: '#4E62D9', grid: '#4A1FC2' };

export function parseScenes(v) { if (Array.isArray(v)) return v; try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; } }
export function duration(params) { return Math.max(1, parseScenes(params.scenes).reduce((s, x) => s + (Number(x.dur) || 6), 0)); }

function bezier(x1, y1, x2, y2) {
  const f = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  return (x) => { if (x <= 0) return 0; if (x >= 1) return 1; let lo = 0, hi = 1; for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; if (f(x1, x2, m) < x) lo = m; else hi = m; } return f(y1, y2, (lo + hi) / 2); };
}
const OVERSHOOT = bezier(0.34, 1.56, 0.64, 1);

// 部件库：以 (0,0) 为中心
const PARTS = {
  rocket: `<path class="s a2" d="M-60 170 L-130 260 L-60 240Z M60 170 L130 260 L60 240Z"/><path class="s w" d="M-70 -150 Q0 -290 70 -150 L70 240 L-70 240Z"/><rect class="s c" x="-34" y="-250" width="68" height="40" rx="10"/><rect class="s a" x="-44" y="-120" width="88" height="320" rx="14"/><path class="a" d="M-40 270 Q0 370 40 270Z"/>`,
  earth: `<circle class="s c" r="140"/><path class="w" d="M-100 -40 q50 -50 100 -20 q30 40 -30 50 q-60 30 -70 -30z M40 40 q60 -20 80 20 q-20 50 -60 40 q-40 -30 -20 -60z"/>`,
  station: `<g class="s"><rect class="c" x="-260" y="-70" width="110" height="140"/><rect class="c" x="150" y="-70" width="110" height="140"/></g><rect class="s w" x="-150" y="-12" width="300" height="24"/><ellipse class="s b" rx="110" ry="70"/><rect class="s a" x="-36" y="-34" width="72" height="68" rx="12"/>`,
  cable: `<rect class="a" x="-7" y="-1100" width="14" height="2200"/>`,
  platform: `<rect class="s b" x="-260" y="-44" width="520" height="88" rx="20"/><rect class="s a" x="-200" y="-22" width="70" height="36" rx="8"/><rect class="s a" x="-100" y="-22" width="70" height="36" rx="8"/><rect class="s a" x="30" y="-22" width="70" height="36" rx="8"/><rect class="s a" x="130" y="-22" width="70" height="36" rx="8"/><rect class="s b" x="-40" y="-120" width="80" height="80"/>`,
  capsule: `<rect class="s b" x="-90" y="-130" width="180" height="260" rx="44"/><rect class="s c" x="-58" y="-90" width="116" height="90" rx="16"/><path class="a" d="M12 20 L-24 72 L0 72 L-12 112 L28 56 L4 56Z"/>`,
  person: `<rect class="s c" x="-34" y="-30" width="68" height="150" rx="26"/><circle class="s d" cy="-82" r="50"/><rect class="s c" x="-28" y="110" width="22" height="90" rx="10"/><rect class="s c" x="6" y="110" width="22" height="90" rx="10"/>`,
  coin: `<ellipse class="s a" rx="70" ry="26"/>`,
  cloud: `<path class="w" d="M-150 40 a60 60 0 0 1 20 -110 a80 80 0 0 1 150 -20 a60 60 0 0 1 110 30 a55 55 0 0 1 10 100z"/>`,
  sun: `<circle class="a" r="130"/>`,
  turbine: `<rect class="s w" x="-12" y="-20" width="24" height="320"/><g class="blades"><path class="s w" d="M0 0 L-16 -210 Q0 -240 16 -210Z"/><path class="s w" d="M0 0 L-16 -210 Q0 -240 16 -210Z" transform="rotate(120)"/><path class="s w" d="M0 0 L-16 -210 Q0 -240 16 -210Z" transform="rotate(240)"/></g><circle class="s a" r="20"/>`,
  house: `<path class="s d" d="M-120 -30 L0 -140 L120 -30Z"/><rect class="s w" x="-100" y="-30" width="200" height="150"/><rect class="s b" x="-30" y="30" width="60" height="90"/>`,
};

export function create({ root, params, kit }) {
  const { clamp, lerp, ease, rng, strSeed } = kit;
  const scenes = parseScenes(params.scenes);
  let cursor = 0;
  for (const s of scenes) { s._dur = Number(s.dur) || 6; s._start = cursor; cursor += s._dur; }

  const el = (cls, parent, text) => { const n = document.createElement('div'); n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
  const box = el('fs', root);
  box.style.setProperty('--a', params.color_a);

  const sheetCss = `.s{stroke:${params.color_line};stroke-width:4;stroke-linejoin:round}.a{fill:${params.color_a}}.b{fill:${params.color_b}}.c{fill:${params.color_c}}.d{fill:${params.color_d}}.w{fill:#FFFFFF}.a2{fill:${params.color_d}}`;
  const bgColor = (b) => BG[b] || b || BG.space;

  const buildBg = (svg, s, i) => {
    const add = (tag, attrs) => { const n = document.createElementNS(SVGNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); svg.appendChild(n); return n; };
    add('rect', { x: -500, y: -500, width: 2920, height: 2080, fill: bgColor(s.bg) });
    if (s.bg === 'space') { const r = rng(strSeed('stars' + i)); for (let k = 0; k < 120; k++) add('circle', { cx: r() * 2400 - 240, cy: r() * 1500 - 210, r: 1 + r() * 2.4, fill: '#FFFFFF', opacity: 0.5 + r() * 0.5 }); }
    if (s.bg === 'sea') { add('rect', { x: -500, y: -500, width: 2920, height: 1180, fill: '#C79BE6' }); add('rect', { x: -500, y: 680, width: 2920, height: 900, fill: '#4E62D9' }); }
    if (s.bg === 'grid') for (let k = 0; k < 20; k++) { add('line', { x1: k * 120 - 200, x2: k * 120 - 200, y1: -300, y2: 1400, stroke: '#3412A0', 'stroke-width': 8 }); add('line', { x1: -300, x2: 2300, y1: k * 120 - 200, y2: k * 120 - 200, stroke: '#3412A0', 'stroke-width': 8 }); }
  };

  scenes.forEach((s, i) => {
    s.node = el('fs-world', box);
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 1920 1080');
    const style = document.createElementNS(SVGNS, 'style'); style.textContent = sheetCss; svg.appendChild(style);
    s.node.appendChild(svg);
    buildBg(svg, s, i);
    s.items = (s.parts || []).map((p, k) => {
      const g = document.createElementNS(SVGNS, 'g');
      g.innerHTML = PARTS[p.kind] || '';
      svg.appendChild(g);
      const item = { p, g, blades: g.querySelector('.blades'), at: (Number(p.delay) || 0) + k * STAGGER, x: Number(p.x) || 0, y: Number(p.y) || 0, s: Number(p.s) || 1, rot: Number(p.rot) || 0 };
      if (p.label) { item.chip = el('fs-chip', s.node, p.label); item.chip.style.left = item.x + (Number(p.lx) || 0) + 'px'; item.chip.style.top = item.y + (Number(p.ly) || 0) + 'px'; }
      return item;
    });
    if (s.scale_bar && params.scale_bar !== false) {
      const b = s.scale_bar;
      const line = document.createElementNS(SVGNS, 'path');
      line.setAttribute('d', `M${b.x1} ${b.y - 16} v32 M${b.x1} ${b.y} H${b.x2} M${b.x2} ${b.y - 16} v32`);
      line.setAttribute('stroke', '#FFFFFF'); line.setAttribute('stroke-width', 4); line.setAttribute('fill', 'none');
      svg.appendChild(line);
      const t = el('fs-bar', s.node, b.label); t.style.left = (b.x1 + b.x2) / 2 + 'px'; t.style.top = b.y + 22 + 'px';
      s.bar = { line, t, at: 0.7 };
    }
    if (s.title) s.titleNode = el('fs-title', s.node, s.title);
    s.node.style.display = 'none';
  });

  // 转场圆
  const wipeSvg = document.createElementNS(SVGNS, 'svg');
  wipeSvg.setAttribute('viewBox', '0 0 1920 1080');
  box.appendChild(wipeSvg);
  const wipe = document.createElementNS(SVGNS, 'circle');
  wipeSvg.appendChild(wipe);

  function renderFrame(t) {
    const idx = scenes.findIndex((s) => t < s._start + s._dur);
    const i = idx < 0 ? scenes.length - 1 : idx;
    scenes.forEach((s, k) => { s.node.style.display = k === i ? '' : 'none'; });
    const s = scenes[i];
    if (!s) return;
    const local = t - s._start;
    const z = s.zoom || [1, 1];
    s.node.style.transform = `scale(${lerp(z[0], z[1], ease.inOutCubic(clamp(local / s._dur)))})`;
    for (const it of s.items) {
      const f = OVERSHOOT(clamp((local - it.at) / ENTER));
      const on = local >= it.at;
      it.g.style.visibility = on ? 'visible' : 'hidden';
      const drift = it.p.kind === 'cloud' ? Math.sin(t * 0.4 + it.x) * 14 : 0;
      const bob = it.p.kind === 'person' || it.p.kind === 'capsule' ? Math.sin(t * 1.3 + it.x) * 3 : 0;
      it.g.setAttribute('transform', `translate(${it.x + drift} ${it.y + bob}) rotate(${it.rot}) scale(${Math.max(0, it.s * f)})`);
      if (it.blades) it.blades.setAttribute('transform', `rotate(${(t * 80) % 360})`);
      if (it.chip) { const c = OVERSHOOT(clamp((local - it.at - 0.27) / ENTER)); it.chip.style.visibility = local >= it.at + 0.27 ? 'visible' : 'hidden'; it.chip.style.transform = `scale(${Math.max(0, c)})`; }
    }
    if (s.bar) { const p = clamp((local - s.bar.at) / 0.4); s.bar.line.style.opacity = p > 0 ? 1 : 0; s.bar.line.style.transformOrigin = '50% 50%'; s.bar.t.style.opacity = p >= 1 ? 1 : 0; }
    if (s.titleNode) { const p = OVERSHOOT(clamp((local - 0.9) / ENTER)); s.titleNode.style.opacity = local >= 0.9 ? 1 : 0; s.titleNode.style.transform = `scale(${Math.max(0, p)})`; }
    const next = scenes[i + 1];
    if (next && local > s._dur - TRANS) {
      const p = ease.inOutCubic(clamp((local - s._dur + TRANS) / TRANS));
      const [x, y] = next.from || [960, 540];
      wipe.setAttribute('cx', x); wipe.setAttribute('cy', y); wipe.setAttribute('r', p * 2400); wipe.setAttribute('fill', bgColor(next.bg));
      wipeSvg.style.display = '';
    } else wipeSvg.style.display = 'none';
  }
  return { renderFrame };
}
