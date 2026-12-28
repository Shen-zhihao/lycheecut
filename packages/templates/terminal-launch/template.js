// 终端发布片：日志和打字都按帧计算，renderFrame(t) 是 t 的纯函数。
const T = { term: 3.5, result: 21, grid: 27, end: 35 };
const CHAR_F = 2, LOG_F = 14;
const THEMES = [{ bg: '#000', fg: '#E6E6E6' }, { bg: '#06343A', fg: '#D7F2F0' }, { bg: '#FFFFFF', fg: '#222' }, { bg: '#0F1E52', fg: '#DCE4FF' }];
const MARK = { step: '● ', sub: '  ⎿ ', add: '+ ', del: '- ', ctx: '  ', done: '● ', spin: '✱ ' };

export function parseLog(v) {
  return String(v || '').split(/\r?\n/).map((l) => { const i = l.indexOf('|'); if (i < 0) return null; const k = l.slice(0, i).trim(); return MARK[k] === undefined ? null : { k, text: l.slice(i + 1).trim() }; }).filter(Boolean);
}

export function create({ root, params, kit }) {
  const { clamp, lerp } = kit;
  const log = parseLog(params.log);
  const el = (cls, parent, text) => { const n = document.createElement('div'); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
  const box = el('tl', root);
  box.style.background = params.color_bg;
  box.style.setProperty('--a', params.color_accent);
  const bar = (win) => { const b = el('tl-bar', win); ['#FF5F57', '#FEBC2E', '#28C840'].forEach((c, i) => { const d = document.createElement('i'); d.style.background = c; d.style.left = 18 + i * 22 + 'px'; b.appendChild(d); }); };

  const hook = el('tl-hook', box, params.hook);

  // 主终端
  const win = el('tl-win', box);
  bar(win);
  const view = el('tl-view', win);
  const scroll = el('tl-scroll', view);
  const welcome = el('tl-welcome', scroll);
  const wm = el('tl-wm', welcome, String(params.product || '').toUpperCase());
  el('', welcome, params.welcome);
    const lineNodes = log.map((l) => {
    const n = el('tl-line', scroll, MARK[l.k] + l.text);
    if (l.k === 'step' || l.k === 'done') n.style.fontWeight = 600;
    if (l.k === 'sub' || l.k === 'ctx') n.style.color = '#8C8C8C';
    if (l.k === 'add') n.style.background = '#1F6B3A';
    if (l.k === 'del') n.style.background = '#7A1F2E';
    if (l.k === 'done') n.style.color = '#3FBF6B';
    return n;
  });
  const input = el('tl-input', win);
  const typed = document.createElement('span'); input.appendChild(typed);
  const cursor = el('tl-cursor', input);
  const cmd = Array.from(String(params.command || ''));
  const cmdEnd = T.term + 1.2 + (cmd.length * CHAR_F) / 30;
  const logStart = cmdEnd + 0.5;

  // 结果窗口
  const page = el('tl-page', box);
  page.style.cssText += 'left:1010px;top:110px;width:820px;height:860px';
  bar(page);
  const h3 = document.createElement('h3'); h3.textContent = params.result_title; page.appendChild(h3);
  const pp = document.createElement('p'); pp.textContent = params.result_sub; page.appendChild(pp);
  const cn = clamp(Number(params.result_cards) || 3, 1, 4);
  const gap = 24, cw = (820 - 80 - gap * (cn - 1)) / cn;
  const cards = Array.from({ length: cn }, (_, i) => { const c = el('tl-card', page); c.style.left = 40 + i * (cw + gap) + 'px'; c.style.width = cw + 'px'; [40, 90, 200, 250, 300].forEach((y, k) => { const b = document.createElement('b'); b.style.top = y + 'px'; if (k > 1) b.style.opacity = 0.55; c.appendChild(b); }); return c; });

  // 并排终端
  const gn = clamp(Number(params.grid_count) || 4, 1, 4);
  const cols = gn > 2 ? 2 : gn, rows = gn > 2 ? 2 : 1;
  const GW = cols === 2 ? 860 : 1400, GH = rows === 2 ? 470 : 760;
  const grid = Array.from({ length: gn }, (_, i) => {
    const t = THEMES[i % THEMES.length];
    const w = el('tl-win', box);
    w.style.background = t.bg; w.style.color = t.fg; w.style.width = GW + 'px'; w.style.height = GH + 'px';
    w.style.left = (1920 - cols * GW - (cols - 1) * 40) / 2 + (i % cols) * (GW + 40) + 'px';
    w.style.top = (1080 - rows * GH - (rows - 1) * 40) / 2 + Math.floor(i / cols) * (GH + 40) + 'px';
    bar(w);
    const v = el('tl-view', w);
    v.style.bottom = '16px';
    const s = el('tl-scroll', v);
    const line = el('tl-line', s);
    const steps = log.filter((l) => l.k === 'step').slice(0, 5).map((l) => { const n = el('tl-line', s, '● ' + l.text); n.style.overflow = 'hidden'; n.style.textOverflow = 'ellipsis'; return n; });
    const done = el('tl-line', s, '✓ ' + params.grid_done);
    done.style.color = '#3FBF6B';
    const chk = el('tl-check', w);
    chk.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5 10 18 20 6"/></svg>';
    return { w, line, steps, done, chk, at: T.grid + i * (8 / 30) };
  });

  const endBox = el('tl-end', box);
  const h1 = document.createElement('h1'); h1.textContent = params.product; endBox.appendChild(h1);
  const p = document.createElement('p'); p.textContent = params.tagline; endBox.appendChild(p);
  const pill = el('tl-pill', endBox, '$ ' + params.install);

  const POP = (f) => (f < 0 ? 0 : f < 1 ? lerp(0, 1.15, f) : f < 3 ? lerp(1.15, 1, (f - 1) / 2) : 1);

  function renderFrame(t) {
    hook.style.display = t < T.term ? 'grid' : 'none';
    const inTerm = t >= T.term && t < T.grid;
    win.style.display = inTerm ? '' : 'none';
    if (inTerm) {
      const right = t >= T.result;
      win.style.cssText += right ? ';left:90px;top:110px;width:880px;height:860px' : ';left:300px;top:90px;width:1320px;height:900px';
      const n = clamp(Math.floor((t - T.term - 1.2) * 15), 0, cmd.length);
      typed.textContent = t >= cmdEnd + 0.3 ? '' : cmd.slice(0, n).join('');
      cursor.style.visibility = t >= cmdEnd + 0.3 || Math.floor(t * 2) % 2 === 0 || n < cmd.length ? 'visible' : 'hidden';
      const shown = t < logStart ? 0 : clamp(Math.floor(((t - logStart) * 30) / LOG_F) + 1, 0, log.length);
      if (t >= cmdEnd + 0.3 && !right) typed.textContent = '';
      lineNodes.forEach((node, i) => { node.style.display = i < shown ? '' : 'none'; });
      const viewH = (right ? 860 : 900) - 40 - 90 - 28;
      const contentH = scroll.offsetHeight;
      scroll.style.transform = `translateY(${-Math.max(0, contentH - viewH)}px)`;
      welcome.style.display = shown > 7 ? 'none' : '';
    }
    page.style.display = t >= T.result && t < T.grid ? '' : 'none';
    if (t >= T.result && t < T.grid) {
      const f = (t - T.result) * 30;
      h3.style.visibility = f >= 10 ? 'visible' : 'hidden';
      pp.style.visibility = f >= 22 ? 'visible' : 'hidden';
      cards.forEach((c, i) => { c.style.transform = `scale(${POP(f - 36 - i * 16)})`; });
    }
    const inGrid = t >= T.grid && t < T.end;
    grid.forEach((g) => {
      g.w.style.display = inGrid ? '' : 'none';
      if (!inGrid) return;
      const f = (t - g.at) * 30;
      const text = cmd.slice(0, clamp(Math.floor(f / 2), 0, cmd.length)).join('');
      g.line.textContent = '> ' + text;
      const stepAt = cmd.length * 2 + 10;
      g.steps.forEach((s, i) => { s.style.display = f >= stepAt + i * 16 ? '' : 'none'; });
      const doneAt = stepAt + g.steps.length * 16 + 10;
      g.done.style.display = f >= doneAt ? '' : 'none';
      g.chk.style.transform = `scale(${POP(f - doneAt)})`;
    });
    endBox.style.display = t >= T.end ? '' : 'none';
    if (t >= T.end) pill.style.opacity = t >= T.end + 0.7 ? 1 : 0;
  }
  return { renderFrame };
}
