export const LAYOUTS = ['compare', 'flow', 'bars', 'stack', 'balance', 'hub'];

// 统一 100x100 纸笔手绘符号库（含明确区分的 trend_up / trend_down）
export const HAND_DRAWN_ICONS = {
  document: [
    'M 22 14 H 62 L 78 30 V 86 H 22 Z',
    'M 62 14 V 30 H 78',
    'M 34 44 H 66 M 34 58 H 66 M 34 72 H 54',
  ],
  money: [
    'M 18 66 C 18 58 82 58 82 66 V 78 C 82 86 18 86 18 78 Z',
    'M 18 50 C 18 42 82 42 82 50 C 82 58 18 58 18 50 Z',
    'M 18 34 C 18 26 82 26 82 34 C 82 42 18 42 18 34 Z',
    'M 50 18 V 24 M 44 34 H 56',
  ],
  building: [
    'M 20 86 V 24 L 50 14 L 80 24 V 86 Z',
    'M 12 86 H 88',
    'M 34 36 H 44 M 56 36 H 66 M 34 52 H 44 M 56 52 H 66 M 44 86 V 68 H 56 V 86',
  ],
  trend: [
    'M 14 82 H 86 M 14 82 V 18',
    'M 24 68 L 44 50 L 58 58 L 80 26',
    'M 68 26 H 80 V 38',
  ],
  trend_up: [
    'M 14 82 H 86 M 14 82 V 18',
    'M 24 68 L 44 50 L 58 58 L 80 26',
    'M 68 26 H 80 V 38',
  ],
  trend_down: [
    'M 14 18 V 82 H 86',
    'M 24 28 L 46 50 L 60 40 L 80 72',
    'M 68 72 H 80 V 60',
  ],
  chip: [
    'M 28 28 H 72 V 72 H 28 Z',
    'M 40 40 H 60 V 60 H 40 Z',
    'M 38 14 V 28 M 62 14 V 28 M 38 72 V 86 M 62 72 V 86',
    'M 14 38 H 28 M 14 62 H 28 M 72 38 H 86 M 72 62 H 86',
  ],
  users: [
    'M 38 42 A 12 12 0 1 0 38 18 A 12 12 0 1 0 38 42',
    'M 16 78 C 16 60 60 60 60 78',
    'M 66 46 A 10 10 0 1 0 66 26 A 10 10 0 1 0 66 46',
    'M 58 76 C 60 62 84 62 84 76',
  ],
  globe: [
    'M 50 14 A 36 36 0 1 0 50 86 A 36 36 0 1 0 50 14',
    'M 16 50 H 84 M 22 32 H 78 M 22 68 H 78',
    'M 50 14 C 34 28 34 72 50 86 C 66 72 66 28 50 14',
  ],
  rocket: [
    'M 50 14 C 66 26 70 48 64 68 H 36 C 30 48 34 26 50 14 Z',
    'M 36 56 L 20 72 H 36 M 64 56 L 80 72 H 64',
    'M 50 42 A 6 6 0 1 0 50 30 A 6 6 0 1 0 50 42',
    'M 42 74 L 50 88 L 58 74',
  ],
  shield: [
    'M 50 14 L 80 26 V 50 C 80 68 66 80 50 88 C 34 80 20 68 20 50 V 26 Z',
    'M 36 52 L 46 62 L 66 40',
  ],
  clock: [
    'M 50 14 A 36 36 0 1 0 50 86 A 36 36 0 1 0 50 14',
    'M 50 30 V 52 L 66 62',
  ],
  scale: [
    'M 50 18 V 82 M 30 82 H 70',
    'M 20 34 H 80',
    'M 20 34 L 12 56 H 28 Z M 80 34 L 72 56 H 88 Z',
  ],
  gear: [
    'M 50 32 A 18 18 0 1 0 50 68 A 18 18 0 1 0 50 32',
    'M 50 14 V 24 M 50 76 V 86 M 14 50 H 24 M 76 50 H 86',
    'M 24 24 L 32 32 M 68 68 L 76 76 M 76 24 L 68 32 M 32 68 L 24 76',
  ],
  trophy: [
    'M 28 18 H 72 V 42 C 72 56 62 64 50 64 C 38 64 28 56 28 42 Z',
    'M 28 26 H 16 C 16 40 22 48 28 48 M 72 26 H 84 C 84 40 78 48 72 48',
    'M 50 64 V 80 M 34 82 H 66',
  ],
  alert: [
    'M 50 16 L 86 82 H 14 Z',
    'M 50 40 V 60 M 50 70 V 73',
  ],
  search: [
    'M 44 18 A 26 26 0 1 0 44 70 A 26 26 0 1 0 44 18',
    'M 64 64 L 84 84',
  ],
  spark: [
    'M 50 14 L 58 42 L 86 50 L 58 58 L 50 86 L 42 58 L 14 50 L 42 42 Z',
  ],
  layers: [
    'M 50 18 L 84 36 L 50 54 L 16 36 Z',
    'M 16 52 L 50 70 L 84 52',
    'M 16 68 L 50 86 L 84 68',
  ],
  check: [
    'M 50 14 A 36 36 0 1 0 50 86 A 36 36 0 1 0 50 14',
    'M 32 52 L 45 64 L 70 36',
  ],
};

export const ICON_NAMES = Object.keys(HAND_DRAWN_ICONS);

export const PORTRAIT_STAGE = { width: 944, height: 796 };
export const LANDSCAPE_STAGE = { width: 1236, height: 644 };
export const STAGE_W = PORTRAIT_STAGE.width;
export const STAGE_H = PORTRAIT_STAGE.height;

export function getStageDimensions(landscape = false) {
  return landscape ? { ...LANDSCAPE_STAGE } : { ...PORTRAIT_STAGE };
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function roundedRectPath(x, y, w, h, r = 22) {
  const rr = Math.min(r, w / 2, h / 2);
  return `M ${(x + rr).toFixed(1)} ${y.toFixed(1)} H ${(x + w - rr).toFixed(1)} Q ${(x + w).toFixed(1)} ${y.toFixed(1)} ${(x + w).toFixed(1)} ${(y + rr).toFixed(1)} V ${(y + h - rr).toFixed(1)} Q ${(x + w).toFixed(1)} ${(y + h).toFixed(1)} ${(x + w - rr).toFixed(1)} ${(y + h).toFixed(1)} H ${(x + rr).toFixed(1)} Q ${x.toFixed(1)} ${(y + h).toFixed(1)} ${x.toFixed(1)} ${(y + h - rr).toFixed(1)} V ${(y + rr).toFixed(1)} Q ${x.toFixed(1)} ${y.toFixed(1)} ${(x + rr).toFixed(1)} ${y.toFixed(1)} Z`;
}

// 卡片内部把「图标 + 标题 + 副标」作为垂直居中整体排布，消除大卡片中部空洞留白
function cardInnerBox(x, y, w, h, hasValue) {
  const cx = x + w / 2;
  const compact = h < 176 && hasValue;
  const iconSize = compact
    ? clamp(Math.round(h * 0.31), 42, 52)
    : clamp(Math.round(Math.min(w, h) * 0.38), 54, 132);
  const lineGap = compact ? 32 : 38;
  const textBlockH = hasValue ? (compact ? 62 : 72) : 36;
  const gap = compact ? 10 : clamp(Math.round(h * 0.07), 12, 26);
  const groupH = iconSize + gap + textBlockH;
  const startY = y + Math.max(12, (h - groupH) / 2);
  const labelY = startY + iconSize + gap + 15;
  const valueY = labelY + lineGap;
  return {
    iconBox: { x: cx - iconSize / 2, y: startY, size: iconSize },
    labelPos: { x: cx, y: labelY, anchor: 'middle' },
    valuePos: { x: cx, y: valueY, anchor: 'middle' },
  };
}

// 横向条形卡内部左图标、右文字垂直居中（适合纵向流与层级拆解）
function rowInnerBox(x, y, w, h, hasValue) {
  const iconSize = clamp(Math.round(h * 0.54), 56, 86);
  const iconX = x + 32;
  const iconY = y + (h - iconSize) / 2;
  const textX = iconX + iconSize + 28;
  const cy = y + h / 2;
  return {
    iconBox: { x: iconX, y: iconY, size: iconSize },
    labelPos: { x: textX, y: hasValue ? cy - 17 : cy, anchor: 'start' },
    valuePos: { x: textX, y: cy + 21, anchor: 'start' },
  };
}

function edgePoint(rect, targetX, targetY, gap = 14) {
  const dx = targetX - rect.cx;
  const dy = targetY - rect.cy;
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
    return { x: rect.cx, y: rect.y - gap };
  }
  const halfW = rect.w / 2 + gap;
  const halfH = rect.h / 2 + gap;
  const tx = Math.abs(dx) > 0.001 ? halfW / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 0.001 ? halfH / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  return { x: rect.cx + dx * t, y: rect.cy + dy * t };
}

// 精准计算边缘箭头与外拱侧胶囊避让位置，确保绝不压住箭头主干、箭头翼和卡片框
export function buildArrowGeometry(fromRect, toRect, style = 'curve', curveBias = 0, stage = PORTRAIT_STAGE) {
  const start = edgePoint(fromRect, toRect.cx, toRect.cy, 15);
  const end = edgePoint(toRect, fromRect.cx, fromRect.cy, 17);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy) || 1;
  const isMostlyVertical = Math.abs(dy) > Math.abs(dx) * 1.15;
  const nx = -dy / dist;
  const ny = dx / dist;

  let shaftPath;
  let tipAngle;
  let labelX;
  let labelY;

  if (style === 'straight') {
    shaftPath = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
    tipAngle = Math.atan2(dy, dx);
    if (isMostlyVertical) {
      // 纵向直连箭头：把关系胶囊放到箭头右侧 88px 空白处，完全露出整根箭头！
      labelX = (start.x + end.x) / 2 + 92;
      labelY = (start.y + end.y) / 2;
    } else {
      // 横向直连箭头：把关系胶囊放到箭头上方 38px 空白处
      labelX = (start.x + end.x) / 2;
      labelY = Math.min(start.y, end.y) - 38;
    }
  } else {
    // 曲线箭头：确保向空白侧拱起，胶囊放在拱顶外侧 36~44px，绝不盖住曲线和箭头尖
    let sign = curveBias;
    if (!sign) {
      // 默认让横向连线向上拱（ny > 0 时选负号使 ctrlY 变小即向上）
      sign = ny >= 0 ? -1 : 1;
    }
    const bend = sign * clamp(dist * 0.26, 32, 76);
    const ctrlX = (start.x + end.x) / 2 + nx * bend;
    const ctrlY = (start.y + end.y) / 2 + ny * bend;
    shaftPath = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
    tipAngle = Math.atan2(end.y - ctrlY, end.x - ctrlX);
    const midX = 0.25 * start.x + 0.5 * ctrlX + 0.25 * end.x;
    const midY = 0.25 * start.y + 0.5 * ctrlY + 0.25 * end.y;
    const outPush = dist < 130 ? 44 : 36;
    labelX = midX + nx * sign * outPush;
    labelY = midY + ny * sign * outPush;
  }

  const wingLen = 18;
  const wingSpread = 0.5;
  const wx1 = end.x - wingLen * Math.cos(tipAngle - wingSpread);
  const wy1 = end.y - wingLen * Math.sin(tipAngle - wingSpread);
  const wx2 = end.x - wingLen * Math.cos(tipAngle + wingSpread);
  const wy2 = end.y - wingLen * Math.sin(tipAngle + wingSpread);
  const headPath = `M ${wx1.toFixed(1)} ${wy1.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)} L ${wx2.toFixed(1)} ${wy2.toFixed(1)}`;

  return {
    shaftPath,
    headPath,
    labelX: clamp(labelX, 88, stage.width - 88),
    labelY: clamp(labelY, 44, stage.height - 44),
    dashed: style === 'dashed',
  };
}

// 为横竖双版（9:16 / 16:9）与 6 种布局计算居中饱满且箭头舒展的几何结构
export function computeSceneLayout(scene, options = {}) {
  const landscape = options.landscape === true;
  const stage = getStageDimensions(landscape);
  const W = stage.width;
  const H = stage.height;
  const layout = LAYOUTS.includes(scene.layout) ? scene.layout : 'compare';
  const rawNodes = scene.nodes || [];
  const count = rawNodes.length;
  const placedNodes = [];
  const backdropPaths = [];
  const duration = Math.max(0.4, scene.end - scene.start);

  if (layout === 'bars') {
    const baselineY = Math.round(H * 0.8);
    const topY = Math.round(H * 0.16);
    const maxBarH = baselineY - topY;
    const leftPad = Math.round(W * 0.09);
    const usableW = W - leftPad * 2;
    backdropPaths.push({ d: `M 52 ${baselineY} H ${W - 52}`, tone: 'ink' });
    const barW = clamp(usableW / Math.max(count, 2) * 0.5, 112, landscape ? 210 : 186);
    const step = usableW / Math.max(count, 1);

    rawNodes.forEach((node, idx) => {
      const score = Number.isFinite(node.score)
        ? clamp(node.score, 16, 100)
        : clamp(Math.round((node.size ?? 1) * 58), 20, 100);
      const h = Math.max(96, (score / 100) * maxBarH);
      const cx = leftPad + step * (idx + 0.5);
      const x = cx - barW / 2;
      const y = baselineY - h;
      const iconSize = clamp(Math.round(Math.min(barW * 0.44, h * 0.45)), 48, 76);
      placedNodes.push({
        ...node,
        kind: 'bar',
        x, y, w: barW, h, cx, cy: y + h / 2,
        framePath: `M ${x.toFixed(1)} ${baselineY} V ${(y + 14).toFixed(1)} Q ${x.toFixed(1)} ${y.toFixed(1)} ${(x + 14).toFixed(1)} ${y.toFixed(1)} H ${(x + barW - 14).toFixed(1)} Q ${(x + barW).toFixed(1)} ${y.toFixed(1)} ${(x + barW).toFixed(1)} ${(y + 14).toFixed(1)} V ${baselineY}`,
        haloPath: roundedRectPath(x - 10, y - 10, barW + 20, h + 10, 20),
        iconBox: { x: cx - iconSize / 2, y: y + (h - iconSize) / 2, size: iconSize },
        labelPos: { x: cx, y: baselineY + 46, anchor: 'middle' },
        valuePos: { x: cx, y: y - 30, anchor: 'middle' },
      });
    });
  } else if (layout === 'balance') {
    const pivotX = W / 2;
    const baseBottom = Math.round(H * 0.88);
    const beamY = Math.round(H * 0.61);
    const pivotY = Math.round(H * 0.74);
    const leftSize = rawNodes[0]?.size ?? 1;
    const rightSize = rawNodes[1]?.size ?? 1;
    const tilt = clamp((rightSize - leftSize) * 38, -36, 36);
    const spread = landscape ? 340 : 254;
    const leftX = pivotX - spread;
    const rightX = pivotX + spread;
    const leftY = beamY - tilt;
    const rightY = beamY + tilt;
    backdropPaths.push(
      { d: `M ${pivotX - 110} ${baseBottom} H ${pivotX + 110}`, tone: 'ink' },
      { d: `M ${pivotX} ${baseBottom} V ${beamY}`, tone: 'ink' },
      { d: `M ${pivotX - 30} ${baseBottom} L ${pivotX} ${pivotY} L ${pivotX + 30} ${baseBottom} Z`, tone: 'ink' },
      { d: `M ${leftX - 36} ${leftY.toFixed(1)} L ${rightX + 36} ${rightY.toFixed(1)}`, tone: 'accent' },
    );
    rawNodes.slice(0, 2).forEach((node, idx) => {
      const anchorX = idx === 0 ? leftX : rightX;
      const anchorY = idx === 0 ? leftY : rightY;
      const scale = clamp(node.size ?? 1, 0.8, 1.22);
      const baseCardW = landscape ? 304 : 268;
      const baseCardH = landscape ? 222 : 232;
      const w = Math.round(baseCardW * scale);
      const h = Math.round(baseCardH * scale);
      const cx = anchorX;
      const y = Math.max(28, anchorY - h - 34);
      const x = cx - w / 2;
      backdropPaths.push({ d: `M ${cx} ${anchorY.toFixed(1)} V ${(y + h + 6).toFixed(1)}`, tone: 'ink' });
      placedNodes.push({
        ...node,
        kind: 'card',
        x, y, w, h, cx, cy: y + h / 2,
        framePath: roundedRectPath(x, y, w, h, 24),
        haloPath: roundedRectPath(x - 10, y - 10, w + 20, h + 20, 30),
        ...cardInnerBox(x, y, w, h, Boolean(node.value)),
      });
    });
  } else if (layout === 'stack' || (!landscape && layout === 'flow' && count === 3)) {
    // 纵向层级拆解，以及竖屏 9:16 下的 3 步流程：采用纵向宽条卡 + 充足层间距（≥ 96px），长箭头与侧边胶囊清晰舒展！
    const rows = clamp(count, 1, 4);
    const gap = rows <= 3 ? (landscape ? 68 : 96) : 42;
    const maxRowH = landscape ? 124 : 154;
    const topPad = landscape ? 44 : 62;
    const h = Math.min(maxRowH, Math.floor((H - topPad * 2 - gap * (rows - 1)) / rows));
    const totalH = rows * h + (rows - 1) * gap;
    const startY = (H - totalH) / 2;
    rawNodes.slice(0, 4).forEach((node, idx) => {
      let w;
      if (layout === 'flow') {
        const s = clamp(node.size ?? 1, 0.9, 1.1);
        w = Math.round(560 * s);
      } else {
        const defaultScale = 0.74 + (idx / Math.max(1, rows - 1)) * 0.26;
        const scale = node.size !== undefined && node.size !== 1 ? clamp(node.size, 0.68, 1.12) : defaultScale;
        w = clamp(Math.round((landscape ? 840 : 720) * scale), 420, W - 120);
      }
      // 竖屏 3 步 flow 微偏左 36px，给右侧箭头关系胶囊留出更宽裕空间
      const cx = (!landscape && layout === 'flow') ? W / 2 - 36 : W / 2;
      const x = cx - w / 2;
      const y = startY + idx * (h + gap);
      placedNodes.push({
        ...node,
        kind: 'row',
        x, y, w, h, cx, cy: y + h / 2,
        framePath: roundedRectPath(x, y, w, h, 22),
        haloPath: roundedRectPath(x - 10, y - 10, w + 20, h + 20, 28),
        ...rowInnerBox(x, y, w, h, Boolean(node.value)),
      });
    });
  } else if (layout === 'hub') {
    const centerNode = rawNodes[0];
    const spokes = rawNodes.slice(1, 5);
    const cw = landscape ? 276 : 244;
    const ch = landscape ? 184 : 182;
    const ccx = W / 2;
    const ccy = H / 2 + (spokes.length === 3 && !landscape ? 32 : 0);
    if (centerNode) {
      placedNodes.push({
        ...centerNode,
        kind: 'card',
        x: ccx - cw / 2, y: ccy - ch / 2, w: cw, h: ch, cx: ccx, cy: ccy,
        framePath: roundedRectPath(ccx - cw / 2, ccy - ch / 2, cw, ch, 28),
        haloPath: roundedRectPath(ccx - cw / 2 - 10, ccy - ch / 2 - 10, cw + 20, ch + 20, 34),
        ...cardInnerBox(ccx - cw / 2, ccy - ch / 2, cw, ch, Boolean(centerNode.value)),
      });
    }
    const spokeW = landscape ? 252 : 232;
    const spokeH = landscape ? 158 : 158;
    const topCy = 96;
    const bottomCy = H - 98;
    const sidePadX = landscape ? 178 : 148;
    const spokePositions = landscape
      ? ({
          1: [[sidePadX, H / 2]],
          2: [[sidePadX, H / 2], [W - sidePadX, H / 2]],
          3: [[sidePadX, H / 2], [W - sidePadX, 154], [W - sidePadX, H - 154]],
          4: [[sidePadX, 154], [W - sidePadX, 154], [sidePadX, H - 154], [W - sidePadX, H - 154]],
        }[spokes.length] || [])
      : ({
          1: [[W / 2, topCy]],
          2: [[sidePadX, H / 2], [W - sidePadX, H / 2]],
          3: [[W / 2, topCy], [sidePadX + 18, bottomCy], [W - sidePadX - 18, bottomCy]],
          4: [[sidePadX + 20, topCy + 14], [W - sidePadX - 20, topCy + 14], [sidePadX + 20, bottomCy - 14], [W - sidePadX - 20, bottomCy - 14]],
        }[spokes.length] || []);
    spokes.forEach((node, idx) => {
      const [cx, cy] = spokePositions[idx] || [W / 2, topCy];
      const x = cx - spokeW / 2;
      const y = cy - spokeH / 2;
      placedNodes.push({
        ...node,
        kind: 'card',
        x, y, w: spokeW, h: spokeH, cx, cy,
        framePath: roundedRectPath(x, y, spokeW, spokeH, 20),
        haloPath: roundedRectPath(x - 8, y - 8, spokeW + 16, spokeH + 16, 26),
        ...cardInnerBox(x, y, spokeW, spokeH, Boolean(node.value)),
      });
    });
  } else if (layout === 'flow' && count === 4) {
    // 4 步 2x2 蛇形流向，拉大水平与垂直间距
    const w = landscape ? 340 : 296;
    const h = landscape ? 204 : 224;
    const leftCx = landscape ? 286 : 208;
    const rightCx = W - leftCx;
    const topCy = landscape ? 166 : 196;
    const bottomCy = H - topCy;
    const coords = [
      [leftCx, topCy],
      [rightCx, topCy],
      [rightCx, bottomCy],
      [leftCx, bottomCy],
    ];
    rawNodes.forEach((node, idx) => {
      const [cx, cy] = coords[idx];
      const x = cx - w / 2;
      const y = cy - h / 2;
      placedNodes.push({
        ...node,
        kind: 'card',
        x, y, w, h, cx, cy,
        framePath: roundedRectPath(x, y, w, h, 24),
        haloPath: roundedRectPath(x - 10, y - 10, w + 20, h + 20, 30),
        ...cardInnerBox(x, y, w, h, Boolean(node.value)),
      });
    });
  } else {
    // compare（2~3 项）或横屏 2~3 步 flow / 竖屏 2 步 flow：拉大卡片间距保证箭头舒展
    const n = clamp(count, 1, 3);
    const gap = n === 2 ? (landscape ? 210 : 156) : (landscape ? 156 : 108);
    const baseW = n === 1 ? 460 : n === 2 ? (landscape ? 360 : 304) : (landscape ? 276 : 232);
    const baseH = n === 1 ? 370 : n === 2 ? (landscape ? 310 : 316) : (landscape ? 256 : 260);
    const sizes = rawNodes.slice(0, n).map(node => {
      const s = layout === 'compare' ? clamp(node.size ?? 1, 0.76, 1.32) : clamp(node.size ?? 1, 0.9, 1.12);
      return { w: Math.round(baseW * s), h: Math.round(baseH * s) };
    });
    const totalW = sizes.reduce((acc, s) => acc + s.w, 0) + gap * (n - 1);
    const scaleDown = totalW > W - 76 ? (W - 76) / totalW : 1;
    let cursorX = (W - totalW * scaleDown) / 2;
    const centerY = H / 2 + 12;

    rawNodes.slice(0, n).forEach((node, idx) => {
      const w = Math.round(sizes[idx].w * scaleDown);
      const h = Math.round(sizes[idx].h * scaleDown);
      const x = cursorX;
      const cx = x + w / 2;
      const y = layout === 'compare' ? (centerY + Math.round(baseH * 0.54) - h) : (centerY - h / 2);
      placedNodes.push({
        ...node,
        kind: 'card',
        x, y, w, h, cx, cy: y + h / 2,
        framePath: roundedRectPath(x, y, w, h, 26),
        haloPath: roundedRectPath(x - 10, y - 10, w + 20, h + 20, 32),
        ...cardInnerBox(x, y, w, h, Boolean(node.value)),
      });
      cursorX += w + gap * scaleDown;
    });
  }

  const nodeMap = new Map(placedNodes.map((node, index) => [node.id, { node, index }]));

  let linksSource = Array.isArray(scene.links) ? scene.links : [];
  if (!linksSource.length && placedNodes.length >= 2) {
    if (layout === 'flow' || layout === 'stack') {
      linksSource = placedNodes.slice(0, -1).map((node, i) => ({
        from: node.id,
        to: placedNodes[i + 1].id,
        label: '',
        tone: 'accent',
        style: 'straight',
      }));
    } else if (layout === 'hub') {
      linksSource = placedNodes.slice(1).map(node => ({
        from: placedNodes[0].id,
        to: node.id,
        label: '',
        tone: 'accent',
        style: 'curve',
      }));
    }
  }

  const isVerticalStackFlow = layout === 'stack' || (!landscape && layout === 'flow' && count === 3);
  const placedLinks = [];
  linksSource.forEach((link, idx) => {
    const fromEntry = nodeMap.get(link.from);
    const toEntry = nodeMap.get(link.to);
    if (!fromEntry || !toEntry || fromEntry.node.id === toEntry.node.id) return;
    const nearlyVertical = Math.abs(fromEntry.node.cx - toEntry.node.cx) < 36;
    // 纵向连线统一用 straight，让垂直箭头笔直清晰、文字胶囊放右侧空白处
    const style = (isVerticalStackFlow || nearlyVertical)
      ? (link.style === 'dashed' ? 'dashed' : 'straight')
      : (link.style || (layout === 'bars' ? 'curve' : 'curve'));
    const curveBias = layout === 'bars' ? -1 : 0;
    const geometry = buildArrowGeometry(fromEntry.node, toEntry.node, style, curveBias, stage);
    placedLinks.push({
      ...link,
      fromIndex: fromEntry.index,
      toIndex: toEntry.index,
      ...geometry,
    });
  });

  const nodeCount = Math.max(1, placedNodes.length);
  const nodeSpan = Math.min(duration * 0.54, nodeCount * 0.62);
  const nodeDur = clamp(nodeSpan / nodeCount * 0.85, 0.25, 0.7);
  placedNodes.forEach((node, idx) => {
    node.at = Math.min(duration - 0.25, 0.08 + idx * (nodeSpan / nodeCount) * 0.78);
    node.duration = Math.min(nodeDur, Math.max(0.15, duration - node.at));
  });

  const linkDur = clamp(duration * 0.18, 0.22, 0.6);
  placedLinks.forEach((link, idx) => {
    const fromNode = placedNodes[link.fromIndex];
    const idealAt = (fromNode ? fromNode.at + fromNode.duration * 0.55 : 0.35) + idx * 0.12;
    link.at = clamp(idealAt, 0.15, Math.max(0.15, duration - 0.22));
    link.duration = Math.min(linkDur, Math.max(0.15, duration - link.at));
  });

  return { layout, landscape, stage, backdropPaths, nodes: placedNodes, links: placedLinks };
}
