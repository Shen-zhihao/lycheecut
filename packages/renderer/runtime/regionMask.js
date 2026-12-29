// 校验画布多边形与片内源帧关键点，供编辑、跟踪及渲染共用。
const fields = ['points', 'keyframes', 'mode', 'feather', 'inverted', 'blur', 'exposure', 'saturation'];

function record(value, keys) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).every((key) => keys.includes(key))
  );
}

function within(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function readPoints(points, count) {
  if (
    !Array.isArray(points) ||
    points.length < 3 ||
    points.length > 16 ||
    (count !== undefined && count !== points.length)
  )
    throw Error('蒙版须有 3 至 16 个顶点，各关键帧的顶点数须一致。');
  return Array.from(points, (point) => {
    if (!record(point, ['x', 'y'])) throw Error('蒙版顶点格式无效。');
    const { x, y } = point;
    if (!within(x, 0, 100) || !within(y, 0, 100)) throw Error('蒙版顶点坐标须在画布的 0% 至 100% 之间。');
    return { x, y };
  });
}

export function validateRegionMask(raw) {
  if (!record(raw, fields)) throw Error('蒙版字段无效。');
  const mask = { ...raw };
  if (
    !['cutout', 'blur', 'grade'].includes(mask.mode) ||
    typeof mask.inverted !== 'boolean' ||
    !within(mask.feather, 0, 100) ||
    (mask.blur !== undefined && !within(mask.blur, 0, 100)) ||
    (mask.exposure !== undefined && !within(mask.exposure, -2, 2)) ||
    (mask.saturation !== undefined && !within(mask.saturation, -100, 100))
  )
    throw Error('蒙版模式、反选或局部调整参数无效。');
  mask.points = readPoints(mask.points);
  if (mask.keyframes !== undefined) {
    if (!Array.isArray(mask.keyframes) || mask.keyframes.length > 32)
      throw Error('蒙版最多支持 32 个关键帧。');
    let previous = -1;
    mask.keyframes = Array.from(mask.keyframes, (key) => {
      if (!record(key, ['frame', 'points'])) throw Error('蒙版关键帧格式无效。');
      const { frame, points } = key;
      if (!Number.isSafeInteger(frame) || frame <= previous)
        throw Error('蒙版关键帧须按非负整数帧递增，不能重复。');
      previous = frame;
      return { frame, points: readPoints(points, mask.points.length) };
    });
  }
  return mask;
}

// 输入为从片头 0 起算的局部帧，可为小数。首尾之外保持最近的形状。
export function sampleMask(mask, localFrame) {
  const keys = mask.keyframes;
  if (!keys?.length) return mask.points;
  const right = keys.findIndex((key) => key.frame >= localFrame);
  if (right < 0) return keys.at(-1).points;
  const end = keys[right];
  if (right === 0 || end.frame === localFrame) return end.points;
  const start = keys[right - 1];
  const progress = (localFrame - start.frame) / (end.frame - start.frame);
  return start.points.map(({ x, y }, index) => ({
    x: x + (end.points[index].x - x) * progress,
    y: y + (end.points[index].y - y) * progress,
  }));
}
