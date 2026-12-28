// 暗黑产品发布片：同一块界面渲染成清晰、模糊两层模拟浅景深；renderFrame(t) 是 t 的纯函数。
function bezier(x1, y1, x2, y2) {
  const f = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  return (x) => { if (x <= 0) return 0; if (x >= 1) return 1; let lo = 0, hi = 1; for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; if (f(x1, x2, m) < x) lo = m; else hi = m; } return f(y1, y2, (lo + hi) / 2); };
}
const SLOW = bezier(0.16, 1, 0.3, 1);
const STEP = 40 / 30;
const lines = (v) => String(v || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
const shots = (p) => [p.shot_list, p.shot_prompt, p.shot_doc, p.shot_wide, p.shot_end].map((x) => Math.max(1, Number(x) || 1));
export function duration(params) { return shots(params).reduce((a, b) => a + b, 0); }

export function create({ root, params, kit }) {
  const { clamp, lerp } = kit;
  const [a, b, c, d] = shots(params);
  const T = { list: 0, prompt: a, doc: a + b, wide: a + b + c, end: a + b + c + d };
  // 机位：x、y 是画面中心对准的界面坐标，z 是推近距离
  const POSE = [
    { x: 760, y: 430, z: 220, rx: 57, rz: -18 },
    { x: 780, y: 1240, z: 340, rx: 58, rz: -16 },
    { x: 1760, y: 400, z: 260, rx: 56, rz: -20 },
    { x: 1200, y: 740, z: -620, rx: 48, rz: -14 },
  ];
  const el = (cls, parent, text) => { const n = document.createElement('div'); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
  const box = el('dl', root);
  const rowsData = lines(params.rows).map((l) => l.split('|').map((s) => s.trim()));
  const activeIdx = clamp((Number(params.active_row) || 1) - 1, 0, Math.max(0, rowsData.length - 1));
  const promptChars = Array.from(String(params.prompt || ''));
  const body = lines(params.doc_body);

  const build = (lensCls) => {
    const lens = el('dl-lens ' + lensCls, box);
    const plane = el('dl-plane', lens);
    const nav = el('dl-nav', plane);
    el('dl-brand', nav, params.brand);
    lines(params.nav).forEach((n) => el('dl-navi', nav, n));
    const list = el('dl-list', plane);
    el('dl-h', list, params.list_title);
    const rows = rowsData.map(([id, text]) => { const r = el('dl-row', list); const dot = document.createElement('i'); r.appendChild(dot); el('', r, '').remove(); const s = document.createElement('span'); s.textContent = id; r.appendChild(s); const t = document.createElement('div'); t.textContent = text || ''; r.appendChild(t); return { r, dot }; });
    const input = el('dl-input', plane);
    const typed = document.createElement('span'); input.appendChild(typed);
    const caret = el('dl-caret', input);
    const doc = el('dl-doc', plane);
    const title = document.createElement('h2'); title.textContent = params.doc_title; doc.appendChild(title);
    const paras = body.map((t, i) => el('dl-para' + (i === 0 ? ' b' : ''), doc, t));
    const sweep = el('dl-sweep', plane);
    return { plane, rows, typed, caret, title, paras, sweep };
  };
  const layers = [build('blur'), build('sharp')];
  const end = el('dl-end', box, params.closing);

  const poseAt = (t) => {
    const keys = [T.list, T.prompt, T.doc, T.wide];
    let i = 0;
    while (i + 1 < keys.length && t >= keys[i + 1]) i++;
    const cur = POSE[i], prev = POSE[Math.max(0, i - 1)];
    const p = i === 0 ? 1 : SLOW(clamp((t - keys[i]) / STEP));
    const drift = t - keys[i];
    const o = {};
    for (const k of ['x', 'y', 'z', 'rx', 'rz']) o[k] = lerp(prev[k], cur[k], p);
    o.x += drift * 7; // 持续缓慢滑移
    return o;
  };
  const arrive = (t, at) => { const p = SLOW(clamp((t - at) / 1)); return { o: p, y: lerp(8, 0, p) }; };

  function renderFrame(t) {
    const showEnd = t >= T.end;
    end.style.display = showEnd ? 'grid' : 'none';
    end.style.color = showEnd ? `rgba(255,255,255,${clamp((t - T.end) / (18 / 30))})` : '';
    const pose = poseAt(t);
    const tf = `translate3d(960px, 540px, ${pose.z}px) rotateX(${pose.rx}deg) rotateZ(${pose.rz}deg) translate(${-pose.x}px,${-pose.y}px)`;
    const typedN = clamp(Math.floor((t - T.prompt - 0.9) * 15), 0, promptChars.length);
    for (const L of layers) {
      L.plane.style.transform = tf;
      L.rows.forEach((r, i) => {
        const s = arrive(t, 0.3 + i * 0.6);
        r.r.style.opacity = s.o; r.r.style.transform = `translateY(${s.y}px)`;
        r.dot.style.background = i === activeIdx && t >= 0.3 + i * 0.6 + 1 ? params.color_accent : '#3A3D44';
      });
      L.typed.textContent = promptChars.slice(0, typedN).join('');
      L.caret.style.visibility = Math.floor(t * 2) % 2 === 0 || (t > T.prompt && typedN < promptChars.length) ? 'visible' : 'hidden';
      const dt = t - T.doc;
      const ts = arrive(t, T.doc + 0.5); L.title.style.opacity = ts.o;
      L.paras.forEach((n, i) => { const s = arrive(t, T.doc + 1.1 + i * 0.6 + (i ? 0.6 : 0)); n.style.opacity = s.o; n.style.transform = `translateY(${s.y}px)`; });
      const sw = clamp((dt - 0.4) / 1.2);
      L.sweep.style.left = lerp(1200, 2400, sw) + 'px';
      L.sweep.style.opacity = dt > 0.4 && sw < 1 ? 1 : 0;
    }
  }
  return { renderFrame };
}
