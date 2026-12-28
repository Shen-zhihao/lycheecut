// 剪纸绘本片头：纸片在 create 时用种子化随机绘成位图，renderFrame(t) 只改变换，动作按 12fps 步进。
const W = 1080, STEP = 12;
const SKY = { x: 130, y: 610, w: 820, h: 790 };
const STAR_SLOTS = [[720, 50], [640, 150], [20, 330], [690, 270], [130, 470], [40, 180], [590, 40], [700, 430]];

export function create({ root, params, kit }) {
  const { clamp, lerp, ease, rng, strSeed } = kit;
  const el = (cls, parent, text) => { const n = document.createElement('div'); n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
  const box = el('pc', root);
  box.style.background = params.color_table;
  const cam = el('pc-cam', box);

  const shade = (hex, k) => { const n = parseInt(hex.slice(1), 16); const f = (v) => clamp(Math.round(v + k), 0, 255).toString(16).padStart(2, '0'); return `#${f(n >> 16 & 255)}${f(n >> 8 & 255)}${f(n & 255)}`; };

  // 把折线抖动成手剪切边
  const roughen = (pts, r, amp = 4) => {
    const out = [];
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      const n = Math.max(2, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 26));
      for (let k = 0; k < n; k++) out.push([p[0] + ((q[0] - p[0]) * k) / n + (r() - 0.5) * amp * 2, p[1] + ((q[1] - p[1]) * k) / n + (r() - 0.5) * amp * 2]);
    });
    return out;
  };
  const circlePts = (cx, cy, rx, ry = rx, n = 28) => Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2; return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]; });

  /** 生成一张纸片：硬投影、白切边、短笔触纹理。pivot 是别针点（本地坐标）。 */
  function piece(parent, pts, color, seed, pivot = [0, 0], edge = 7, amp = 4) {
    const r = rng(strSeed(seed));
    const rough = roughen(pts, r, amp);
    const xs = rough.map((p) => p[0]), ys = rough.map((p) => p[1]);
    const minX = Math.min(...xs) - 24, minY = Math.min(...ys) - 24, maxX = Math.max(...xs) + 34, maxY = Math.max(...ys) + 34;
    const c = document.createElement('canvas');
    c.width = Math.ceil(maxX - minX); c.height = Math.ceil(maxY - minY);
    c.className = 'pc-piece';
    const g = c.getContext('2d');
    const path = (dx, dy) => { g.beginPath(); rough.forEach((p, i) => (i ? g.lineTo(p[0] - minX + dx, p[1] - minY + dy) : g.moveTo(p[0] - minX + dx, p[1] - minY + dy))); g.closePath(); };
    g.lineJoin = 'round';
    path(6, 8); g.fillStyle = 'rgba(0,0,0,.28)'; g.fill(); g.lineWidth = edge * 2; g.strokeStyle = 'rgba(0,0,0,.28)'; g.stroke();
    path(0, 0); g.lineWidth = edge * 2; g.strokeStyle = '#fff'; g.stroke();
    g.save(); path(0, 0); g.clip();
    g.fillStyle = color; g.fillRect(0, 0, c.width, c.height);
    const strokes = Math.round((c.width * c.height) / 900);
    for (let i = 0; i < strokes; i++) {
      g.strokeStyle = shade(color, (r() - 0.5) * 46);
      g.globalAlpha = 0.35 + r() * 0.35; g.lineWidth = 2 + r() * 7; g.lineCap = 'round';
      const x = r() * c.width, y = r() * c.height, a = -0.5 + r() * 0.5, l = 20 + r() * 60;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
    }
    g.restore();
    parent.appendChild(c);
    c.style.transformOrigin = `${pivot[0] - minX}px ${pivot[1] - minY}px`;
    return { node: c, ox: minX, oy: minY };
  }
  const place = (p, x, y, rot = 0) => { p.node.style.transform = `translate(${x + p.ox}px,${y + p.oy}px) rotate(${rot}deg)`; };

  const parse = (v) => { if (Array.isArray(v)) return v; try { return JSON.parse(v); } catch { return []; } };
  const layers = parse(params.layers);
  const anims = [];
  const addAnim = (p, x, y, at, from = [0, -1200], depth = 0.5, pop = false) => anims.push({ p, x, y, at, from, depth, pop });

  layers.forEach((L, li) => {
    if (L.kind === 'sky') addAnim(piece(cam, [[0, 0], [SKY.w, 0], [SKY.w, SKY.h], [0, SKY.h]], L.color || params.color_sky, 'sky' + li), SKY.x, SKY.y, 0, [-1100, 0], 0.15);
    if (L.kind === 'cloud') addAnim(piece(cam, [...circlePts(90, 70, 90, 56)], L.color || '#FFFFFF', 'cloud' + li), SKY.x + 460, SKY.y + 120, 14, [900, 0], 0.3);
    if (L.kind === 'moon') {
      const outer = Array.from({ length: 22 }, (_, i) => { const a = -2.2 + (i / 21) * 4.4; return [86 + Math.cos(a) * 84, 86 + Math.sin(a) * 84]; });
      const inner = Array.from({ length: 16 }, (_, i) => { const a = 2.0 - (i / 15) * 4.0; return [122 + Math.cos(a) * 68, 76 + Math.sin(a) * 68]; });
      addAnim(piece(cam, [...outer, ...inner], L.color || params.color_moon, 'moon' + li, [0, 0], 6, 1.5), SKY.x + 80, SKY.y + 90, 12, [0, -900], 0.3);
    }
    if (L.kind === 'hill') addAnim(piece(cam, [[-40, 110], [300, 30], [620, 60], [1120, 0], [1120, 480], [-40, 480]], L.color || params.color_hill, 'hill' + li), 0, SKY.y + SKY.h - 190, 20, [0, 700], 1);
    if (L.kind === 'stars') {
      const r = rng(strSeed('stars' + li));
      const n = clamp(Number(L.count) || 7, 1, 14);
      for (let i = 0; i < n; i++) {
        const R = 36 + r() * 24;
        const pts = Array.from({ length: 10 }, (_, k) => { const a = -Math.PI / 2 + (k / 10) * Math.PI * 2; const rr = k % 2 ? R * 0.45 : R; return [R + Math.cos(a) * rr, R + Math.sin(a) * rr]; });
        const slot = STAR_SLOTS[i % STAR_SLOTS.length];
        const x = SKY.x + slot[0], y = SKY.y + slot[1];
        addAnim(piece(cam, pts, L.color || params.color_moon, 'star' + i, [R, R], 5, 1.5), x, y, 62 + i * 3, [0, 0], 0.5, true);
      }
    }
  });

  // 主角：部件绕别针点旋转，部件本身不弯曲
  const hc = params.hero_color;
  const HX = 430, HY = SKY.y + SKY.h - 560;
  const parts = [];
  const part = (pts, color, seed, pivot, x, y, swing = 0, phase = 0, at = 32, edge = 6) => { const p = piece(cam, pts, color, seed, pivot, edge); parts.push({ p, x, y, swing, phase, at }); return p; };
  if (params.hero === 'rabbit') {
    part(circlePts(70, 70, 66), '#FFFFFF', 'r-tail', [70, 70], HX + 180, HY + 400, 8, 1, 30);
    part([[0, 60], [60, 0], [210, 0], [280, 60], [290, 420], [0, 420]], hc, 'r-body', [0, 0], HX, HY + 180, 0, 0, 32);
    part([[20, 0], [80, 0], [96, 240], [10, 240]], hc, 'r-ear1', [50, 240], HX + 50, HY - 170, 7, 0, 38);
    part([[20, 0], [80, 0], [96, 240], [10, 240]], shade(hc, -18), 'r-ear2', [50, 240], HX + 150, HY - 160, 7, 2, 38);
    part(circlePts(120, 110, 120, 110), hc, 'r-head', [120, 200], HX + 30, HY + 40, 5, 0, 36);
    part(circlePts(12, 12, 12), '#1E2C6B', 'r-eye', [0, 0], HX + 170, HY + 120, 0, 0, 42, 3);
  } else if (params.hero === 'bird') {
    part([[0, 0], [170, 40], [130, 120]], shade(hc, -30), 'b-tail', [130, 60], HX - 110, HY + 280, 10, 1, 30);
    part(circlePts(150, 150, 150, 170), hc, 'b-body', [150, 150], HX, HY + 170, 0, 0, 32);
    part([[0, 0], [190, 30], [160, 170], [20, 150]], shade(hc, -24), 'b-wing', [20, 20], HX + 30, HY + 250, 12, 0, 38);
    part([[0, 0], [110, 40], [0, 76]], '#F4C542', 'b-beak', [0, 38], HX + 290, HY + 230, 5, 2, 42);
    part(circlePts(14, 14, 14), '#1E2C6B', 'b-eye', [0, 0], HX + 220, HY + 220, 0, 0, 44, 3);
  } else {
    part([[0, 90], [120, 30], [260, 40], [330, 0], [300, 90], [220, 150], [90, 160]], hc, 'f-tail', [300, 60], HX - 270, HY + 460, 8, 1, 30);
    part([[30, 0], [230, 0], [270, 460], [10, 460]], hc, 'f-body', [0, 0], HX, HY + 160, 0, 0, 32);
    part([[70, 20], [190, 20], [175, 300], [110, 330], [84, 300]], '#FFFFFF', 'f-belly', [0, 0], HX + 30, HY + 200, 0, 0, 36, 4);
    part([[0, 0], [60, 0], [60, 190], [0, 190]], '#5A3213', 'f-leg', [30, 0], HX + 100, HY + 440, 0, 0, 34, 4);
    part([[0, 40], [40, -60], [110, 20], [190, 0], [340, 96], [200, 170], [40, 150]], hc, 'f-head', [80, 150], HX - 10, HY + 10, 6, 0, 40);
    part([[0, 0], [130, 40], [0, 74]], '#FFFFFF', 'f-snout', [0, 0], HX + 175, HY + 96, 6, 0, 42, 3);
    part(circlePts(14, 14, 14), '#1E2C6B', 'f-eye', [0, 0], HX + 150, HY + 82, 0, 0, 44, 3);
  }

  // 文字（真实文本）
  const lineNode = (text, top, size, color, weight, at) => {
    const n = el('pc-line', box);
    n.style.cssText += `top:${top}px;font-size:${size}px;color:${color};font-weight:${weight}`;
    const r = rng(strSeed(text));
    const chars = Array.from(text).map((ch) => { const s = document.createElement('span'); s.textContent = ch; n.appendChild(s); return { s, rot: (r() - 0.5) * 6 }; });
    return { n, chars, at };
  };
  const titleLines = String(params.title || '').split(/\r?\n/);
  const texts = [];
  texts.push(lineNode(String(params.channel || ''), 190, 50, params.color_text, 700, 84));
  const epY = 262;
  texts.push(lineNode(String(params.episode || ''), epY, 34, params.color_sub, 700, 122));
  titleLines.forEach((tl, i) => texts.push(lineNode(tl, 318 + i * 92, 84, params.color_text, 800, 92 + i * 14)));
  let tag = null;
  if (String(params.tag || '').trim()) tag = el('pc-tag', box, params.tag);

  function renderFrame(t) {
    const q = Math.floor(t * STEP + 1e-6);
    const zoom = 1 + 0.03 * clamp(t / 14);
    cam.style.transform = `scale(${zoom})`;
    const camShift = -12 * clamp(t / 14);
    for (const a of anims) {
      if (a.pop) {
        const p = q < a.at ? 0 : ease.outBack(clamp((q - a.at) / 3));
        a.p.node.style.visibility = q < a.at ? 'hidden' : 'visible';
        a.p.node.style.transform = `translate(${a.x + a.p.ox}px,${a.y + a.p.oy}px) rotate(${(q % 4) * 2 - 3}deg) scale(${p})`;
        continue;
      }
      const p = ease.outCubic(clamp((q - a.at) / 8));
      place(a.p, a.x + lerp(a.from[0], 0, p) + camShift * a.depth, a.y + lerp(a.from[1], 0, p));
    }
    for (const b of parts) {
      const on = q >= b.at;
      b.p.node.style.visibility = on ? 'visible' : 'hidden';
      if (!on) continue;
      const p = ease.outCubic(clamp((q - b.at) / 6));
      const sw = b.swing ? Math.sin((q - b.at) * 0.5 + b.phase) * b.swing : 0;
      place(b.p, b.x + camShift * 0.7, b.y + lerp(420, 0, p), sw);
    }
    for (const line of texts) {
      line.chars.forEach((c, i) => {
        const p = ease.outCubic(clamp((q - line.at - i) / 4));
        c.s.style.opacity = q >= line.at + i ? 1 : 0;
        c.s.style.transform = `translateY(${lerp(-90, 0, p)}px) rotate(${lerp(c.rot * 3, c.rot * 0.3, p)}deg)`;
      });
    }
    if (tag) { const on = q >= 132; tag.style.visibility = on ? 'visible' : 'hidden'; tag.style.marginTop = on ? lerp(60, 0, ease.outCubic(clamp((q - 132) / 4))) + 'px' : ''; }
  }
  return { renderFrame };
}
