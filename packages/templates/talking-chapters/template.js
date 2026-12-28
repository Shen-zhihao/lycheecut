// 横屏口播章节卡：renderFrame(t) 是 t 的纯函数；图形不挡脸由推镜倍数计算保证。
import { ICONS } from './icons.js';

const H = 1080, KEY_TOP = 860, SVGNS = 'http://www.w3.org/2000/svg';
const LEVELS = [1, 1.14, 1.06, 1.18];

export function parseChapters(value) {
  return String(value || '').split(/\r?\n/).map((line) => {
    const [time, title, icon] = line.split('|').map((s) => s.trim());
    const m = (time || '').match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
    return m && title ? { start: +m[1], end: +m[2], title, icon: icon || '' } : null;
  }).filter(Boolean).sort((a, b) => a.start - b.start);
}

export function create({ root, params, slots, kit, duration }) {
  const { clamp, lerp, progress, ease, parseCues } = kit;
  const chapters = parseChapters(params.chapters);
  const keys = parseCues(params.key_lines);
  const given = String(params.cuts || '').split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  const every = Math.max(1, Number(params.cut_every) || 3.5);
  const cuts = [0, ...(given.length ? given : Array.from({ length: Math.floor(duration / every) }, (_, i) => (i + 1) * every))];
  const fy = (Number(params.focus_y) / 100) * H;
  const faceB = (Number(params.face_bottom) / 100) * H;
  const safeScale = faceB > fy ? (KEY_TOP - fy) / (faceB - fy) : 99;

  const el = (cls, parent, text) => { const n = document.createElement('div'); n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
  const box = el('tc2', root);
  const video = el('tc2-video', box);
  video.appendChild(slots.main.el);
  slots.main.media.style.objectPosition = `${params.focus_x}% ${params.focus_y}%`;
  video.style.transformOrigin = `${params.focus_x}% ${params.focus_y}%`;

  const key = el('tc2-key', box);
  const cards = chapters.map((c, i) => {
    const node = el('tc2-card', box);
    node.style.background = params.color_card;
    const no = el('tc2-no', node, String(i + 1).padStart(2, '0'));
    no.style.color = params.color_accent;
    const title = el('tc2-title', node, /[a-z]/i.test(c.title) ? c.title.toUpperCase() : c.title);
    title.style.color = params.color_ink;
    const rule = el('tc2-rule', node);
    rule.style.background = params.color_accent;
    rule.style.top = 482 + 44 * 1.22 * Math.ceil(Math.max(1, title.scrollHeight / (44 * 1.22))) + 22 + 'px';
    const paths = [];
    const icon = ICONS[c.icon];
    if (icon) {
      const svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('class', 'tc2-doodle'); svg.setAttribute('viewBox', '0 0 200 200');
      node.appendChild(svg);
      for (const d of icon.paths) {
        const p = document.createElementNS(SVGNS, 'path');
        p.setAttribute('d', d); p.style.stroke = params.color_ink;
        svg.appendChild(p);
        const len = p.getTotalLength() || 1;
        p.style.strokeDasharray = `${len} ${len}`; p.style.strokeDashoffset = String(len);
        paths.push({ p, len });
      }
    }
    return { c, node, title, rule, paths };
  });

  const scaleAt = (t) => {
    let i = 0;
    while (i + 1 < cuts.length && cuts[i + 1] <= t + 1e-6) i++;
    const base = Math.min(LEVELS[i % LEVELS.length], safeScale);
    const end = cuts[i + 1] ?? duration;
    return Math.min(base * (1 + 0.01 * clamp((t - cuts[i]) / Math.max(0.1, end - cuts[i]))), Math.max(1, safeScale));
  };

  function renderFrame(t) {
    video.style.transform = `scale(${Math.max(1, scaleAt(t))})`;
    let onCard = false;
    for (const k of cards) {
      const on = t >= k.c.start && t < k.c.end;
      k.node.style.display = on ? '' : 'none';
      if (!on) continue;
      onCard = true;
      const f = (t - k.c.start) * 30;
      const p = ease.outCubic(clamp(f / 8));
      k.title.style.opacity = p;
      k.title.style.transform = `translateY(${lerp(24, 0, p)}px)`;
      k.rule.style.transform = `scaleX(${ease.outCubic(clamp((f - 4) / 12))})`;
      const n = k.paths.length || 1;
      k.paths.forEach((o, i) => {
        const a = clamp(((f - 6) / 24) * n - i);
        o.p.style.strokeDashoffset = (o.len * (1 - a)).toFixed(1);
      });
    }
    const line = onCard ? null : keys.find((k) => t >= k.start && t < k.end);
    key.style.display = line ? '' : 'none';
    if (line) {
      key.textContent = line.text;
      const p = progress(t, line.start, 4 / 30, ease.outCubic);
      key.style.transform = `scale(${lerp(0.92, 1, p)})`;
      key.style.opacity = p;
    }
  }
  return { renderFrame, slotTime: (id, t) => t };
}
