// 逐词字幕口播：renderFrame(t) 是 t 的纯函数，字幕位置与推镜只由时间轴决定。
const CAPTION_Y = 1344, CAPTION_Y_CARD = 1040, MAX_W = 900;

export function parseWords(value) {
  return String(value || '').split(/\r?\n/).map((line) => {
    const m = line.trim().match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(.+?)(\s+\*)?$/);
    return m ? { start: +m[1], end: +m[2], text: m[3].trim(), key: Boolean(m[4]) } : null;
  }).filter(Boolean).sort((a, b) => a.start - b.start);
}

export function buildGroups(words, maxWords, maxChars) {
  const groups = [];
  let cur = null;
  for (const w of words) {
    const len = Array.from(w.text).length;
    const brk = !cur || cur.words.length >= maxWords || cur.chars + len > maxChars || w.start - cur.end > 0.4;
    if (brk) { cur = { words: [], chars: 0, start: w.start, end: w.end }; groups.push(cur); }
    cur.words.push(w); cur.chars += len; cur.end = w.end;
  }
  return groups;
}

export function pickPunches(words, explicit) {
  const given = String(explicit || '').split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n >= 0);
  if (given.length) return given.sort((a, b) => a - b);
  const out = [];
  for (const w of words) {
    if (!w.key) continue;
    if (out.length && w.start - out[out.length - 1] < 6) continue;
    if (out.filter((p) => w.start - p < 30).length >= 3) continue;
    out.push(w.start);
  }
  return out;
}

export function create({ root, params, slots, kit }) {
  const { clamp, lerp, fitText } = kit;
  const words = parseWords(params.words);
  const groups = buildGroups(words, Number(params.max_words) || 3, Number(params.max_chars) || 12);
  const punches = params.punch_enabled === false ? [] : pickPunches(words, params.punch_times);
  const amount = clamp(Number(params.punch_amount) || 10, 8, 12) / 100;
  const up = (s) => (params.uppercase === false ? s : s.toUpperCase());
  const el = (cls, parent, text) => { const n = document.createElement('div'); n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };

  const box = el('wc', root);
  const video = el('wc-video', box);
  video.appendChild(slots.main.el);
  slots.main.media.style.objectPosition = `${params.focus_x}% ${params.focus_y}%`;
  video.style.transformOrigin = `${params.focus_x}% ${params.focus_y}%`;

  for (const g of groups) {
    g.node = el('wc-group', box);
    g.spans = g.words.map((w) => {
      const s = document.createElement('span');
      s.className = 'wc-word';
      s.textContent = up(w.text);
      s.style.color = w.key ? params.color_highlight : params.color_text;
      g.node.appendChild(s);
      return s;
    });
    fitText(g.node, MAX_W, 92, 52);
    g.node.style.display = 'none';
  }

  const hasCard = Boolean(String(params.question || '').trim());
  const cardEnd = hasCard ? Number(params.question_sec) || 0 : 0;
  let card = null;
  if (hasCard) {
    card = el('wc-card', box);
    el('', card, '').remove();
    const u = document.createElement('small'); u.textContent = params.question_user || ''; card.appendChild(u);
    const b = document.createElement('b'); b.textContent = params.question; card.appendChild(b);
  }

  const groupAt = (t) => {
    let found = null;
    for (const g of groups) if (g.start <= t + 1e-6) found = g; else break;
    if (!found) return null;
    const i = groups.indexOf(found);
    const next = groups[i + 1];
    return t < Math.min(found.end + 0.35, next ? next.start : Infinity) ? found : null;
  };
  const punchAt = (t) => {
    let m = 0;
    for (const p of punches) {
      const f = (t - p) * 30;
      if (f < 0 || f > 25) continue;
      m = Math.max(m, f < 4 ? f / 4 : f <= 22 ? 1 : 1 - (f - 22) / 3);
    }
    return m;
  };
  const POP = [0.85, 1.05, 1];

  function renderFrame(t) {
    video.style.transform = `scale(${1 + amount * punchAt(t)})`;
    if (card) card.style.display = t < cardEnd ? '' : 'none';
    const active = groupAt(t);
    for (const g of groups) {
      if (params.subtitles_enabled !== true || g !== active) { g.node.style.display = 'none'; continue; }
      g.node.style.display = 'inline-block';
      g.node.style.top = (t < cardEnd ? CAPTION_Y_CARD : CAPTION_Y) + 'px';
      g.words.forEach((w, i) => {
        const f = (t - w.start) * 30;
        const span = g.spans[i];
        if (f < -1e-3) { span.style.visibility = 'hidden'; return; }
        span.style.visibility = 'visible';
        const a = clamp(Math.floor(f), 0, 2), b = clamp(a + 1, 0, 2);
        span.style.transform = `scale(${lerp(POP[a], POP[b], clamp(f - a))})`;
      });
    }
  }
  const slotTime = (id, t) => t;
  return { renderFrame, slotTime };
}
