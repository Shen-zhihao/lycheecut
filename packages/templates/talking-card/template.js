// 口播内容卡 · 模板代码。
// 约定：create(ctx) 只搭建图层；renderFrame(t) 只根据 t 设置样式，是 t 的纯函数（可以任意跳转、重复渲染）。
// 物理散落在 create 时按固定步长预先算好，渲染时只查表。

const CARD = { x: 60, y: 200, w: 960, h: 600 }; // 拆分版式
const CONTENT = { w: 848, h: 488 };
const FOCUS_SCALE = 1080 / CARD.w;
const FOCUS_SHIFT_Y = 960 - (CARD.y + CARD.h / 2); // 卡片中心移到画面中心
const SIM_HZ = 120;
const SIM_SEC = 3.2;

export function create(ctx) {
  const { root, params: p, slots, kit, duration } = ctx;
  const { clamp, lerp, ease, progress, keyframes, rangesAmount, rng, strSeed, parseCues, parseRanges, fitText } = kit;

  const el = (tag, cls, parent, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  };

  const wrap = el('div', 'tc', root);
  wrap.style.setProperty('--tc-primary', p.color_primary);
  wrap.style.setProperty('--tc-accent', p.color_accent);

  // ① 口播视频（槽位）+ 压暗层
  const main = el('div', 'tc-main', wrap);
  main.appendChild(slots.main.el);
  const dim = el('div', 'tc-dim', wrap);

  // ② 内容卡
  const card = el('div', 'tc-card', wrap);
  el('div', 'tc-paper', card);
  for (const c of ['tl', 'tr', 'bl', 'br']) el('div', `tc-corner ${c}`, card);
  const content = el('div', 'tc-content', card);

  // ②-a 打字机 + 散落：先在隐藏的排版层里量出每个字的位置
  const intro = el('div', 'tc-scene', content);
  const measure = el('div', 'tc-measure', intro);
  const chars = Array.from(p.typing_text || '');
  const spans = chars.map((ch) => el('span', '', measure, ch));
  const layout = spans.map((s) => ({ x: s.offsetLeft, y: s.offsetTop + measure.offsetTop, w: s.offsetWidth, h: s.offsetHeight }));
  const glyphs = chars.map((ch, i) => {
    const g = el('div', 'tc-char', intro, ch);
    g.style.left = layout[i].x + 'px';
    g.style.top = layout[i].y + 'px';
    return g;
  });
  const cursor = el('div', 'tc-cursor', intro);
  const lineH = layout[0] ? layout[0].h : 80;
  cursor.style.height = Math.round(lineH * 0.82) + 'px';
  const typingEnd = p.typing_start + chars.length / Math.max(1, p.typing_cps);

  // 预计算散落轨迹（相对原位的位移和旋转）
  const sim = simulateFall(chars, layout, rng(strSeed(p.typing_text)), clamp);

  // ②-b 节奏柱
  const bars = el('div', 'tc-scene', content);
  const n = Math.round(clamp(p.bar_count, 3, 12));
  const barW = 52;
  const gap = 16;
  const totalW = n * barW + (n - 1) * gap;
  const baseY = CONTENT.h - 96;
  const left0 = (CONTENT.w - totalW) / 2;
  const baseline = el('div', 'tc-baseline', bars);
  baseline.style.left = left0 - 30 + 'px';
  baseline.style.width = totalW + 60 + 'px';
  baseline.style.top = baseY + 'px';
  const barRand = rng(strSeed('bars' + n));
  const barEls = [];
  for (let i = 0; i < n; i++) {
    const b = el('div', 'tc-bar', bars);
    const h = Math.round(lerp(70, 230, 0.35 + 0.65 * Math.abs(Math.sin(i * 1.3 + barRand() * 0.6))));
    b.style.left = left0 + i * (barW + gap) + 'px';
    b.style.top = baseY - h + 'px';
    b.style.height = h + 'px';
    b.style.background = i % 2 ? 'var(--tc-accent)' : 'var(--tc-primary)';
    barEls.push(b);
  }
  const ball = el('div', 'tc-dot', bars);
  const barAppear = (i) => p.bars_start + 0.35 + i * 0.26;
  const barsReady = barAppear(n - 1) + 0.45;

  // ②-c 结尾大字
  const hl = el('div', 'tc-scene tc-hl', content);
  const row = el('div', 'tc-hl-row', hl);
  const w1 = el('span', 'tc-w1', row, p.hl_1);
  const w2 = el('span', 'tc-w2', row);
  const mark = el('span', 'tc-mark', w2);
  el('span', 'tc-w2-text', w2, p.hl_2);
  const hlCursor = el('span', 'tc-hl-cursor', row);
  fitText(hl, CONTENT.w - 40, 128, 48, row);

  // ③ 固定标题、④ 字幕
  const title = el('div', 'tc-title', wrap, p.title);
  title.style.color = p.title_color;
  title.style.display = 'block';
  const titleText = el('span', '', null, p.title);
  title.textContent = '';
  title.appendChild(titleText);
  titleText.style.display = 'inline-block';
  fitText(title, 1000, 60, 32, titleText);
  const subBox = el('div', 'tc-sub', wrap);
  const sub = el('span', '', subBox);
  const cues = parseCues(p.cues);
  const focusRanges = parseRanges(p.focus_ranges);
  let lastCue = null;

  const hs = p.highlight_start;

  function renderFrame(t) {
    // 聚焦程度 f：0 = 上下分屏，1 = 卡片居中放大
    const f = rangesAmount(t, focusRanges, 0.35);

    main.style.transform = `scale(${1 + 0.04 * f})`;
    dim.style.opacity = (0.62 * f).toFixed(3);

    // 卡片开场下落 + 聚焦变换
    const enter = progress(t, 0, 0.45, ease.outCubic);
    const cardY = lerp(-60, 0, enter) + FOCUS_SHIFT_Y * f;
    card.style.transform = `translateY(${cardY.toFixed(2)}px) scale(${lerp(1, FOCUS_SCALE, f).toFixed(4)})`;
    card.style.opacity = enter.toFixed(3);

    // 场景切换：结尾大字出现时，前两个场景淡出
    const outro = progress(t, hs - 0.25, 0.25);
    intro.style.opacity = (1 - outro).toFixed(3);
    bars.style.opacity = (progress(t, p.bars_start, 0.2) * (1 - outro)).toFixed(3);
    hl.style.opacity = progress(t, hs, 0.2).toFixed(3);

    renderIntro(t);
    renderBars(t);
    renderHighlight(t);

    // 标题、字幕：聚焦时隐藏
    title.style.opacity = (progress(t, 0.15, 0.35) * (1 - f)).toFixed(3);
    const cue = cues.find((c) => t >= c.start && t < c.end) || null;
    if (cue !== lastCue) {
      sub.textContent = cue ? cue.text : '';
      lastCue = cue;
    }
    const cueAlpha = cue ? Math.min(progress(t, cue.start, 0.12), 1 - progress(t, cue.end - 0.12, 0.12)) : 0;
    subBox.style.display = p.subtitles_enabled === true ? '' : 'none';
    subBox.style.opacity = (cueAlpha * (1 - f)).toFixed(3);
    sub.style.display = cue ? '' : 'none';
  }

  function renderIntro(t) {
    const shown = clamp(Math.floor((t - p.typing_start) * p.typing_cps), 0, chars.length);
    const st = (t - p.fall_at) * SIM_HZ;
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      g.style.visibility = i < shown ? 'visible' : 'hidden';
      if (st > 0 && sim[i]) {
        const k = Math.min(sim[i].x.length - 1, Math.floor(st));
        g.style.transform = `translate(${sim[i].x[k].toFixed(1)}px, ${sim[i].y[k].toFixed(1)}px) rotate(${sim[i].r[k].toFixed(1)}deg)`;
      } else {
        g.style.transform = '';
      }
    }
    // 光标：打字中常亮，打完闪烁，散落后消失
    let cx;
    let cy;
    if (shown === 0) {
      const first = layout[0] || { x: CONTENT.w / 2, y: 150 };
      cx = first.x;
      cy = first.y;
    } else {
      const last = layout[shown - 1];
      cx = last.x + last.w + 4;
      cy = last.y;
    }
    const typing = t >= p.typing_start && t < typingEnd;
    const blinkOn = (t - typingEnd) % 1 < 0.55;
    const visible = t < p.fall_at && (typing || t < p.typing_start || blinkOn);
    cursor.style.opacity = visible ? '1' : '0';
    cursor.style.transform = `translate(${cx}px, ${cy + lineH * 0.1}px)`;
  }

  function renderBars(t) {
    baseline.style.transform = `scaleX(${progress(t, p.bars_start, 0.5, ease.inOutCubic).toFixed(3)})`;
    for (let i = 0; i < n; i++) {
      const a = barAppear(i);
      const grow = progress(t, a, 0.45, ease.outBack);
      // 全部出现后，依次弹跳，像敲击节拍
      let jump = 0;
      if (t > barsReady) {
        const beat = (t - barsReady) / 0.3;
        const idx = Math.floor(beat) % n;
        if (idx === i) jump = Math.sin((beat % 1) * Math.PI) * 22;
      }
      barEls[i].style.opacity = t >= a ? '1' : '0';
      barEls[i].style.transform = `translateY(${(-jump).toFixed(1)}px) scaleY(${Math.max(0, grow).toFixed(3)})`;
    }
    // 小球沿柱顶跳动
    if (t > barsReady) {
      const beat = (t - barsReady) / 0.3;
      const idx = Math.floor(beat) % n;
      const ph = beat % 1;
      const b = barEls[idx];
      const nb = barEls[(idx + 1) % n];
      const x0 = parseFloat(b.style.left) + barW / 2 - 11;
      const x1 = parseFloat(nb.style.left) + barW / 2 - 11;
      const y0 = parseFloat(b.style.top) - 22;
      const y1 = parseFloat(nb.style.top) - 22;
      const x = idx === n - 1 ? x0 : lerp(x0, x1, ph);
      const y = lerp(y0, idx === n - 1 ? y0 : y1, ph) - Math.sin(ph * Math.PI) * 70;
      ball.style.opacity = '1';
      ball.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    } else {
      ball.style.opacity = '0';
    }
  }

  function renderHighlight(t) {
    const a1 = progress(t, hs, 0.4, ease.outBack);
    const a2 = progress(t, hs + 0.15, 0.4, ease.outBack);
    w1.style.transform = `scale(${lerp(0.6, 1, a1).toFixed(3)})`;
    w1.style.opacity = clamp(a1 * 1.5).toFixed(3);
    w2.style.transform = `scale(${lerp(0.6, 1, a2).toFixed(3)})`;
    w2.style.opacity = clamp(a2 * 1.5).toFixed(3);
    mark.style.transform = `scaleX(${progress(t, hs + 0.55, 0.4, ease.inOutCubic).toFixed(3)})`;
    const on = t > hs + 0.8 && (t - hs) % 1 < 0.55;
    hlCursor.style.opacity = on ? '1' : '0';
  }

  return { renderFrame, duration };
}

/** 字母散落：固定步长的简单刚体模拟（重力、落地反弹、摩擦、左右边界）。 */
function simulateFall(chars, layout, rand, clamp) {
  const steps = Math.ceil(SIM_SEC * SIM_HZ);
  const dt = 1 / SIM_HZ;
  const g = 2600;
  return chars.map((ch, i) => {
    if (!ch.trim() || !layout[i]) return null;
    const L = layout[i];
    const floor = CONTENT.h - L.h + 6 - L.y; // 相对原位的落地位移
    const minX = -L.x;
    const maxX = CONTENT.w - L.w - L.x;
    let x = 0;
    let y = 0;
    let r = 0;
    let vx = (rand() - 0.5) * 520;
    let vy = -(180 + rand() * 520);
    let vr = (rand() - 0.5) * 760;
    const delay = Math.floor(i * 0.035 * SIM_HZ);
    const xs = new Float32Array(steps);
    const ys = new Float32Array(steps);
    const rs = new Float32Array(steps);
    for (let k = 0; k < steps; k++) {
      if (k >= delay) {
        vy += g * dt;
        x += vx * dt;
        y += vy * dt;
        r += vr * dt;
        if (y > floor) {
          y = floor;
          vy = Math.abs(vy) < 90 ? 0 : -vy * 0.38;
          vx *= 0.72;
          vr *= 0.5;
        }
        if (x < minX || x > maxX) {
          x = clamp(x, minX, maxX);
          vx = -vx * 0.5;
        }
        if (y >= floor && vy === 0) {
          vx *= 0.9;
          vr *= 0.85;
        }
      }
      xs[k] = x;
      ys[k] = y;
      rs[k] = r;
    }
    return { x: xs, y: ys, r: rs };
  });
}
