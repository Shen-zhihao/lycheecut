// 口播画中画 · 线稿讲解 · 模板代码 v0.2。
// 开场口播全屏 → 缩成圆形画中画；主画面按“讲解场景”逐个呈现。场景有 8 种类型（单图、对比、步骤、数据、因果、清单、金句、手绘），
// v0.2 另有：新闻标题卡、用户素材（截图/视频，可圈出重点并推近）、观点（人物全屏 + 观点条）；
// 每个场景可用 pip 指定人物布局（br 右下圆形 / bl 左下圆形 / split 下半屏 / full 全屏），切换时 0.7 秒平滑过渡。
// 每个场景由若干“元素”组成，元素可以用 at 指定在说到某个词的时刻出现（秒，绝对时间）；不指定时自动错开。
// renderFrame(t) 是 t 的纯函数。场景数据由模型或用户以 JSON 填写，模板只渲染，不执行任何代码。

import { ICONS } from './icons.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const PIP_D = 380;
const PIP_CY = 1470;
const MARGIN = 70;
const W = 1080;
const STAGE_H = 940;
const SKETCH_CMDS = /^[MLHVCQSTAZmlhvcqstaz0-9.,\s-]*$/;

export function create(ctx) {
  const { root, params, slots, kit } = ctx;
  const { clamp, lerp, ease, progress, rng, strSeed, parseCues, fitText } = kit;

  // ---------- 工具 ----------
  const el = (tag, cls, parent, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  };
  const svg = (tag, attrs, parent) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  };
  const css = (n, s) => Object.assign(n.style, s);
  const stroke = (parentSvg, d, cls) => {
    const p = svg('path', { d, ...(cls ? { class: cls } : {}) }, parentSvg);
    const len = p.getTotalLength() || 1;
    p.style.strokeDasharray = `${len} ${len}`;
    p.style.strokeDashoffset = String(len);
    return { p, len };
  };
  /** 在 parent 里放一个 200×200 坐标系的线稿（图标或手绘路径），返回可逐笔绘制的路径。 */
  function lineArt(parent, x, y, size, iconKey, rawPaths, seed) {
    const s = svg('svg', { class: 'pl-art', viewBox: '0 0 200 200' }, parent);
    css(s, { left: x + 'px', top: y + 'px', width: size + 'px', height: size + 'px' });
    const icon = rawPaths ? null : ICONS[iconKey] || ICONS.bulb;
    const [bx, by, br] = icon ? icon.blob : [100, 100, 72];
    const blob = svg('path', { class: 'pl-blob', d: wobblyCircle(bx, by, br, rng(strSeed(seed))) }, s);
    const paths = (rawPaths || icon.paths).map((d) => stroke(s, d));
    return { s, blob, paths };
  }
  const drawPaths = (paths, p) => {
    const n = paths.length || 1;
    paths.forEach((pp, k) => {
      const a = clamp(p * (n * 0.6 + 0.4) - k * 0.6);
      pp.p.style.strokeDashoffset = (pp.len * (1 - ease.inOutCubic(clamp(a / 0.9)))).toFixed(1);
    });
  };
  /** 遮罩里升起的文字。 */
  function riseText(parent, text, cls, style) {
    const mask = el('div', 'pl-mask', parent);
    const inner = el('div', cls, mask, text);
    if (style) css(mask, style);
    return { mask, inner };
  }

  const wrap = el('div', 'pl', root);
  wrap.style.setProperty('--pl-accent', params.color_accent);
  wrap.style.setProperty('--pl-ink', params.color_ink);
  wrap.style.setProperty('--pl-paper', params.color_paper);

  const stage = el('div', 'pl-stage', wrap);

  // 主题卡（第一个场景出现前）
  const topic = el('div', 'pl-scene pl-topic', stage);
  const topicBox = el('div', 'pl-topic-box', topic, params.topic);
  fitText(topicBox, 900, 88, 44);

  // 人物全屏时也要显示的内容（观点条）放在 overlay，层级高于画中画
  const overlay = el('div', 'pl-overlay', wrap);
  // 素材使用登记：素材 ID → [{ scene, holder, startSec }]
  const materialUse = {};

  // ---------- 场景 ----------
  const sceneData = parseScenes(params.scenes);
  const scenes = sceneData.map((sd, i) => buildScene(sd, i));

  function buildScene(sd, i) {
    const box = el('div', 'pl-scene', stage);
    const seed = `${sd.type}-${i}`;
    let title = null;
    if (sd.title && sd.type !== 'chapter') {
      title = el('div', 'pl-scene-title', box, sd.title);
      fitText(title, 760, 40, 26);
    }
    const units = []; // 每个元素：{ dur, render(p) }
    let idle = () => {};
    const unit = (dur, render) => units.push({ dur, render });

    /** 素材外框：返回进入动画、重点推近、画圈和持续的缓慢推近。 */
    function mediaFrame(parent, scene, frame, rect) {
      const fr = el('div', 'pl-frame pl-frame-' + frame, parent);
      css(fr, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
      if (frame === 'browser') {
        const bar = el('div', 'pl-frame-bar', fr);
        for (let k = 0; k < 3; k++) el('i', '', bar);
      }
      if (frame === 'card') for (const c of ['a', 'b']) el('div', 'pl-tape ' + c, fr);
      const view = el('div', 'pl-frame-view', fr);
      const zoomer = el('div', 'pl-zoomer', view);
      const holder = el('div', 'pl-holder', zoomer);
      const id = String(scene.media || '');
      if (slots[id])
        (materialUse[id] = materialUse[id] || []).push({ scene, holder, startSec: Math.max(0, Number(scene.media_start) || 0) });
      else el('div', 'pl-missing', holder, '素材缺失：' + id);
      const VW = view.clientWidth || rect.width;
      const VH = view.clientHeight || rect.height;
      const out = {
        enter: (p) =>
          css(fr, {
            opacity: ease.outCubic(p).toFixed(3),
            transform: `translateY(${((1 - ease.outCubic(p)) * 50).toFixed(1)}px) rotate(${frame === 'card' ? -1.5 : 0}deg)`,
          }),
        idle: () => {},
      };
      const f = scene.focus;
      if (f && [f.x, f.y, f.w, f.h].every((v) => Number.isFinite(Number(v)))) {
        const fx = clamp(Number(f.x) / 100);
        const fy = clamp(Number(f.y) / 100);
        const fw = clamp(Number(f.w) / 100, 0.05, 1);
        const fh = clamp(Number(f.h) / 100, 0.05, 1);
        const s = clamp(0.6 / Math.max(fw, fh), 1, 2.6);
        const cx = (fx + fw / 2) * VW;
        const cy = (fy + fh / 2) * VH;
        const tx = clamp(VW / 2 - cx * s, VW - VW * s, 0);
        const ty = clamp(VH / 2 - cy * s, VH - VH * s, 0);
        out.focus = (p) => {
          const z = ease.inOutCubic(p);
          zoomer.style.transform = `translate(${(tx * z).toFixed(1)}px, ${(ty * z).toFixed(1)}px) scale(${lerp(1, s, z).toFixed(4)})`;
        };
        const rs = svg('svg', { class: 'pl-marks pl-frame-marks', viewBox: `0 0 ${VW} ${VH}` }, view);
        css(rs, { width: VW + 'px', height: VH + 'px' });
        const ex = fx * VW * s + tx + (fw * VW * s) / 2;
        const ey = fy * VH * s + ty + (fh * VH * s) / 2;
        const rx = (fw * VW * s) / 2 + 24;
        const ry = (fh * VH * s) / 2 + 18;
        const ring = stroke(
          rs,
          `M${ex - rx} ${ey} C${ex - rx} ${ey - ry * 1.3} ${ex + rx} ${ey - ry * 1.3} ${ex + rx} ${ey} C${ex + rx} ${ey + ry * 1.3} ${ex - rx * 0.9} ${ey + ry * 1.25} ${ex - rx * 1.05} ${ey - ry * 0.2}`,
          'pl-circle',
        );
        out.ring = (p) => (ring.p.style.strokeDashoffset = (ring.len * (1 - ease.inOutCubic(p))).toFixed(1));
      }
      // 持续缓慢推近（镜头不停）
      out.idle = (t) =>
        (holder.style.transform = `scale(${(1 + 0.05 * clamp((t - scene.start) / Math.max(1, scene.end - scene.start))).toFixed(4)})`);
      return out;
    }

    const kwBlock = (top, keyword, desc, maxW = 940) => {
      const kw = riseText(box, keyword, 'pl-kw', { top: top + 'px' });
      fitText(kw.inner, maxW, 104, 56);
      const kwW = Math.min(kw.inner.offsetWidth, maxW);
      const ul = svg('svg', { class: 'pl-underline', viewBox: `0 0 ${W} 40` }, box);
      css(ul, { top: top + 128 + 'px' });
      const u = stroke(ul, `M${540 - kwW / 2} 22 Q540 8 ${540 + kwW / 2} 20`, 'pl-ul');
      unit(0.45, (p) => (kw.inner.style.transform = `translateY(${((1 - ease.outCubic(p)) * 110).toFixed(1)}%)`));
      unit(0.4, (p) => (u.p.style.strokeDashoffset = (u.len * (1 - ease.inOutCubic(p))).toFixed(1)));
      if (desc) {
        const d = el('div', 'pl-desc', box, desc);
        css(d, { top: top + 190 + 'px' });
        unit(0.35, (p) =>
          css(d, {
            opacity: ease.outCubic(p).toFixed(3),
            transform: `translateY(${((1 - ease.outCubic(p)) * 20).toFixed(1)}px)`,
          }),
        );
      }
    };
    const artUnit = (art, dur = 0.9) =>
      unit(dur, (p) => {
        art.blob.style.transform = `scale(${ease.outBack(clamp(p * 2)).toFixed(3)})`;
        drawPaths(art.paths, p);
      });
    const fadeUnit = (node, dur = 0.35, dy = 20) =>
      unit(dur, (p) =>
        css(node, {
          opacity: ease.outCubic(p).toFixed(3),
          transform: `translateY(${((1 - ease.outCubic(p)) * dy).toFixed(1)}px)`,
        }),
      );

    switch (sd.type) {
      case 'chapter': {
        // 章节沿用人物布局；置于叠加层，使继承 full 时章节卡仍然可见。
        overlay.appendChild(box);
        box.classList.add('pl-chapter-scene');
        const card = el('div', 'pl-chapter-card', box);
        const number = el(
          'div',
          'pl-chapter-number',
          card,
          String(Math.max(1, Math.floor(Number(sd.index) || 1))).padStart(2, '0'),
        );
        const chapterTitle = el(
          'div',
          'pl-chapter-title',
          card,
          Array.from(String(sd.title || ''))
            .slice(0, 12)
            .join(''),
        );
        const underline = svg('svg', { class: 'pl-chapter-underline', viewBox: '0 0 800 40' }, card);
        const line = stroke(underline, 'M80 24 Q380 5 720 21');
        fadeUnit(card, 0.35, -24);
        unit(0.4, (p) =>
          css(number, { opacity: p.toFixed(3), transform: `scale(${lerp(0.82, 1, ease.outBack(p)).toFixed(3)})` }),
        );
        fadeUnit(chapterTitle, 0.35, 18);
        unit(0.45, (p) => (line.p.style.strokeDashoffset = (line.len * (1 - ease.inOutCubic(p))).toFixed(1)));
        if (sd.subtitle) {
          const subtitle = el('div', 'pl-chapter-subtitle', card, Array.from(String(sd.subtitle)).slice(0, 20).join(''));
          fadeUnit(subtitle, 0.3, 12);
        }
        break;
      }
      case 'compare': {
        // 左右对比：左边打叉，右边打勾
        const L = sd.left || {};
        const R = sd.right || {};
        const a1 = lineArt(box, 110, 110, 340, L.icon, null, seed + 'L');
        const a2 = lineArt(box, 630, 110, 340, R.icon, null, seed + 'R');
        const vs = el('div', 'pl-vs', box, sd.vs || 'VS');
        const l1 = el('div', 'pl-label', box, L.label || '');
        css(l1, { left: '60px', top: '480px', width: '440px' });
        const l2 = el('div', 'pl-label', box, R.label || '');
        css(l2, { left: '580px', top: '480px', width: '440px' });
        [l1, l2].forEach((n) => fitText(n, 440, 56, 30));
        const marks = svg('svg', { class: 'pl-marks', viewBox: `0 0 ${W} ${STAGE_H}` }, box);
        const x1 = stroke(marks, 'M380 120 L450 190', 'pl-bad');
        const x2 = stroke(marks, 'M450 120 L380 190', 'pl-bad');
        const ck = stroke(marks, 'M890 150 L920 182 L980 112', 'pl-good');
        artUnit(a1);
        fadeUnit(l1);
        unit(0.3, (p) => {
          x1.p.style.strokeDashoffset = (x1.len * (1 - clamp(p * 2))).toFixed(1);
          x2.p.style.strokeDashoffset = (x2.len * (1 - clamp(p * 2 - 1))).toFixed(1);
          a1.s.style.opacity = lerp(1, 0.45, p).toFixed(3);
        });
        unit(0.3, (p) =>
          css(vs, {
            opacity: p.toFixed(3),
            transform: `translate(-50%,-50%) scale(${lerp(0.6, 1, ease.outBack(p)).toFixed(3)})`,
          }),
        );
        artUnit(a2);
        fadeUnit(l2);
        unit(0.35, (p) => (ck.p.style.strokeDashoffset = (ck.len * (1 - ease.inOutCubic(p))).toFixed(1)));
        if (sd.desc) {
          const d = el('div', 'pl-desc', box, sd.desc);
          css(d, { top: '620px' });
          fadeUnit(d);
        }
        break;
      }
      case 'steps': {
        // 2～4 个步骤横排，用手绘箭头连接
        const items = (sd.items || []).slice(0, 4);
        const n = Math.max(1, items.length);
        const colW = W / n;
        const size = n >= 4 ? 190 : n === 3 ? 230 : 280;
        const STEP_Y = 300 - (size - 190) / 2;
        const arrows = svg('svg', { class: 'pl-marks', viewBox: `0 0 ${W} ${STAGE_H}` }, box);
        items.forEach((it, k) => {
          const cx = colW * (k + 0.5);
          const badge = el('div', 'pl-badge', box, String(k + 1));
          css(badge, { left: cx - 34 + 'px', top: STEP_Y - 90 + 'px' });
          const art = lineArt(box, cx - size / 2, STEP_Y, size, it.icon, null, seed + k);
          const lb = el('div', 'pl-label', box, it.label || '');
          css(lb, { left: cx - colW / 2 + 10 + 'px', top: STEP_Y + 20 + size + 'px', width: colW - 20 + 'px' });
          fitText(lb, colW - 20, 48, 28);
          unit(0.25, (p) =>
            css(badge, { opacity: p.toFixed(3), transform: `scale(${lerp(0.5, 1, ease.outBack(p)).toFixed(3)})` }),
          );
          artUnit(art, 0.7);
          fadeUnit(lb, 0.3);
          if (k < n - 1) {
            const xa = cx + size / 2 + 6;
            const xb = colW * (k + 1.5) - size / 2 - 6;
            const y = STEP_Y + size / 2;
            const arr = stroke(arrows, `M${xa} ${y} Q${(xa + xb) / 2} ${y - 26} ${xb} ${y}`, 'pl-arrow');
            const head = stroke(arrows, `M${xb - 18} ${y - 14} L${xb} ${y} L${xb - 20} ${y + 10}`, 'pl-arrow');
            unit(0.3, (p) => {
              arr.p.style.strokeDashoffset = (arr.len * (1 - clamp(p * 1.4))).toFixed(1);
              head.p.style.strokeDashoffset = (head.len * (1 - clamp(p * 3 - 2))).toFixed(1);
            });
          }
        });
        break;
      }
      case 'stat': {
        // 大数字跳动 + 小图表
        const raw = String(sd.value ?? '');
        const num = Number(raw.replace(/[^\d.-]/g, ''));
        const dec = (raw.split('.')[1] || '').replace(/\D/g, '').length;
        const bigWrap = el('div', 'pl-stat-wrap', box);
        const big = el('div', 'pl-stat', bigWrap);
        el('span', 'pl-stat-unit', big, sd.prefix || '');
        const val = el('span', '', big, raw);
        el('span', 'pl-stat-unit', big, sd.unit || '');
        fitText(big, 960, 240, 90);
        const lb = el('div', 'pl-label', box, sd.label || '');
        css(lb, { left: '60px', top: '430px', width: '960px' });
        fitText(lb, 960, 60, 32);
        unit(0.9, (p) => {
          const e = ease.outCubic(p);
          big.style.opacity = clamp(p * 3).toFixed(3);
          val.textContent = Number.isFinite(num) && raw ? (num * e).toFixed(dec) : raw;
          big.style.transform = `scale(${lerp(0.8, 1, ease.outBack(clamp(p * 1.5))).toFixed(3)})`;
        });
        fadeUnit(lb);
        if (sd.chart && sd.chart !== 'none') {
          const ch = svg('svg', { class: 'pl-marks', viewBox: `0 0 ${W} ${STAGE_H}` }, box);
          const axis = stroke(ch, 'M260 880 L820 880', 'pl-arrow');
          const down = sd.trend === 'down';
          const hs = down ? [190, 160, 130, 95, 60] : [60, 95, 130, 160, 200];
          if (sd.chart === 'line') {
            const pts = hs.map((h, k) => `${300 + k * 120} ${870 - h}`);
            const line = stroke(ch, `M${pts.join(' L')}`, 'pl-line');
            unit(0.8, (p) => {
              axis.p.style.strokeDashoffset = (axis.len * (1 - clamp(p * 2))).toFixed(1);
              line.p.style.strokeDashoffset = (line.len * (1 - ease.inOutCubic(p))).toFixed(1);
            });
          } else {
            const bars = hs.map((h, k) => {
              const b = el('div', 'pl-bar' + (k === hs.length - 1 ? ' hot' : ''), box);
              css(b, { left: 300 + k * 100 + 'px', top: 880 - h + 'px', height: h + 'px' });
              return b;
            });
            unit(0.8, (p) => {
              axis.p.style.strokeDashoffset = (axis.len * (1 - clamp(p * 2))).toFixed(1);
              bars.forEach((b, k) => (b.style.transform = `scaleY(${ease.outBack(clamp(p * 1.6 - k * 0.15)).toFixed(3)})`));
            });
          }
        }
        break;
      }
      case 'cause': {
        // A → B
        const A = sd.from || {};
        const B = sd.to || {};
        const a1 = lineArt(box, 60, 150, 320, A.icon, null, seed + 'A');
        const a2 = lineArt(box, 700, 150, 320, B.icon, null, seed + 'B');
        const l1 = el('div', 'pl-label', box, A.label || '');
        css(l1, { left: '20px', top: '500px', width: '400px' });
        const l2 = el('div', 'pl-label', box, B.label || '');
        css(l2, { left: '660px', top: '500px', width: '400px' });
        [l1, l2].forEach((n) => fitText(n, 400, 56, 30));
        const ar = svg('svg', { class: 'pl-marks', viewBox: `0 0 ${W} ${STAGE_H}` }, box);
        const arc = stroke(ar, 'M400 300 C470 220 610 220 680 300', 'pl-arrow');
        const head = stroke(ar, 'M650 282 L682 304 L650 316', 'pl-arrow');
        const mid = el('div', 'pl-mid', box, sd.arrow_label || '');
        artUnit(a1, 0.7);
        fadeUnit(l1, 0.3);
        unit(0.45, (p) => {
          arc.p.style.strokeDashoffset = (arc.len * (1 - clamp(p * 1.3))).toFixed(1);
          head.p.style.strokeDashoffset = (head.len * (1 - clamp(p * 3 - 2))).toFixed(1);
          mid.style.opacity = clamp(p * 2 - 0.6).toFixed(3);
        });
        artUnit(a2, 0.7);
        fadeUnit(l2, 0.3);
        if (sd.desc) {
          const d = el('div', 'pl-desc', box, sd.desc);
          css(d, { top: '640px' });
          fadeUnit(d);
        }
        break;
      }
      case 'list': {
        // 逐条打勾
        const items = (sd.items || []).slice(0, 4);
        const top0 = sd.title ? 150 : 110;
        const gap = items.length > 3 ? 170 : 200;
        items.forEach((txt, k) => {
          const y = top0 + k * gap;
          const row = svg('svg', { class: 'pl-marks', viewBox: `0 0 ${W} ${STAGE_H}` }, box);
          const sq = stroke(row, `M110 ${y + 18} L176 ${y + 14} L180 ${y + 82} L114 ${y + 86} Z`, 'pl-arrow');
          const ck = stroke(row, `M120 ${y + 48} L142 ${y + 72} L190 ${y + 6}`, 'pl-good');
          const t = riseText(box, typeof txt === 'string' ? txt : txt.text || '', 'pl-item', {
            left: '220px',
            top: y + 'px',
            width: '800px',
            textAlign: 'left',
          });
          fitText(t.inner, 800, 64, 34);
          unit(0.5, (p) => {
            sq.p.style.strokeDashoffset = (sq.len * (1 - clamp(p * 2))).toFixed(1);
            t.inner.style.transform = `translateY(${((1 - ease.outCubic(clamp(p * 1.4 - 0.2))) * 110).toFixed(1)}%)`;
            ck.p.style.strokeDashoffset = (ck.len * (1 - clamp(p * 2.2 - 1.2))).toFixed(1);
          });
        });
        break;
      }
      case 'quote': {
        // 金句：大引号 + 高亮词
        const q = svg('svg', { class: 'pl-marks', viewBox: `0 0 ${W} ${STAGE_H}` }, box);
        const q1 = stroke(q, 'M150 170 C110 170 100 230 140 240 C150 262 130 290 104 300', 'pl-quote');
        const q2 = stroke(q, 'M240 170 C200 170 190 230 230 240 C240 262 220 290 194 300', 'pl-quote');
        const text = String(sd.text || '');
        const hl = String(sd.highlight || '');
        const box2 = el('div', 'pl-quote-text', box);
        const idx = hl ? text.indexOf(hl) : -1;
        let mark = null;
        if (idx >= 0) {
          box2.append(document.createTextNode(text.slice(0, idx)));
          const m = el('span', 'pl-hl', box2);
          mark = el('i', '', m);
          m.append(document.createTextNode(hl));
          box2.append(document.createTextNode(text.slice(idx + hl.length)));
        } else box2.textContent = text;
        fitTextHeight(box2, 520, 92, 52);
        unit(0.4, (p) => {
          q1.p.style.strokeDashoffset = (q1.len * (1 - clamp(p * 1.6))).toFixed(1);
          q2.p.style.strokeDashoffset = (q2.len * (1 - clamp(p * 1.6 - 0.6))).toFixed(1);
        });
        fadeUnit(box2, 0.5, 30);
        if (mark) unit(0.45, (p) => (mark.style.transform = `scaleX(${ease.inOutCubic(p).toFixed(3)})`));
        if (sd.author) {
          const a = el('div', 'pl-desc', box, `—— ${sd.author}`);
          css(a, { top: '760px' });
          fadeUnit(a);
        }
        break;
      }
      case 'sketch': {
        // 模型手绘：只接受 200×200 坐标内的路径数据（M/L/H/V/C/Q/S/T/A/Z 与数字），最多 16 条
        const safe = (Array.isArray(sd.paths) ? sd.paths : [])
          .map((d) => String(d))
          .filter((d) => d.length <= 600 && SKETCH_CMDS.test(d))
          .slice(0, 16);
        const art = lineArt(box, 290, 40, 500, sd.icon, safe.length ? safe : null, seed);
        artUnit(art, Math.min(2.2, 0.5 + safe.length * 0.12));
        kwBlock(580, sd.keyword || '', sd.desc || '');
        idle = (t) => (art.s.style.transform = `translateY(${(Math.sin((t + i) * 2.2) * 6).toFixed(1)}px)`);
        break;
      }
      case 'headline': {
        // 新闻标题卡：标签、来源与日期、大标题，可配一张素材
        const card = el('div', 'pl-news', box);
        const head = el('div', 'pl-news-head', card);
        if (sd.tag) el('span', 'pl-news-tag', head, sd.tag);
        el('span', 'pl-news-src', head, [sd.source, sd.date].filter(Boolean).join(' · '));
        const tt = el('div', 'pl-news-title', card, sd.title || '');
        fitTextHeight(tt, 230, 80, 44);
        unit(0.45, (p) =>
          css(card, {
            opacity: ease.outCubic(p).toFixed(3),
            transform: `translateY(${((1 - ease.outCubic(p)) * -40).toFixed(1)}px) rotate(-1deg)`,
          }),
        );
        fadeUnit(tt, 0.4, 24);
        if (sd.media) {
          const fr = mediaFrame(box, sd, 'browser', { left: 110, top: 430, width: 860, height: 470 }, i);
          unit(0.5, fr.enter);
          if (fr.focus) unit(0.8, fr.focus);
          if (fr.ring) unit(0.45, fr.ring);
          idle = fr.idle;
        }
        break;
      }
      case 'media': {
        // 用户素材：卡片 / 浏览器 / 手机三种外框，可指定重点区域（推近 + 手绘圈）
        const frame = ['card', 'browser', 'phone'].includes(sd.frame) ? sd.frame : 'card';
        const rect =
          frame === 'phone'
            ? { left: 330, top: 20, width: 420, height: 760 }
            : frame === 'browser'
              ? { left: 60, top: 60, width: 960, height: 620 }
              : { left: 100, top: 50, width: 880, height: 640 };
        const fr = mediaFrame(box, sd, frame, rect, i);
        unit(0.5, fr.enter);
        const capTop = rect.top + rect.height + (frame === 'phone' ? 30 : 50);
        if (sd.caption) {
          const cap = riseText(box, sd.caption, 'pl-kw pl-cap', { top: capTop + 'px' });
          fitText(cap.inner, 940, 64, 36);
          unit(0.45, (p) => (cap.inner.style.transform = `translateY(${((1 - ease.outCubic(p)) * 110).toFixed(1)}%)`));
        }
        if (sd.source) {
          const src = el('div', 'pl-src', box, `来源：${sd.source}`);
          css(src, { top: capTop + (sd.caption ? 100 : 0) + 'px' });
          fadeUnit(src, 0.3, 10);
        }
        if (fr.focus) unit(0.8, fr.focus);
        if (fr.ring) unit(0.45, fr.ring);
        idle = fr.idle;
        break;
      }
      case 'opinion': {
        // 观点：配合人物全屏，在画面下部显示观点条
        overlay.appendChild(box);
        box.classList.add('pl-opinion-box');
        const bar = el('div', 'pl-opinion', box);
        const lb = el('span', 'pl-opinion-label', bar, sd.label || '观点');
        const tx = riseText(bar, sd.text || '', 'pl-opinion-text', {
          position: 'relative',
          left: '0',
          right: '0',
          textAlign: 'left',
        });
        fitTextHeight(tx.inner, 200, 72, 44);
        unit(0.3, (p) => css(lb, { opacity: p.toFixed(3), transform: `scale(${lerp(0.6, 1, ease.outBack(p)).toFixed(3)})` }));
        unit(0.5, (p) => (tx.inner.style.transform = `translateY(${((1 - ease.outCubic(p)) * 110).toFixed(1)}%)`));
        break;
      }
      default: {
        // single：单个图标 + 关键词 + 说明（v0.1 的样式）
        const art = lineArt(box, 290, 40, 500, sd.icon, null, seed);
        const sparks = [0, 1, 2].map((k) => {
          const a = -Math.PI / 2 + (k - 1) * 0.7;
          return stroke(
            art.s,
            `M${(100 + Math.cos(a) * 96).toFixed(1)} ${(100 + Math.sin(a) * 96).toFixed(1)} L${(100 + Math.cos(a) * 112).toFixed(1)} ${(100 + Math.sin(a) * 112).toFixed(1)}`,
            'pl-spark',
          );
        });
        unit(0.9, (p) => {
          art.blob.style.transform = `scale(${ease.outBack(clamp(p * 2)).toFixed(3)})`;
          drawPaths(art.paths, clamp(p * 1.15));
          sparks.forEach((s, k) => (s.p.style.strokeDashoffset = (s.len * (1 - clamp(p * 6 - 4.6 - k * 0.3))).toFixed(1)));
        });
        kwBlock(580, sd.keyword || '', sd.desc || '');
        idle = (t) =>
          (art.s.style.transform = `translateY(${(Math.sin((t + i) * 2.2) * 6).toFixed(1)}px) rotate(${(Math.sin((t + i) * 1.6) * 1.5).toFixed(2)}deg)`);
      }
    }

    // 每个元素的出现时刻：at 里给了就按 at（绝对秒），否则从场景开始后 0.15 秒起自动错开
    const at = Array.isArray(sd.at) ? sd.at.map(Number) : [];
    const times = [];
    let cursor = sd.start + 0.15;
    const auto = [];
    units.forEach((u, k) => {
      const given = at[k];
      const ok = Number.isFinite(given) && given >= sd.start && given < sd.end;
      const tk = ok ? given : cursor;
      times.push(tk);
      if (!ok) auto.push(k);
      cursor = Math.max(cursor, tk) + Math.min(0.45, u.dur * 0.6);
    });
    // 自动错开的元素要在场景前 55% 的时间里出完，否则按比例压缩
    const limit = sd.start + 0.15 + (sd.end - sd.start) * 0.55;
    const lastAuto = auto.length ? times[auto[auto.length - 1]] : 0;
    if (auto.length && lastAuto > limit) {
      const k = (limit - sd.start - 0.15) / (lastAuto - sd.start - 0.15);
      auto.forEach((i) => (times[i] = sd.start + 0.15 + (times[i] - sd.start - 0.15) * k));
    }
    // 全部渲染为初始状态
    units.forEach((u) => u.render(0));
    if (title) css(title, { opacity: '0' });
    return { sd, box, units, times, idle, title };
  }

  // ---------- 双语字幕 ----------
  const sub = el('div', 'pl-sub', wrap);
  const subZh = el('div', 'pl-sub-zh', sub);
  const subEn = el('div', 'pl-sub-en', sub);
  const cues = parseCues(params.cues).map((c) => {
    const [zh, en] = c.text.split(/\s+\|\s+/);
    return { ...c, zh: zh || '', en: en || '' };
  });
  let lastCue = null;

  // ---------- 进度点 ----------
  const chapters = scenes.filter((scene) => scene.sd.type === 'chapter');
  const dots = el('div', 'pl-dots', wrap);
  const dotEls = (chapters.length ? chapters : scenes).map(() => el('div', 'pl-dot', dots));
  const step = el('div', 'pl-step', wrap);
  if (chapters.length) step.classList.add('pl-chapter-progress');

  // ---------- 人物布局 ----------
  const LAYOUTS = {
    br: { x: W - MARGIN - PIP_D, y: PIP_CY - PIP_D / 2, w: PIP_D, h: PIP_D, r: PIP_D / 2, b: 9 },
    bl: { x: MARGIN, y: PIP_CY - PIP_D / 2, w: PIP_D, h: PIP_D, r: PIP_D / 2, b: 9 },
    split: { x: 60, y: 1120, w: 960, h: 740, r: 40, b: 9 },
    full: { x: 0, y: 0, w: W, h: 1920, r: 0, b: 0 },
  };
  const corner = params.pip_side === 'left' ? 'bl' : 'br';
  const shrinkAt = Math.max(0, Number(params.intro_sec) || 0);
  const firstStart = scenes.length ? scenes[0].sd.start : Infinity;
  // 布局变化点：开场全屏 → intro_sec 后默认角落 → 各场景按 pip 切换；没写 pip 的场景沿用上一个
  const changes = [
    { t: -1, layout: 'full' },
    { t: shrinkAt, layout: corner },
  ];
  let lastLayout = corner;
  scenes.forEach((sc) => {
    const sd = sc.sd;
    if (sd.type === 'chapter') return; // 章节卡严格继承前一布局，包括 full，不产生切换。
    let want = LAYOUTS[sd.pip] ? sd.pip : null;
    if (sd.type === 'opinion' && !want) want = 'full';
    if (want === 'full' && sd.type !== 'opinion' && sd.type !== 'quote') want = null; // 有画面内容的场景不能被全屏人物盖住
    if (!want) want = lastLayout === 'full' ? corner : lastLayout;
    if (want !== lastLayout) changes.push({ t: Math.max(sd.start, shrinkAt + 0.7), layout: want });
    lastLayout = want;
  });
  changes.sort((x, y) => x.t - y.t);
  const isCorner = (l) => l === 'br' || l === 'bl';
  const layoutAt = (t) => {
    let j = 0;
    for (let k = 0; k < changes.length; k++) if (t >= changes[k].t) j = k;
    const cur = changes[j];
    const prev = changes[Math.max(0, j - 1)];
    const p = j === 0 ? 1 : progress(t, cur.t, 0.7, ease.inOutCubic);
    const A = LAYOUTS[prev.layout];
    const B = LAYOUTS[cur.layout];
    const g = {};
    for (const key of ['x', 'y', 'w', 'h', 'r', 'b']) g[key] = lerp(A[key], B[key], p);
    const amt = (name) => (cur.layout === name ? p : 0) + (prev.layout === name ? 1 - p : 0);
    return {
      g,
      p,
      cur: cur.layout,
      prev: prev.layout,
      cornerAmt: (isCorner(cur.layout) ? p : 0) + (isCorner(prev.layout) ? 1 - p : 0),
      fullAmt: amt('full'),
      splitAmt: amt('split'),
    };
  };

  // ---------- 画中画 ----------
  const pip = el('div', 'pl-pip', wrap);
  pip.appendChild(slots.main.el);
  slots.main.media.style.objectPosition = `${clamp(params.focus_x, 0, 100)}% ${clamp(params.focus_y, 0, 100)}%`;
  const ring = el('div', 'pl-ring', wrap);
  wrap.appendChild(overlay);

  function renderFrame(t) {
    const L = layoutAt(t);
    const g = L.g;
    css(pip, {
      left: g.x.toFixed(1) + 'px',
      top: g.y.toFixed(1) + 'px',
      width: g.w.toFixed(1) + 'px',
      height: g.h.toFixed(1) + 'px',
      borderRadius: g.r.toFixed(1) + 'px',
      borderWidth: g.b.toFixed(1) + 'px',
      boxShadow: `0 18px 40px rgba(0,0,0,${(0.28 * (1 - L.fullAmt)).toFixed(3)})`,
    });
    const rd = g.w + 44;
    css(ring, {
      width: rd + 'px',
      height: rd + 'px',
      left: g.x + g.w / 2 - rd / 2 + 'px',
      top: g.y + g.h / 2 - rd / 2 + 'px',
      opacity: (L.cornerAmt * progress(t, shrinkAt + 0.5, 0.4)).toFixed(3),
      transform: `rotate(${(t * 12) % 360}deg)`,
    });
    const tIn = progress(t, shrinkAt + 0.35, 0.5, ease.outBack);
    const tOut = progress(t, firstStart - 0.3, 0.3, ease.inCubic);
    topic.style.opacity = clamp(tIn * 1.4 * (1 - tOut)).toFixed(3);
    topic.style.transform = `translateY(${lerp(40, 0, tIn) - 40 * tOut}px) rotate(${lerp(-4, -1.5, tIn).toFixed(2)}deg) scale(${lerp(0.85, 1, tIn).toFixed(3)})`;

    let current = -1;
    scenes.forEach((sc, i) => {
      const { start, end } = sc.sd;
      if (t < start || t >= end) {
        if (sc.box.style.visibility !== 'hidden') sc.box.style.visibility = 'hidden';
        return;
      }
      current = i;
      sc.box.style.visibility = 'visible';
      const exit = progress(t, end - 0.3, 0.3, ease.inCubic);
      const enter = progress(t, start, 0.3, ease.outCubic);
      sc.box.style.opacity = (enter * (1 - exit)).toFixed(3);
      sc.box.style.transform = `translateY(${((1 - enter) * 30 - 40 * exit).toFixed(1)}px)`;
      if (sc.title) sc.title.style.opacity = progress(t, start, 0.3).toFixed(3);
      sc.units.forEach((u, k) => u.render(clamp((t - sc.times[k]) / u.dur)));
      sc.idle(t);
    });

    const chapterCardActive = current >= 0 && scenes[current].sd.type === 'chapter';
    const chapterOnVideo = chapterCardActive && L.fullAmt + L.splitAmt > 0.5;
    for (const node of [dots, step]) {
      node.classList.toggle('pl-chapter-active', chapterCardActive);
      node.classList.toggle('pl-chapter-on-video', chapterOnVideo);
    }
    const uiIn = progress(t, shrinkAt + 0.4, 0.4) * (chapterCardActive ? 1 : L.cornerAmt);
    dots.style.opacity = step.style.opacity = uiIn.toFixed(3);
    const nowCorner = isCorner(L.cur) ? L.cur : isCorner(L.prev) ? L.prev : corner;
    const onLeft = nowCorner !== 'bl';
    const sideX = onLeft ? MARGIN : W - MARGIN - 420;
    css(dots, { left: sideX + 'px', width: '420px', justifyContent: onLeft ? 'flex-start' : 'flex-end' });
    css(step, { left: sideX + 'px', width: '420px', textAlign: onLeft ? 'left' : 'right' });
    const chapterIndex = chapters.findLastIndex((scene) => t >= scene.sd.start);
    const progressIndex = chapters.length ? chapterIndex : current;
    dotEls.forEach((d, i) => d.classList.toggle('on', i <= progressIndex));
    const chapter = chapters[chapterIndex]?.sd;
    const chapterTitle = chapter ? Array.from(String(chapter.title || '')) : [];
    const shortTitle = chapterTitle.slice(0, 8).join('') + (chapterTitle.length > 8 ? '…' : '');
    const label = chapters.length
      ? chapter
        ? `第 ${chapter.index} 章 · ${shortTitle}`
        : ''
      : current >= 0
        ? `${current + 1} / ${scenes.length}`
        : '';
    if (step.textContent !== label) step.textContent = label;

    const cue = cues.find((c) => t >= c.start && t < c.end) || null;
    if (cue !== lastCue) {
      subZh.textContent = cue ? cue.zh : '';
      subEn.textContent = cue ? cue.en : '';
      subEn.style.display = cue && cue.en ? '' : 'none';
      fitText(subZh, 960, 50, 30);
      lastCue = cue;
    }
    const ca = cue ? Math.min(progress(t, cue.start, 0.12), 1 - progress(t, cue.end - 0.12, 0.12)) : 0;
    sub.style.display = params.subtitles_enabled === true ? '' : 'none';
    sub.style.opacity = ca.toFixed(3);
    // 角落布局：字幕在主画面下方（深色字）；下半屏和全屏：字幕压在人物画面上（白字）
    const onVideo = L.fullAmt + L.splitAmt > 0.5;
    sub.style.top = (1112 * L.cornerAmt + 1690 * L.splitAmt + 1560 * L.fullAmt).toFixed(1) + 'px';
    subZh.style.color = onVideo ? '#fff' : '';
    subEn.style.color = onVideo ? 'rgba(255,255,255,0.85)' : '';
    sub.style.textShadow = onVideo ? '0 2px 8px rgba(0,0,0,0.65)' : 'none';
    // 素材放到当前使用它的场景里
    for (const [id, uses] of Object.entries(materialUse)) {
      const u = uses.find((x) => t >= x.scene.start && t < x.scene.end);
      if (u && slots[id].el.parentNode !== u.holder) u.holder.appendChild(slots[id].el);
    }
    sub.style.zIndex = '5';
  }

  /** 多行文字：缩小字号直到高度不超过 maxH。 */
  function fitTextHeight(node, maxH, base, min) {
    let s = base;
    node.style.fontSize = s + 'px';
    while (node.scrollHeight > maxH && s > min) {
      s -= 4;
      node.style.fontSize = s + 'px';
    }
  }

  /** 素材时间：图片固定第 0 帧；视频从所在场景开始播放（加 media_start）；不在使用中返回 null。 */
  function slotTime(id, t) {
    if (id === 'main') return t;
    const uses = materialUse[id];
    if (!uses) return null;
    if (slots[id].still) return 0;
    const u = uses.find((x) => t >= x.scene.start - 0.1 && t < x.scene.end);
    return u ? Math.max(0, t - u.scene.start) + u.startSec : null;
  }

  return { renderFrame, slotTime };
}

/** 场景参数：JSON 数组（字符串或数组均可）。无效的场景直接丢弃，按开始时间排序。 */
export function parseScenes(value) {
  let arr = value;
  if (typeof value === 'string') {
    try {
      arr = JSON.parse(value || '[]');
    } catch {
      arr = [];
    }
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((s) => s && typeof s === 'object' && Number(s.end) > Number(s.start))
    .map((s) => ({ ...s, start: Number(s.start), end: Number(s.end), type: SCENE_TYPES.includes(s.type) ? s.type : 'single' }))
    .sort((a, b) => a.start - b.start);
}

export const SCENE_TYPES = [
  'single',
  'compare',
  'steps',
  'stat',
  'cause',
  'list',
  'quote',
  'sketch',
  'headline',
  'media',
  'opinion',
  'chapter',
];

function wobblyCircle(cx, cy, r, rand) {
  const n = 10;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = r * (0.9 + rand() * 0.2);
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n; i++) {
    const p1 = pts[(i + 1) % n];
    const p0 = pts[i];
    d += ` Q${p0[0].toFixed(1)} ${p0[1].toFixed(1)} ${((p0[0] + p1[0]) / 2).toFixed(1)} ${((p0[1] + p1[1]) / 2).toFixed(1)}`;
  }
  return d + ' Z';
}
