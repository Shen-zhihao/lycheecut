// 动效技法集锦：7 个技法组件 + 技术框。每个组件 (g, p, time, ctx) 都是纯函数，可单独调用。
const W = 1920, H = 1080, HEAD = "'Archivo','Noto Sans SC',sans-serif";
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const inOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const out = (p) => 1 - Math.pow(1 - p, 3);
const FPS = 30;

function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function ball(g, ctx, x, y, r, sx = 1, sy = 1) {
  g.save(); g.translate(x, y); g.scale(sx, sy); g.fillStyle = ctx.colors.red;
  if (ctx.ball === 'square') g.fillRect(-r, -r, r * 2, r * 2); else { g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill(); }
  g.restore();
}
const fill = (g, c) => { g.fillStyle = c; g.fillRect(0, 0, W, H); };

export const TECHNIQUES = {
  bounce(g, p, time, ctx) {
    const { ink, cream } = ctx.colors;
    fill(g, ink);
    const ground = 600, R = 56;
    g.fillStyle = cream; g.fillRect(300, ground, 1320, 3);
    const n = 3, u = (p * n) % 1, i = Math.min(n - 1, Math.floor(p * n));
    const h = 400 * Math.pow(0.72, i);
    const y = ground - R - h * 4 * u * (1 - u);
    const squash = u < 0.1 || u > 0.9;
    const stretch = !squash && (u < 0.25 || u > 0.75);
    ball(g, ctx, 560 + 800 * p, squash ? ground - R * 0.7 : y, R, squash ? 1.3 : stretch ? 0.86 : 1, squash ? 0.7 : stretch ? 1.18 : 1);
  },
  kinetic(g, p, time, ctx) {
    const { red, ink, cream } = ctx.colors;
    fill(g, red);
    const word = Array.from(ctx.text.kinetic);
    g.font = `900 expanded ${word.length > 7 ? 200 : 280}px ${HEAD}`;
    g.textBaseline = 'middle'; g.textAlign = 'left';
    const widths = word.map((c) => g.measureText(c).width);
    const total = widths.reduce((a, b) => a + b, 0);
    const startX = (W - total) / 2, cy = H / 2, stepF = 3;
    const f = time * FPS;
    const drawWord = (dx) => {
      let x = startX;
      word.forEach((c, i) => {
        const a = clamp((f - i * stepF) / 2);
        if (a > 0) { const s = 1.7 - 0.7 * a; g.save(); g.translate(x + widths[i] / 2 + dx, cy); g.scale(s, s); g.fillStyle = ink; g.textAlign = 'center'; g.fillText(c, 0, 0); g.restore(); }
        x += widths[i];
      });
    };
    const cut = clamp((p - 0.55) / 0.2);
    if (cut <= 0) drawWord(0);
    else {
      const off = 34 * out(cut);
      g.save(); g.beginPath(); g.rect(0, 0, W, cy); g.clip(); drawWord(-off); g.restore();
      g.save(); g.beginPath(); g.rect(0, cy, W, H); g.clip(); drawWord(off); g.restore();
      g.fillStyle = cream; g.fillRect(0, cy - 2, W * out(clamp(cut * 1.6)), 4);
    }
  },
  morph(g, p, time, ctx) {
    const { cream, ink, blue } = ctx.colors;
    fill(g, cream);
    const N = 520, q = inOut(clamp((p - 0.3) / 0.45)), rot = time * 1.1, f = 1500, R = 390;
    const pts = [];
    for (let i = 0; i < N; i++) {
      const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), a = i * 2.39996;
      const sx = Math.cos(a) * r * R, sy = y * R, sz = Math.sin(a) * r * R;
      const u = (i / N) * Math.PI * 2, v = i * 0.37;
      const tx = (R * 0.68 + R * 0.26 * Math.cos(v)) * Math.cos(u), ty = R * 0.26 * Math.sin(v), tz = (R * 0.68 + R * 0.26 * Math.cos(v)) * Math.sin(u);
      const x = sx + (tx - sx) * q, yy = sy + (ty - sy) * q, z = sz + (tz - sz) * q;
      const rx = x * Math.cos(rot) - z * Math.sin(rot), rz = x * Math.sin(rot) + z * Math.cos(rot);
      const tilt = 0.45 * q, y2 = yy * Math.cos(tilt) - rz * Math.sin(tilt), z2 = yy * Math.sin(tilt) + rz * Math.cos(tilt);
      pts.push({ x: rx, y: y2, z: z2, i });
    }
    pts.sort((a, b) => a.z - b.z);
    for (const d of pts) { const s = f / (f + d.z); g.fillStyle = d.i % 7 === 0 ? blue : ink; g.beginPath(); g.arc(W / 2 + d.x * s, H / 2 + d.y * s, (3.4 - d.z / R) * s, 0, Math.PI * 2); g.fill(); }
    ball(g, ctx, W / 2, H / 2, 34);
  },
  grid(g, p, time, ctx) {
    const { ink, cream, red } = ctx.colors;
    fill(g, ink);
    const cell = 132, turn = inOut(clamp(p / 0.6));
    for (let j = 0; j < 10; j++) for (let i = 0; i < 16; i++) {
      const x = i * cell + 26, y = j * cell - 30;
      const d = Math.hypot(x - W / 2, y - H / 2);
      const v = (Math.sin(d * 0.012 - time * 6) + 1) / 2;
      const s = 30 + v * 56, k = (i * 3 + j * 5) % 7;
      g.save(); g.translate(x, y); g.rotate((turn * Math.PI) / 4); g.fillStyle = k === 0 ? red : k % 3 === 1 ? '#55555C' : cream; g.fillRect(-s / 2, -s / 2, s, s); g.restore();
    }
    ball(g, ctx, W / 2 + Math.sin(time * 3) * 220, H / 2, 48);
  },
  path(g, p, time, ctx) {
    const { blue, cream } = ctx.colors;
    fill(g, blue);
    const pt = (a, k) => { const s = 1 - k * 0.026; return [W / 2 + Math.cos(a + k * 0.03) * 680 * s, H / 2 + Math.sin(2 * a + k * 0.02) * 300 * s]; };
    const end = Math.PI * 2 * out(clamp(p * 1.3));
    g.strokeStyle = cream; g.lineWidth = 1.8; g.lineJoin = 'round';
    for (let k = 0; k < 26; k++) { g.beginPath(); for (let a = 0; a <= end; a += 0.02) { const [x, y] = pt(a - Math.PI / 2, k); a === 0 ? g.moveTo(x, y) : g.lineTo(x, y); } g.stroke(); }
    const [bx, by] = pt(end - Math.PI / 2, 0);
    ball(g, ctx, bx, by, 34);
  },
  tunnel(g, p, time, ctx) {
    const { red, cream, blue } = ctx.colors;
    fill(g, '#3A3A3E');
    const N = 26, cx = W / 2, cy = H / 2, rand = mulberry(11);
    const seeds = Array.from({ length: N }, () => [rand() * 6.28, 0.6 + rand() * 1.6, rand()]);
    g.lineCap = 'butt';
    for (let i = 0; i < N; i++) {
      const z = ((i / N) + time * 0.5) % 1;
      const r = 28 / Math.max(0.02, 1.04 - z);
      const [a0, span, c] = seeds[i];
      g.strokeStyle = c < 0.34 ? red : c < 0.67 ? cream : blue;
      g.lineWidth = 1.5 + z * z * 16;
      for (let k = 0; k < 3; k++) { const s = a0 + time * (i % 2 ? 0.6 : -0.6) + (k * Math.PI * 2) / 3; g.beginPath(); g.arc(cx, cy, r, s, s + span); g.stroke(); }
    }
    ball(g, ctx, cx, cy, 18 + p * 8);
  },
  shards(g, p, time, ctx) {
    const { ink, cream, red } = ctx.colors;
    fill(g, ink);
    const cx = W / 2, cy = H / 2, gather = out(clamp(p / 0.5)), rand = mulberry(29);
    if (p < 0.55) {
      g.strokeStyle = red; g.lineWidth = 8; g.beginPath(); g.arc(cx, cy, 620 * (1 - gather) + 40, 0, Math.PI * 2); g.stroke();
      for (let i = 0; i < 64; i++) {
        const a = rand() * 6.28, r0 = 240 + rand() * 520, w = 20 + rand() * 70, h = 10 + rand() * 18, c = rand();
        const r = r0 * (1 - gather), rot = a + time * (1 + c * 2);
        g.save(); g.translate(cx + Math.cos(a + time * 0.6) * r, cy + Math.sin(a + time * 0.6) * r); g.rotate(rot); g.fillStyle = c < 0.5 ? cream : red; g.fillRect(-w / 2, -h / 2, w, h); g.restore();
      }
      return;
    }
    const q = out(clamp((p - 0.55) / 0.12)), s = 1.5 - 0.5 * q;
    g.textBaseline = 'middle'; g.textAlign = 'center';
    g.font = `900 expanded 208px ${HEAD}`;
    const word = ctx.text.wordmark;
    const w = g.measureText(word).width;
    const scale = Math.min(1, 1500 / (w + 110));
    g.save(); g.translate(cx, cy - 30); g.scale(s * scale, s * scale); g.fillStyle = cream; g.fillText(word, -40, 0); g.restore();
    ball(g, ctx, cx + (w / 2) * scale * s + 34, cy + 28, 34 * q);
    if (p > 0.72) {
      g.font = `500 28px 'Noto Sans Mono CJK SC', monospace`; g.fillStyle = cream; g.fillText(ctx.text.tagline, cx, cy + 118);
      g.fillStyle = red; g.fillRect(cx - 240, cy + 158, 480 * out(clamp((p - 0.72) / 0.08)), 3);
    }
  },
};

/** 技术框 overlay：四角取景框 + 四个角落的文字。tc 为已构建的节点。 */
export function drawOverlay(nodes, info) {
  const { left, right, name, code, corners, color } = nodes;
  for (const n of [left, right, name, code]) n.style.color = color;
  corners.forEach((c) => { c.style.borderColor = color; });
  left.textContent = info.reel; right.textContent = info.counter; name.textContent = info.chapter; code.textContent = info.timecode;
}

export function parseChapters(v) {
  return String(v || '').split(/\r?\n/).map((l) => { const [tech, name, beats] = l.split('|').map((s) => s.trim()); return TECHNIQUES[tech] ? { tech, name: name || '', beats: Number(beats) || 4 } : null; }).filter(Boolean);
}
export function duration(params) { return parseChapters(params.chapters).reduce((s, c) => s + c.beats, 0) * (60 / (Number(params.bpm) || 128)) + 0.1; }

export function create({ root, params }) {
  const chapters = parseChapters(params.chapters);
  const beat = 60 / (Number(params.bpm) || 128);
  let acc = 0;
  for (const c of chapters) { c.start = acc; c.dur = c.beats * beat; acc += c.dur; }
  const box = document.createElement('div'); box.className = 'ms'; root.appendChild(box);
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; box.appendChild(canvas);
  const g = canvas.getContext('2d');
  const ctx = { W, H, ball: params.ball_shape, colors: { ink: params.color_ink, cream: params.color_cream, red: params.color_red, blue: params.color_blue }, text: { kinetic: String(params.kinetic_word || ''), wordmark: String(params.wordmark || ''), tagline: String(params.tagline || '') } };
  const text = (style) => { const n = document.createElement('div'); n.className = 'ms-o'; n.style.cssText += style; box.appendChild(n); return n; };
  const left = text('left:60px;top:44px'), right = text('right:60px;top:44px'), name = text('left:60px;bottom:44px'), code = text('right:60px;bottom:44px');
  const corners = [['left', 'top'], ['right', 'top'], ['left', 'bottom'], ['right', 'bottom']].map(([x, y]) => { const c = document.createElement('div'); c.className = 'ms-c'; c.style.cssText = `${x}:26px;${y}:26px;border-${x}:2px solid;border-${y}:2px solid`; box.appendChild(c); return c; });
  const nodes = { left, right, name, code, corners };
  const pad = (n, w = 2) => String(n).padStart(w, '0');

  function renderFrame(t) {
    let i = chapters.findIndex((c) => t < c.start + c.dur);
    if (i < 0) i = chapters.length - 1;
    const c = chapters[i];
    if (!c) return;
    const local = Math.min(t - c.start, c.dur);
    TECHNIQUES[c.tech](g, clamp(local / c.dur), local, ctx);
    const light = c.tech === 'morph';
    const frames = Math.floor(t * FPS);
    drawOverlay(nodes, { reel: params.reel_label, counter: `${pad(Math.min(i + 1, chapters.length - 1))} / ${pad(chapters.length - 1)}`, chapter: c.name, timecode: `00:00:${pad(Math.floor(t))}:${pad(frames % FPS)}`, color: light ? params.color_ink : params.color_cream });
  }
  return { renderFrame };
}
