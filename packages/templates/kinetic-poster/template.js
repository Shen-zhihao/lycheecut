// 竖屏动力字海报：海报静态排好，renderFrame(t) 只决定“哪些词可见、镜头在哪”。
const W = 1080, H = 1920, M = 70, MAXW = 940, MAXH = 1360, SAFE_T = 150, SAFE_H = 1450;
const HOLD = 18, ZOOM = 45, END = 45, SNAP = 3;

export function parsePoster(value) {
  return String(value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const [text, style = ''] = line.split('|').map((s) => s.trim());
    const words = text.includes('/') ? text.split('/').map((s) => s.trim()).filter(Boolean) : text.split(/\s+/);
    const flags = style.split(/\s+/).filter(Boolean);
    return { words, accent: flags.includes('accent'), outline: flags.includes('outline'), rule: flags.includes('rule'), hook: flags.includes('hook') };
  });
}
const attrFrames = (p) => Array.from(String(p.attribution || '')).length;
export function duration(params) {
  const beats = parsePoster(params.poster).reduce((n, r) => n + r.words.length, 0);
  return (beats * (Number(params.beat_frames) || 23) + HOLD + ZOOM + attrFrames(params) + END) / 30;
}

// cubic-bezier 数值求解（确定性）
function bezier(x1, y1, x2, y2) {
  const f = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  return (x) => { if (x <= 0) return 0; if (x >= 1) return 1; let lo = 0, hi = 1; for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (f(x1, x2, m) < x) lo = m; else hi = m; } return f(y1, y2, (lo + hi) / 2); };
}
const LONG = bezier(0.16, 1, 0.3, 1);

export function create({ root, params, kit }) {
  const { clamp, lerp } = kit;
  const rows = parsePoster(params.poster);
  const beatF = Number(params.beat_frames) || 23;
  const up = (s) => (params.uppercase === false ? s : s.toUpperCase());
  const el = (cls, parent, text) => { const n = document.createElement('div'); n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };

  const box = el('kp', root);
  box.style.background = params.color_paper;
  const poster = el('kp-poster', box);
  poster.style.color = params.color_ink;
  poster.style.setProperty('--ink', params.color_ink);

  // 排版：每行按 100px 量宽后放大到撑满
  const beats = [];
  const built = rows.map((r, ri) => {
    const row = el('kp-row', poster);
    const spans = r.words.map((word, wi) => {
      const s = document.createElement('span');
      s.className = 'kp-word' + (r.outline ? ' outline' : '');
      const text = up(word);
      s.textContent = text + (wi < r.words.length - 1 ? ' ' : '');
      s.dataset.t = text;
      if (r.accent) s.style.color = params.color_accent;
      row.appendChild(s);
      return s;
    });
    row.style.fontSize = '100px';
    const size = Math.min(100 * (MAXW / row.offsetWidth), 560);
    return { r, ri, row, spans, size };
  });
  const hookGap = (b) => (b.r.hook ? 210 : 0);
  const rawH = built.reduce((sum, b) => sum + b.size * 0.92 + hookGap(b) + 14, 0);
  const k = Math.min(1, MAXH / rawH);
  let y = SAFE_T + Math.max(0, (SAFE_H - rawH * k - 60) / 2);
  const hookParts = [];
  for (const b of built) {
    const size = b.size * k;
    b.row.style.fontSize = size + 'px';
    b.row.style.top = y + 'px';
    b.row.style.left = (W - b.row.offsetWidth) / 2 + 'px';
    b.top = y; b.height = size * 0.92;
    y += b.height;
    if (b.r.rule) { b.rule = el('kp-rule', poster); b.rule.style.top = y + 2 + 'px'; b.rule.style.background = params.color_accent; }
    if (b.r.hook) {
      const count = 7, cx = W / 2, sy = y + 8, ey = y + 112;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'kp-hook'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      const nodes = [];
      for (let i = 0; i < count; i++) {
        const x = M + 50 + (i * (MAXW - 100)) / (count - 1);
        const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        for (const [a, v] of [['x1', cx], ['y1', sy], ['x2', x], ['y2', ey], ['stroke', params.color_ink], ['stroke-width', 3], ['stroke-dasharray', '4 10'], ['stroke-linecap', 'round']]) l.setAttribute(a, v);
        svg.appendChild(l); nodes.push(l);
        const q = el('kp-q', poster, params.hook_glyph); q.style.left = x + 'px'; q.style.top = ey + 6 + 'px'; nodes.push(q);
      }
      poster.appendChild(svg);
      b.hookNodes = nodes;
      y += 210;
    }
    y += 14;
    b.spans.forEach((span, wi) => {
      beats.push({ b, span, wi, rect: { x: b.row.offsetLeft + span.offsetLeft, y: b.top, w: span.offsetWidth, h: b.height } });
    });
  }
  const attr = el('kp-attr', poster);
  attr.style.top = y + 16 + 'px'; attr.style.color = params.color_ink;
  const attrChars = Array.from(String(params.attribution || ''));

  const poseFor = (beat, i) => {
    let rect = beat.rect;
    if (beat.wi > 0) rect = { x: beat.b.row.offsetLeft, y: beat.b.top, w: beat.b.row.offsetWidth, h: beat.b.height };
    const s = clamp(960 / rect.w, 1, 3.4);
    return { x: W / 2 - (rect.x + rect.w / 2) * s, y: H / 2 - (rect.y + rect.h / 2) * s, s, r: i % 2 ? -1.2 : 1.2 };
  };
  const poses = beats.map(poseFor);
  const FULL = { x: 0, y: 0, s: 1, r: 0 };
  const hookBeat = beats.findIndex((x) => x.b.r.hook);
  const lastFrame = beats.length * beatF;

  function renderFrame(t) {
    const f = t * 30;
    const i = clamp(Math.floor(f / beatF), 0, beats.length - 1);
    let pose;
    if (f >= lastFrame + HOLD) {
      const p = LONG(clamp((f - lastFrame - HOLD) / ZOOM));
      const a = poses[poses.length - 1];
      pose = { x: lerp(a.x, 0, p), y: lerp(a.y, 0, p), s: lerp(a.s, 1, p), r: lerp(a.r, 0, p) };
    } else {
      const a = poses[Math.max(0, i - 1)], b = poses[i];
      const p = i === 0 ? 1 : clamp((f - i * beatF) / SNAP);
      pose = { x: lerp(a.x, b.x, p), y: lerp(a.y, b.y, p), s: lerp(a.s, b.s, p), r: lerp(a.r, b.r, p) };
    }
    poster.style.transform = `translate(${W / 2}px,${H / 2}px) rotate(${pose.r}deg) translate(${-W / 2}px,${-H / 2}px) translate(${pose.x}px,${pose.y}px) scale(${pose.s})`;
    const shown = f >= lastFrame ? beats.length - 1 : i;
    beats.forEach((w, j) => { w.span.style.visibility = j <= shown ? 'visible' : 'hidden'; });
    for (const b of built) {
      if (b.rule) {
        const beatIdx = beats.findIndex((x) => x.b === b) + b.spans.length - 1;
        b.rule.style.transform = `scaleX(${clamp((f - beatIdx * beatF) / 6)})`;
      }
      if (b.hookNodes) {
        const on = hookBeat >= 0 && f >= (hookBeat + b.spans.length - 1) * beatF + 6;
        b.hookNodes.forEach((n) => { n.style.visibility = on ? 'visible' : 'hidden'; });
      }
    }
    const typed = clamp(Math.floor(f - (lastFrame + HOLD + ZOOM)), 0, attrChars.length);
    attr.textContent = attrChars.slice(0, typed).join('');
    return FULL;
  }
  return { renderFrame };
}
