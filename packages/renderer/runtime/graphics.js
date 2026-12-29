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
  return result;
}

// 和禁用片段一样，隐藏图文保留工程长度，避免切换可见性时改变选区及字幕时钟。
export function graphicEnd(graphics = []) {
  return graphics.reduce((end, graphic) => Math.max(end, graphic.start + graphic.duration), 0);
}
