import { checkedScenes } from './assets/scene-data.js';
import { computeSceneLayout, getStageDimensions, HAND_DRAWN_ICONS } from './assets/hand-drawn.js';

const svgNamespace = 'http://www.w3.org/2000/svg';

function svgEl(tag, parent, attributes = {}) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  parent.appendChild(node);
  return node;
}

function measureStrokePath(path) {
  let length = 0;
  try { length = path.getTotalLength(); } catch { length = 0; }
  if (length > 0) path.style.strokeDasharray = `${length} ${length}`;
  return { path, length };
}

function renderCustomOrIcon(parent, node) {
  const { x, y, size } = node.iconBox;
  const iconGroup = svgEl('g', parent, {
    class: `gl-icon gl-${node.tone}`,
    transform: `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${(size / 100).toFixed(4)})`,
  });
  const sourcePaths = node.custom_paths?.length ? node.custom_paths : (HAND_DRAWN_ICONS[node.icon] || HAND_DRAWN_ICONS.spark);
  const paths = sourcePaths.map(d => measureStrokePath(svgEl('path', iconGroup, { d })));

  if (node.custom_paths?.length) {
    try {
      const box = iconGroup.getBBox();
      if (box.width > 0 && box.height > 0) {
        const innerSize = size * 0.86;
        const scale = Math.min(innerSize / box.width, innerSize / box.height);
        const tx = x + (size - box.width * scale) / 2 - box.x * scale;
        const ty = y + (size - box.height * scale) / 2 - box.y * scale;
        iconGroup.setAttribute('transform', `translate(${tx.toFixed(1)} ${ty.toFixed(1)}) scale(${scale.toFixed(4)})`);
      }
    } catch { /* Keep default 0..100 transform */ }
  }
  return paths;
}

export function create({ root, slots, params, canvas, kit }) {
  const { clamp, fitText, lerp, progress, ease, rangesAmount } = kit;
  const landscape = params?.aspect_ratio === '16:9' || (canvas && canvas.width > canvas.height);
  const canvasW = canvas.width;
  const canvasH = canvas.height;
  const compactPortrait = !landscape && canvasW * 4 === canvasH * 3;
  const stageDim = getStageDimensions(landscape);

  const element = (tag, className, parent, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.appendChild(node);
    return node;
  };

  const orientation = landscape ? 'is-landscape' : compactPortrait ? 'is-portrait-3-4' : '';
  const paper = element('div', ['gl-paper', orientation].filter(Boolean).join(' '), root);
  const topic = element('div', 'gl-topic', paper, params.topic);
  fitText(topic, landscape ? 1200 : 900, landscape ? 36 : 42, 26);

  const scenes = checkedScenes(params.scenes ?? []).map(scene => {
    const panel = element('section', 'gl-scene', paper);
    const title = element('h1', 'gl-title', panel, scene.title);
    fitText(title, landscape ? 1220 : 940, landscape ? 62 : 74, 40);
    const stage = element('div', 'gl-stage', panel);
    const drawing = svgEl('svg', stage, {
      class: 'gl-drawing',
      viewBox: `0 0 ${stageDim.width} ${stageDim.height}`,
      preserveAspectRatio: 'xMidYMid meet',
    });

    const plan = computeSceneLayout(scene, { landscape });

    const backdropItems = plan.backdropPaths.map(item => {
      const p = svgEl('path', drawing, { class: `gl-backdrop gl-${item.tone}`, d: item.d });
      return measureStrokePath(p);
    });

    const nodeItems = plan.nodes.map(node => {
      const group = svgEl('g', drawing, {
        class: `gl-node gl-node-${node.tone}${node.emphasis ? ' is-emphasis' : ''}`,
      });
      let halo = null;
      if (node.emphasis && node.haloPath) {
        halo = svgEl('path', group, {
          class: 'gl-node-halo',
          d: node.haloPath,
        });
      }
      const fill = svgEl('path', group, {
        class: `gl-node-fill gl-fill-${node.tone}${node.emphasis ? ' is-emphasis' : ''}`,
        d: node.framePath,
      });
      const frame = measureStrokePath(svgEl('path', group, {
        class: `gl-node-frame gl-${node.tone}`,
        d: node.framePath,
      }));
      const iconPaths = renderCustomOrIcon(group, node);

      const textGroup = svgEl('g', group, { class: 'gl-node-copy' });
      const labelEl = svgEl('text', textGroup, {
        class: `gl-node-label gl-text-${node.tone}`,
        x: node.labelPos.x.toFixed(1),
        y: node.labelPos.y.toFixed(1),
        'text-anchor': node.labelPos.anchor || 'middle',
        'dominant-baseline': 'central',
      });
      labelEl.textContent = node.label;

      if (node.value) {
        const valueEl = svgEl('text', textGroup, {
          class: `gl-node-value gl-value-${node.tone}`,
          x: node.valuePos.x.toFixed(1),
          y: node.valuePos.y.toFixed(1),
          'text-anchor': node.valuePos.anchor || 'middle',
          'dominant-baseline': 'central',
        });
        valueEl.textContent = node.value;
      }

      return { ...node, group, halo, fill, frame, iconPaths, textGroup };
    });

    const linkItems = plan.links.map(link => {
      const group = svgEl('g', drawing, { class: `gl-link gl-${link.tone}` });
      const shaft = svgEl('path', group, {
        class: `gl-arrow-shaft${link.dashed ? ' is-dashed' : ''}`,
        d: link.shaftPath,
      });
      const shaftStroke = link.dashed ? { path: shaft, length: 0 } : measureStrokePath(shaft);
      const head = measureStrokePath(svgEl('path', group, {
        class: 'gl-arrow-head',
        d: link.headPath,
      }));

      let badge = null;
      if (link.label) {
        const bgGroup = svgEl('g', group, { class: `gl-link-badge gl-badge-${link.tone}` });
        const pill = svgEl('rect', bgGroup, { class: 'gl-badge-bg', rx: 14, ry: 14 });
        const text = svgEl('text', bgGroup, {
          class: 'gl-badge-text',
          x: link.labelX.toFixed(1),
          y: link.labelY.toFixed(1),
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
        });
        text.textContent = link.label;
        try {
          const box = text.getBBox();
          pill.setAttribute('x', (box.x - 16).toFixed(1));
          pill.setAttribute('y', (box.y - 8).toFixed(1));
          pill.setAttribute('width', (box.width + 32).toFixed(1));
          pill.setAttribute('height', (box.height + 16).toFixed(1));
        } catch { /* Ignore detached bbox */ }
        badge = bgGroup;
      }

      return { ...link, group, shaftStroke, head, badge };
    });

    const note = element('p', 'gl-note', panel, scene.note);
    if (scene.note) fitText(note, landscape ? 1180 : 880, landscape ? 34 : 38, 26);
    return { ...scene, panel, backdropItems, nodeItems, linkItems };
  });

  const speaker = element('div', 'gl-speaker', paper);
  if (slots.main) {
    speaker.appendChild(slots.main.el);
    slots.main.media.style.objectPosition = `${params.focus_x}% ${params.focus_y}%`;
  }

  const ranges = [];
  for (const scene of scenes) {
    const prior = ranges.at(-1);
    if (prior && scene.start - prior[1] < 0.04) prior[1] = scene.end;
    else ranges.push([scene.start, scene.end]);
  }

  function animateStrokeList(list, p) {
    const n = list.length;
    list.forEach(({ path, length }, idx) => {
      if (length <= 0) return;
      const frac = clamp(p * (1 + (n - 1) * 0.28) - idx * 0.28);
      path.style.strokeDashoffset = String(length * (1 - frac));
    });
  }

  const pipSize = landscape ? 408 : compactPortrait ? 300 : 388;
  const pipRight = landscape ? 72 : 66;
  const pipBottom = landscape ? 256 : compactPortrait ? 64 : 196;

  function renderFrame(t) {
    const amount = rangesAmount(t, ranges, 0.46);
    speaker.style.width = `${lerp(canvasW, pipSize, amount)}px`;
    speaker.style.height = `${lerp(canvasH, pipSize, amount)}px`;
    speaker.style.right = `${lerp(0, pipRight, amount)}px`;
    speaker.style.bottom = `${lerp(0, pipBottom, amount)}px`;
    speaker.style.borderRadius = `${amount * 50}%`;
    speaker.style.boxShadow = `0 0 0 ${amount * 10}px #fbf7ee, 0 0 0 ${amount * 13}px #d67553, 0 ${amount * 18}px ${amount * 36}px rgba(42, 30, 20, ${amount * 0.16})`;

    for (const scene of scenes) {
      const active = t >= scene.start && t < scene.end;
      scene.panel.hidden = !active;
      if (!active) continue;
      const offset = t - scene.start;

      const bp = progress(offset, 0.02, 0.36, ease.inOutCubic);
      animateStrokeList(scene.backdropItems, bp);

      for (const node of scene.nodeItems) {
        const p = progress(offset, node.at, node.duration, ease.inOutCubic);
        node.group.style.opacity = offset < node.at ? '0' : '1';
        if (node.frame.length > 0) {
          node.frame.path.style.strokeDashoffset = String(node.frame.length * (1 - clamp(p * 1.35)));
        }
        node.fill.style.opacity = String(clamp((p - 0.15) * 1.4));
        animateStrokeList(node.iconPaths, clamp((p - 0.18) * 1.3));
        node.textGroup.style.opacity = String(clamp((p - 0.35) * 1.65));
        if (node.emphasis) {
          const boost = progress(offset, node.at + node.duration * 0.4, 0.35, ease.inOutCubic);
          const settle = Math.max(0, offset - (node.at + node.duration));
          // 描线完成后保持克制的柔和呼吸与虚线聚焦外环微动态，避免长镜头静止死板
          const idleBreath = settle > 0 ? 0.014 * Math.sin(settle * 2.4) : 0;
          const scale = 1 + 0.028 * Math.sin(boost * Math.PI) + idleBreath;
          node.group.setAttribute('transform', `translate(${node.cx.toFixed(1)} ${node.cy.toFixed(1)}) scale(${scale.toFixed(4)}) translate(${(-node.cx).toFixed(1)} ${(-node.cy).toFixed(1)})`);
          if (node.halo) {
            const haloOpacity = clamp((offset - (node.at + node.duration * 0.6)) * 1.8) * (0.48 + 0.18 * Math.sin(settle * 2.4));
            node.halo.style.opacity = String(haloOpacity);
            node.halo.style.strokeDashoffset = String((-settle * 22).toFixed(1));
          }
        }
      }

      for (const link of scene.linkItems) {
        const p = progress(offset, link.at, link.duration, ease.inOutCubic);
        const settle = Math.max(0, offset - (link.at + link.duration));
        link.group.style.opacity = offset < link.at ? '0' : (link.dashed ? String(p) : '1');
        if (!link.dashed && link.shaftStroke.length > 0) {
          link.shaftStroke.path.style.strokeDashoffset = String(link.shaftStroke.length * (1 - clamp(p * 1.15)));
        }
        if (link.head.length > 0) {
          link.head.path.style.strokeDashoffset = String(link.head.length * (1 - clamp((p - 0.68) * 3.2)));
        }
        if (link.badge) {
          link.badge.style.opacity = String(clamp((p - 0.45) * 2));
          const floatY = settle > 0 ? (Math.sin(settle * 2.2) * 2.5).toFixed(2) : '0';
          link.badge.setAttribute('transform', `translate(0 ${floatY})`);
        }
      }
    }
  }

  return { renderFrame };
}
