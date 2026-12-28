// 多机位双语访谈：renderFrame(t) 是 t 的纯函数；机位硬切，三路素材共用同一时间轴。
const W = 1440, H = 1080, MARGIN = 84;
const AUTO = ['main', 'close', 'main', 'punch', 'main', 'wide'];

function parseCards(value) {
  return String(value || '').split(/\r?\n/).map((line) => {
    const p = line.split('|').map((s) => s.trim());
    const m = (p[0] || '').match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
    return m && p.length >= 4 ? { start: +m[1], end: +m[2], style: p[1], small: p[2], big: p[3].split('/').map((s) => s.trim()).filter(Boolean) } : null;
  }).filter(Boolean).sort((a, b) => a.start - b.start);
}
function parseCuts(value) {
  return String(value || '').split(/\r?\n/).map((line) => {
    const m = line.trim().match(/^(\d+(?:\.\d+)?)\s+(main|punch|close|wide)$/);
    return m ? { at: +m[1], cam: m[2] } : null;
  }).filter(Boolean).sort((a, b) => a.at - b.at);
}

export function create({ root, params, slots, kit, duration }) {
  const { clamp } = kit;
  const el = (cls, parent, text) => { const n = document.createElement('div'); n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
  const box = el('mc', root);
  const fx = Number(params.focus_x), fy = Number(params.focus_y);
  const position = `${fx}% ${fy}%`;

  // 机位图层：缺失时回退到正面机位的数字放大
  const layers = {};
  for (const id of ['main', 'cam2', 'cam3']) {
    if (id !== 'main' && !slots[id]?.present) continue;
    const holder = el('mc-cam', box);
    holder.appendChild(slots[id].el);
    holder.style.transformOrigin = position;
    slots[id].media.style.objectPosition = position;
    layers[id] = holder;
  }
  const CAM = {
    main: { layer: 'main', s: 1 },
    punch: { layer: 'main', s: 1.15 },
    close: layers.cam2 ? { layer: 'cam2', s: 1 } : { layer: 'main', s: 1.7 },
    wide: layers.cam3 ? { layer: 'cam3', s: 1 } : { layer: 'main', s: 1 },
  };

  const explicit = parseCuts(params.cuts);
  const every = Math.max(2, Number(params.cut_every) || 8);
  const cuts = explicit.length ? [{ at: 0, cam: explicit[0].at > 0 ? 'main' : explicit[0].cam }, ...explicit.filter((c) => c.at > 0)]
    : Array.from({ length: Math.ceil(duration / every) }, (_, i) => ({ at: i * every, cam: AUTO[i % AUTO.length] }));
  const camAt = (t) => { let c = cuts[0]; for (const x of cuts) if (x.at <= t + 1e-6) c = x; else break; return c.cam; };

  // 大字（人物后面的层）
  const hasCutout = Boolean(slots.cutout?.present);
  const maxLeft = (Number(params.face_left) / 100) * W - MARGIN - 20;
  const fit = (node, base, maxW) => { node.style.fontSize = base + 'px'; if (node.offsetWidth > maxW) node.style.fontSize = (base * maxW) / node.offsetWidth + 'px'; };
  const cards = parseCards(params.cards).map((c) => {
    const node = el('mc-card', box);
    return { ...c, node, built: {} };
  });
  const buildCard = (c, style) => {
    if (c.built[style]) return c.built[style];
    const g = el('', c.node);
    g.style.cssText = 'position:absolute;inset:0';
    if (style === 'left') {
      const s = el('mc-t mc-small', g, c.small); s.style.cssText += `left:93px;top:155px;font-size:44px`;
      c.big.forEach((line, i) => { const b = el('mc-t mc-big', g, line); b.style.cssText += `left:93px;top:${261 + i * 120}px`; fit(b, 78, Math.max(380, maxLeft + 60)); });
    } else if (hasCutout) {
      const b = el('mc-t mc-big', g, c.big.join(' ')); b.style.cssText += 'left:0;right:0;text-align:center;top:27px'; fit(b, 150, W - 160);
      const s = el('mc-t mc-big', g, c.small); s.style.cssText += `left:84px;top:247px;font-size:84px`;
    } else {
      const b = el('mc-t mc-big', g, c.big.join(' ')); b.style.cssText += `left:${MARGIN}px;top:40px`; fit(b, 150, maxLeft);
      const s = el('mc-t mc-big', g, c.small); s.style.cssText += `left:${MARGIN}px;top:230px`; fit(s, 84, maxLeft);
    }
    c.built[style] = g;
    return g;
  };

  // 人物抠像层在大字之上、字幕之下
  let cut = null;
  if (hasCutout) {
    cut = el('mc-cam', box);
    cut.appendChild(slots.cutout.el);
    cut.style.transformOrigin = position;
    slots.cutout.media.style.objectPosition = position;
    slots.cutout.el.style.background = 'transparent';
  }

  // 字幕
  const subs = params.subtitles_enabled === true ? kit.parseCues(params.cues).map((c) => { const [zh, en = ''] = c.text.split('|').map((s) => s.trim()); return { ...c, zh, en }; }) : [];
  const zhNode = el('mc-sub', box); zhNode.style.top = '912px';
  const enNode = el('mc-sub', box); enNode.style.top = '980px';

  function renderFrame(t) {
    const cam = CAM[camAt(t)] || CAM.main;
    for (const [id, layer] of Object.entries(layers)) {
      layer.style.display = id === cam.layer ? '' : 'none';
      if (id === cam.layer) layer.style.transform = `scale(${cam.s})`;
    }
    const useCut = cut && cam.layer === 'main';
    if (cut) { cut.style.display = useCut ? '' : 'none'; if (useCut) cut.style.transform = `scale(${cam.s})`; }
    const camName = camAt(t);
    for (const c of cards) {
      const on = t >= c.start && t < c.end;
      c.node.style.display = on ? '' : 'none';
      if (!on) continue;
      const style = c.style === 'left' || c.style === 'top' ? c.style : camName === 'close' ? 'left' : 'top';
      const g = buildCard(c, style);
      for (const child of c.node.children) child.style.display = child === g ? '' : 'none';
      c.node.style.opacity = Math.min(clamp((t - c.start) / 0.4), clamp((c.end - t) / 0.4));
    }
    const cue = subs.find((c) => t >= c.start && t < c.end);
    zhNode.textContent = cue ? cue.zh : '';
    enNode.textContent = cue ? cue.en : '';
  }
  const slotTime = (id, t) => t;
  return { renderFrame, slotTime };
}
