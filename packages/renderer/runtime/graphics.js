// 校验图文轨的持久化数据。图片只接受工程槽位，具体素材由工程边界核对。
const commonFields = [
  'id',
  'kind',
  'start',
  'duration',
  'x',
  'y',
  'width',
  'height',
  'opacity',
  'disabled',
  'entrance',
  'exit',
  'motionFrames',
  'motionPath',
  'parentId',
  'parentAnchor',
];
const fields = {
  text: new Set([...commonFields, 'text', 'color', 'fontSize', 'align', 'background']),
  shape: new Set([...commonFields, 'shape', 'color']),
  image: new Set([...commonFields, 'asset']),
};
const color = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const within = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

export function graphicMotionFrames(graphic) {
  const count = Number(!!graphic.entrance) + Number(!!graphic.exit);
  return count ? (graphic.motionFrames ?? Math.min(12, Math.floor(graphic.duration / count))) : 0;
}

export function validateGraphics(value, fps) {
  if (value === undefined) return [];
  if (![24, 25, 30, 50, 60].includes(fps) || !Array.isArray(value) || value.length > 64)
    throw Error('图文轨帧率或列表无效，最多支持 64 个元素。');
  const ids = new Set();
  const result = [];
  for (const graphic of value) {
    if (
      !graphic ||
      typeof graphic !== 'object' ||
      Array.isArray(graphic) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(graphic)) ||
      typeof graphic.kind !== 'string' ||
      !Object.hasOwn(fields, graphic.kind) ||
      Object.keys(graphic).some((key) => !fields[graphic.kind].has(key)) ||
      typeof graphic.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(graphic.id) ||
      ids.has(graphic.id)
    )
      throw Error('图文类型、标识或字段无效，请检查是否有重复的图文。');
    ids.add(graphic.id);
    if (
      !Number.isSafeInteger(graphic.start) ||
      graphic.start < 0 ||
      !Number.isSafeInteger(graphic.duration) ||
      graphic.duration < 1 ||
      graphic.start + graphic.duration > fps * 7200 ||
      !within(graphic.x, 0, 100) ||
      !within(graphic.y, 0, 100) ||
      !within(graphic.width, 1, 100) ||
      !within(graphic.height, 1, 100) ||
      !within(graphic.opacity, 0, 100) ||
      (graphic.disabled !== undefined && typeof graphic.disabled !== 'boolean')
    )
      throw Error('图文时间、位置、大小、透明度或显示状态无效。');
    if (graphic.motionPath !== undefined) {
      if (!Array.isArray(graphic.motionPath) || !graphic.motionPath.length || graphic.motionPath.length > 32)
        throw Error('跟踪路径须有 1 至 32 个位置。');
      let previous = -1;
      for (const sample of graphic.motionPath) {
        if (
          !sample ||
          typeof sample !== 'object' ||
          Array.isArray(sample) ||
          ![Object.prototype, null].includes(Object.getPrototypeOf(sample)) ||
          Object.keys(sample).length !== 3 ||
          !Number.isSafeInteger(sample.frame) ||
          sample.frame <= previous ||
          sample.frame >= fps * 7200 ||
          !within(sample.x, -100, 100) ||
          !within(sample.y, -100, 100)
        )
          throw Error('跟踪坐标或图文帧号无效。');
        previous = sample.frame;
      }
    }
    const motions = [graphic.entrance, graphic.exit].filter((motion) => motion !== undefined);
    if (
      motions.some((motion) => !['fade', 'rise'].includes(motion)) ||
      (graphic.motionFrames !== undefined &&
        (!Number.isSafeInteger(graphic.motionFrames) || !within(graphic.motionFrames, 1, 120))) ||
      (graphic.motionFrames ?? 1) * motions.length > graphic.duration
    )
      throw Error('图文动效须为 1 至 120 帧，且入场与退场不能重叠。');
    if (graphic.kind === 'text') {
      const { text, background } = graphic;
      if (
        typeof text !== 'string' ||
        !text.trim() ||
        Array.from(text).length > 200 ||
        text.split('\n').length > 4 ||
        /[\p{Cc}\p{Cs}]/u.test(text.replaceAll('\n', '')) ||
        !color(graphic.color) ||
        (background !== undefined && !color(background)) ||
        !within(graphic.fontSize, 1, 25) ||
        !['left', 'center', 'right'].includes(graphic.align)
      )
        throw Error('图文文字或样式无效，文字须非空且不超过 200 个字符、4 行。');
    } else if (graphic.kind === 'shape') {
      if (!['rectangle', 'ellipse'].includes(graphic.shape) || !color(graphic.color))
        throw Error('图文形状或填充颜色无效。');
    } else if (typeof graphic.asset !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(graphic.asset)) {
      throw Error('图文图片素材槽位无效。');
    }
    result.push({ ...graphic });
  }
  const lookup = new Map(result.map((item) => [item.id, item]));
  for (const graphic of result) {
    const anchor = graphic.parentAnchor;
    if (graphic.parentId === undefined) {
      if (anchor !== undefined) throw Error('图文参照位置缺少父级。');
      continue;
    }
    if (
      !anchor ||
      typeof anchor !== 'object' ||
      Array.isArray(anchor) ||
      Object.keys(anchor).length !== 2 ||
      !within(anchor.x, -1800, 1800) ||
      !within(anchor.y, -1800, 1800)
    )
      throw Error('图文父级参照位置无效。');
    ancestors(lookup, graphic);
  }
  return result;
}

function ancestors(lookup, layer) {
  const parents = [];
  const used = new Set([layer.id]);
  while (layer.parentId !== undefined) {
    if (used.has(layer.parentId)) throw Error('图文不能循环引用。');
    const parent = lookup.get(layer.parentId);
    if (!parent) throw Error('图文父级已丢失，请重新选择。');
    if (parents.length >= 8) throw Error('图文父级最多关联 8 层。');
    used.add(parent.id);
    parents.push(parent);
    layer = parent;
  }
  return parents;
}

// 父层只提供位置、可见性和基础不透明度。子层仍按自己的起止帧、入场与退场渲染。
function pose(layer, parents, frame) {
  const local = motionAt(layer.motionPath, frame - layer.start);
  let x = layer.x + local.x,
    y = layer.y + local.y,
    opacity = layer.opacity,
    disabled = !!layer.disabled;
  for (const parent of parents) {
    const delta = motionAt(
      parent.motionPath,
      Math.min(parent.duration - 1, Math.max(0, frame - parent.start))
    );
    x += parent.x + delta.x - layer.parentAnchor.x;
    y += parent.y + delta.y - layer.parentAnchor.y;
    opacity *= parent.opacity / 100;
    disabled ||= !!parent.disabled;
    layer = parent;
  }
  return { x, y, opacity, disabled };
}
export function graphicPose(graphics, layer, frame) {
  return pose(
    layer,
    layer.parentId ? ancestors(new Map(graphics.map((item) => [item.id, item])), layer) : [],
    frame
  );
}

// 各路径为分段线性，合成只需合并转折点，无需对长工程逐帧展开。
export function resolveGraphic(graphics, layer) {
  if (!layer.parentId) return layer;
  const parents = ancestors(new Map(graphics.map((item) => [item.id, item])), layer);
  const last = layer.duration - 1;
  const times = new Set([0, last]);
  for (const source of [layer, ...parents]) {
    if (!source.motionPath?.length) continue;
    const offset = source.start - layer.start;
    times.add(offset);
    times.add(offset + source.duration - 1);
    for (const point of source.motionPath) times.add(offset + point.frame);
  }
  const positions = [];
  for (const frame of [...times].filter((time) => time >= 0 && time <= last).sort((a, b) => a - b)) {
    const { x, y } = pose(layer, parents, frame + layer.start);
    positions.push({ x, y, frame });
    while (positions.length >= 3) {
      const [a, b, c] = positions.slice(-3);
      const part = (b.frame - a.frame) / (c.frame - a.frame);
      if (Math.abs(b.x - a.x - (c.x - a.x) * part) > 1e-7 || Math.abs(b.y - a.y - (c.y - a.y) * part) > 1e-7)
        break;
      positions.splice(-2, 1);
    }
  }
  const snapshot = { ...layer, ...pose(layer, parents, layer.start) };
  delete snapshot.parentId;
  delete snapshot.parentAnchor;
  if (!snapshot.disabled) delete snapshot.disabled;
  if (positions.every((point) => point.x === snapshot.x && point.y === snapshot.y))
    delete snapshot.motionPath;
  else
    snapshot.motionPath = positions.map((point) => ({
      frame: point.frame,
      x: point.x - snapshot.x,
      y: point.y - snapshot.y,
    }));
  return snapshot;
}

export function bindGraphic(graphics, layer, parentId, frame) {
  if (layer.parentId === parentId) return layer;
  if (parentId === undefined) {
    const result = resolveGraphic(graphics, layer);
    if ((result.motionPath?.length ?? 0) > 32) throw Error('解除关联后路径超过 32 点，请先精简轨迹。');
    for (const axis of ['x', 'y']) {
      const values = result.motionPath?.map((point) => result[axis] + point[axis]) ?? [result[axis]];
      const low = Math.max(0, Math.max(...values) - 100),
        high = Math.min(100, Math.min(...values) + 100);
      if (low > high) throw Error('组合路径超出可保存范围，请先移回画布。');
      const origin = Math.max(low, Math.min(high, result[axis]));
      const delta = result[axis] - origin;
      if (delta) {
        result.motionPath ??= [{ frame: 0, x: 0, y: 0 }];
        for (const point of result.motionPath) point[axis] += delta;
        result[axis] = origin;
      }
    }
    return result;
  }
  const parent = graphics.find((item) => item.id === parentId);
  if (!parent) throw Error('图文父级已丢失，请重新选择。');
  const current = graphicPose(graphics, layer, frame);
  const target = graphicPose(graphics, parent, frame);
  const offset = motionAt(layer.motionPath, frame - layer.start);
  const parentAnchor = {
    x: target.x - current.x + layer.x + offset.x,
    y: target.y - current.y + layer.y + offset.y,
  };
  const next = { ...layer, parentId, parentAnchor };
  const lookup = new Map(graphics.map((item) => [item.id, item.id === layer.id ? next : item]));
  for (const item of lookup.values()) ancestors(lookup, item);
  if (!within(parentAnchor.x, -1800, 1800) || !within(parentAnchor.y, -1800, 1800))
    throw Error('图文参照超出范围，请先调整位置。');
  return next;
}

// 和禁用片段一样，隐藏图文保留工程长度，避免切换可见性时改变选区及字幕时钟。
export function graphicEnd(graphics = []) {
  return graphics.reduce((end, graphic) => Math.max(end, graphic.start + graphic.duration), 0);
}

// 跟踪位移相对于图层基础位置，移动标题仍能沿着同一条轨迹播放。
export function motionAt(path, frame) {
  if (!path?.length) return { x: 0, y: 0 };
  const right = path.findIndex((point) => point.frame >= frame);
  if (right <= 0) {
    const point = right === 0 ? path[0] : path.at(-1);
    return { x: point.x, y: point.y };
  }
  const a = path[right - 1],
    b = path[right];
  const t = (frame - a.frame) / (b.frame - a.frame);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function sliceMotion(path, from, length) {
  if (length < 1) return [];
  const last = from + length - 1;
  const result = path
    .filter((point) => point.frame > from && point.frame < last)
    .map((point) => ({ ...point, frame: point.frame - from }));
  result.unshift({ frame: 0, ...motionAt(path, from) });
  if (length > 1) result.push({ frame: length - 1, ...motionAt(path, last) });
  return result;
}
