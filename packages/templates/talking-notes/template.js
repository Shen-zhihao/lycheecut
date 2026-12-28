// 竖屏要点标注：renderFrame(t) 是 t 的纯函数，只有章节标题和要点条两种元素。
const MAX_LABEL = 880, MAX_TITLE = 900;

function parseRows(value, minParts) {
  return String(value || '').split(/\r?\n/).map((line) => {
    const parts = line.split('|').map((s) => s.trim());
    const m = (parts[0] || '').match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
    return m && parts.length >= minParts ? { start: +m[1], end: +m[2], parts: parts.slice(1) } : null;
  }).filter(Boolean).sort((a, b) => a.start - b.start);
}

export function create({ root, params, slots, kit }) {
  const { clamp, lerp, ease } = kit;
  const el = (cls, parent, text) => { const n = document.createElement('div'); n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
  const box = el('tn', root);
  box.appendChild(slots.main.el);
  slots.main.media.style.objectPosition = `${params.focus_x}% ${params.focus_y}%`;

  const accent = params.color_accent, onAccent = params.color_accent_text;
  const chapters = parseRows(params.chapters, 4).map((r) => {
    const [no, kicker, title] = r.parts;
    const node = el('tn-h', box);
    const tag = el('tn-tag', node, no); tag.style.background = accent; tag.style.color = onAccent;
    const rule = el('tn-rule', node);
    const kick = el('tn-kick', node, kicker);
    const t = el('tn-title', node);
    const chars = Array.from(title).map((c) => { const s = document.createElement('span'); s.textContent = c; t.appendChild(s); return s; });
    if (t.offsetWidth > MAX_TITLE) t.style.fontSize = (110 * MAX_TITLE) / t.offsetWidth + 'px';
    const width = t.offsetWidth;
    const under = el('tn-under', node); under.style.width = width + 'px'; under.style.background = accent;
    const dot = el('tn-dot', node);
    return { ...r, node, tag, rule, kick, chars, under, dot, width };
  });
  const labels = parseRows(params.labels, 2).map((r) => {
    const [main, sub] = r.parts;
    const node = el('tn-l', box);
    const bar = el('tn-bar', node); bar.style.background = accent;
    const text = el('tn-text', node, main); text.style.color = onAccent;
    if (text.offsetWidth > MAX_LABEL) text.style.fontSize = (67 * MAX_LABEL) / text.offsetWidth + 'px';
    bar.style.width = text.offsetWidth + 56 + 'px';
    const subNode = sub ? el('tn-sub', node, sub) : null;
    return { ...r, node, bar, text, subNode };
  });

  function renderFrame(t) {
    for (const c of chapters) {
      const on = t >= c.start && t < c.end;
      c.node.style.display = on ? '' : 'none';
      if (!on) continue;
      const f = (t - c.start) * 30;
      c.node.style.opacity = clamp(((c.end - t) * 30) / 10);
      c.tag.style.opacity = clamp(f / 4);
      c.rule.style.transform = `scaleX(${clamp((f - 2) / 6)})`;
      c.kick.style.opacity = clamp((f - 4) / 5);
      c.chars.forEach((s, i) => {
        const a = clamp((f - 6 - i * 3) / 8);
        s.style.opacity = a;
        s.style.filter = a < 1 ? `blur(${lerp(4, 0, a).toFixed(2)}px)` : 'none';
      });
      const p = ease.outCubic(clamp((f - 6) / (c.chars.length * 3 + 8)));
      c.under.style.transform = `scaleX(${p})`;
      c.dot.style.transform = `translateX(${c.width * p}px)`;
      c.dot.style.opacity = p > 0 ? 1 : 0;
    }
    for (const l of labels) {
      const on = t >= l.start && t < l.end;
      l.node.style.display = on ? '' : 'none';
      if (!on) continue;
      const f = (t - l.start) * 30;
      l.node.style.opacity = clamp(((l.end - t) * 30) / 10);
      l.bar.style.transform = `scaleX(${ease.outCubic(clamp(f / 9))})`;
      l.text.style.clipPath = `inset(0 ${(100 * (1 - clamp((f - 5) / 9))).toFixed(1)}% 0 0)`;
      if (l.subNode) l.subNode.style.opacity = clamp((f - 10) / 6);
    }
  }
  return { renderFrame, slotTime: (id, t) => t };
}
