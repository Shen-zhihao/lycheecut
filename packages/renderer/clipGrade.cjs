// 生成单路 RGBA 片段滤镜。先在原色上抠像，再调色和加颗粒，保留源片透明度。
const { createHash } = require('node:crypto');
const { existsSync, lstatSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { gradeCurve, hueCenters, validateColorGrade } = require('./runtime/colorGrade.js');
const { validCompositing } = require('./runtime/compositing.js');

const channels = ['r', 'g', 'b'];

function amount(value, min, max, fallback = 0) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < min || value > max) throw Error('片段画面参数超出范围');
  return value;
}

function rgb(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw Error('片段颜色格式无效');
  return [1, 3, 5].map((start) => Number.parseInt(value.slice(start, start + 2), 16));
}

function checkWork(work, index) {
  if (!Number.isSafeInteger(index) || index < 0 || typeof work !== 'string' || !work) {
    throw Error('片段 LUT 工作目录或编号无效');
  }
}

function cubeFilter(lut, intensity, work, index) {
  const { size, values } = lut ?? {};
  if (
    !Number.isInteger(size) ||
    size < 2 ||
    size > 17 ||
    !Array.isArray(values) ||
    values.length !== 3 * size ** 3
  ) {
    throw Error('片段三维 LUT 阶数或数据量无效');
  }
  checkWork(work, index);
  // .cube 的红轴变化最快。逐项检查（包括稀疏数组），与恒等网格插值，完全忽略原文件名和路径。
  const rows = [`LUT_3D_SIZE ${size}`];
  for (let row = 0; row < size ** 3; row++) {
    const input = [row % size, Math.floor(row / size) % size, Math.floor(row / (size * size))];
    const output = input.map((position, channel) => {
      const value = values[row * 3 + channel];
      if (!Number.isFinite(value) || value < 0 || value > 1) throw Error('片段 LUT 颜色数值无效');
      return (((1 - intensity) * position) / (size - 1) + intensity * value).toFixed(8);
    });
    rows.push(output.join(' '));
  }
  // 同目录可能先后准备全片与分段，两套图各自从 0 编号。保留已有图引用的表。
  const contents = rows.join('\n') + '\n';
  let filename = `clip-grade-${index}.cube`;
  const path = join(work, filename);
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (
    existing &&
    (!existing.isFile() || existing.size !== contents.length || readFileSync(path, 'utf8') !== contents)
  ) {
    const hash = createHash('sha256').update(contents).digest('hex');
    filename = `clip-grade-${index}-${hash}.cube`;
  }
  if (!existsSync(join(work, filename))) writeFileSync(join(work, filename), contents, { flag: 'wx' });
  return `lut3d=file=${filename}:interp=trilinear`;
}

// 每个 8 位输入级独立采样，避免三维网格抹平相邻控制点。先调整单通道，再经过主曲线。
function curveTable(curves) {
  const master = gradeCurve(curves.master);
  const maps = [curves.red, curves.green, curves.blue].map(gradeCurve);
  const rows = ['LUT_1D_SIZE 256'];
  for (let level = 0; level <= 255; level++) {
    // FFmpeg 回写 8 位时截断小数，保留 12 位可让全部 256 个恒等色阶准确往返。
    rows.push(maps.map((sample) => (Math.round(master(sample(level))) / 255).toFixed(12)).join(' '));
  }
  return rows;
}

function hslTable(hsl) {
  const bands = Object.entries(hueCenters).map(([name, angle]) => ({ angle, ...hsl[name] }));
  bands.push({ ...bands[0], angle: 360 });
  const size = 33;
  const rows = [`LUT_3D_SIZE ${size}`];
  // 红轴最快。四面体插值沿灰轴只经过中性色，不会把色相偏移带到黑白画面上。
  for (let index = 0; index < size ** 3; index++) {
    const red = (index % size) / (size - 1);
    const green = (Math.floor(index / size) % size) / (size - 1);
    const blue = Math.floor(index / (size * size)) / (size - 1);
    const high = Math.max(red, green, blue);
    const low = Math.min(red, green, blue);
    const delta = high - low;
    if (!delta) {
      rows.push(`${red} ${green} ${blue}`);
      continue;
    }
    const sector =
      high === red
        ? (green - blue) / delta
        : high === green
          ? 2 + (blue - red) / delta
          : 4 + (red - green) / delta;
    const angle = ((sector + 6) % 6) * 60;
    const right = bands.findIndex((band) => band.angle > angle);
    const from = bands[right - 1];
    const to = bands[right];
    const t = (angle - from.angle) / (to.angle - from.angle);
    const weight = t * t * (3 - 2 * t);
    const mix = (key) => (from[key] ?? 0) * (1 - weight) + (to[key] ?? 0) * weight;
    const hue = (angle + mix('hue')) / 60 + 6;
    const lightness = (high + low) / 2;
    const saturation = delta / (1 - Math.abs(2 * lightness - 1));
    // 低色度附近渐退明度调节，避免中性灰两边形成亮度断层。
    const shift = (mix('lightness') / 100) * Math.min(1, delta * 8);
    const center = lightness + shift * (shift > 0 ? 1 - lightness : lightness);
    const amplitude = Math.min(1, saturation * (1 + mix('saturation') / 100)) * Math.min(center, 1 - center);
    const row = [0, 4, 2].map((offset) => {
      const phase = Math.abs(((hue + offset) % 6) - 3);
      return (center + amplitude * Math.max(-1, Math.min(1, 2 * phase - 3))).toFixed(8);
    });
    rows.push(row.join(' '));
  }
  return rows;
}

function advancedFilters({ curves, hsl }, work, index) {
  const filters = [];
  // 仅在本次渲染目录内按校验后的参数复用，片段序号相同也不会覆盖另一组参数或导入的 LUT。
  function table(kind, values, generate) {
    checkWork(work, index);
    const hash = createHash('sha256').update(JSON.stringify(values)).digest('hex');
    const filename = `clip-${kind}-${hash}.cube`;
    const path = join(work, filename);
    if (!existsSync(path)) writeFileSync(path, generate(values).join('\n') + '\n', { flag: 'wx' });
    return filename;
  }
  if (curves && Object.values(curves).some((points) => points.some(({ x, y }) => x !== y))) {
    filters.push(`lut1d=file=${table('curves', curves, curveTable)}:interp=linear`);
  }
  if (hsl && Object.values(hsl).some((band) => Object.values(band).some(Boolean))) {
    filters.push(`lut3d=file=${table('hsl', hsl, hslTable)}:interp=tetrahedral`);
  }
  return filters;
}

function saturationFilter(saturation) {
  // 以 Rec.709 亮度为灰阶端点，RGB 矩阵不读写 Alpha。
  const weights = [0.2126, 0.7152, 0.0722];
  const matrix = channels.flatMap((output) =>
    channels.map((input, index) => {
      const gain = (output === input ? saturation : 0) + (1 - saturation) * weights[index];
      return `${output}${input}=${gain.toFixed(6)}`;
    })
  );
  return `colorchannelmixer=${matrix.join(':')}`;
}

function lookFilter(look, intensity) {
  if (look === 'mono') return saturationFilter(1 - intensity);
  if (look === 'cinema') {
    // 冷暗部、暖高光，围绕中灰提高反差。
    return `lutrgb=r='round(val+(val-108)*${0.24 * intensity})':g='round(val+(val-128)*${0.09 * intensity})':b='round(val+(128-val)*${0.1 * intensity})'`;
  }
  if (look === 'warm' || look === 'cool') {
    const shift = 18 * intensity * (look === 'warm' ? 1 : -1);
    return `lutrgb=r='round(val+(${shift}))':b='round(val-(${shift}))'`;
  }
  throw Error('片段调色预设无效');
}

function adjustmentFilter(effects) {
  const gain = 2 ** amount(effects.exposure, -2, 2);
  const contrast = 1 + amount(effects.contrast, -100, 100) / 100;
  const warmth = amount(effects.temperature, -100, 100) * 0.32;
  const tint = amount(effects.tint, -100, 100) * 0.26;
  const offsets = [warmth, -tint, -warmth];
  const tones = [effects.shadows, effects.midtones, effects.highlights].map((color) =>
    rgb(color === undefined ? '#808080' : color).map((value) => (value - 128) * 0.35)
  );
  // 用黑、中灰、白三个控制点生成连续的通道曲线。未调整的通道沿用默认恒等映射。
  const curves = channels.flatMap((channel, index) => {
    const shifts = tones.flatMap((tone, point) =>
      tone[index] ? [`(${tone[index]})*max(0,1-abs(val/127.5-${point}))`] : []
    );
    if (offsets[index]) shifts.push(`(${offsets[index]})`);
    if (!shifts.length && gain === 1 && contrast === 1) return [];
    const base = `(val*${gain}-127.5)*${contrast}+127.5`;
    return [`${channel}='round(${[base, ...shifts].join('+')})'`];
  });
  if (curves.length) return `lutrgb=${curves.join(':')}`;
}

// 源透明度只解释一次，必须在补边、键控和添加任何蒙版之前完成。
function sourceAlphaFilters(mode = 'straight', index = 0) {
  if (mode === 'straight') return [];
  if (mode === 'opaque') return ['format=rgba', 'lutrgb=a=255'];
  if (mode !== 'premultiplied' || !Number.isSafeInteger(index) || index < 0)
    throw Error('片段源透明度模式或编号无效。');
  // 分离原始 Alpha 再查表还原 RGB，清掉素材的预乘标记，避免 FFmpeg 按标记再次反预乘。
  const channel = "'if(y,min(255,round(255*x/y)),0)'";
  return [
    'format=gbrap',
    `split[color${index}][opacity${index}];` +
      `[color${index}]format=gbrp[rgb${index}];` +
      `[opacity${index}]alphaextract,split[divisor${index}][sourceAlpha${index}];` +
      `[divisor${index}]format=gbrp[weightRGB${index}];` +
      `[rgb${index}][weightRGB${index}]lut2=c0=${channel}:c1=${channel}:c2=${channel}:shortest=1,format=rgb24[straight${index}];` +
      `[straight${index}][sourceAlpha${index}]alphamerge=shortest=1`,
  ];
}

// 将键色分解到相邻的原色和间色，只削减像素中多出来的对应分量，保留中性色。
function suppressSpill(color, strength, output) {
  const [high, mid, low] = [0, 1, 2].sort((a, b) => color[b] - color[a]);
  const range = color[high] - color[low];
  if (!range) return;
  const [peak, middle, base] = [output[high], output[mid], output[low]];
  const secondary = (color[mid] - color[low]) / range;
  // 在当前像素的明暗范围内还原键色的中间通道，分别限制两个分量的减量，避免改变其他色相。
  const target = secondary === 0 ? base : secondary === 1 ? peak : `lerp(${base},${peak},${secondary})`;
  const primarySpill = secondary === 1 ? '0' : `max(0,${peak}-max(${middle},${target}))`;
  const secondarySpill = secondary === 0 ? '0' : `max(0,min(${middle},${target})-${base})`;
  output[high] = `round(${peak}-(${primarySpill}+${secondarySpill})*${strength})`;
  if (secondary) output[mid] = `round(${middle}-${secondarySpill}*${strength})`;
}

function alphaFilter(effects, width, height) {
  const factors = ['alpha(X,Y)'];
  const output = channels.map((channel) => `${channel}(X,Y)`);
  if (effects.chroma !== undefined) {
    const color = rgb(effects.chroma);
    const distance = output.map((sample, index) => `(${sample}-${color[index]})^2`).join('+');
    const threshold = ((effects.similarity ?? 25) * Math.sqrt(3) * 255) / 100;
    // 旧工程沿用 8 个 RGB 距离单位的过渡带。反选仅作用于色键，不能复活源透明区或蒙版外的像素。
    const softness = (effects.chromaSoftness ?? 4) * 2;
    const key = softness
      ? `clip((sqrt(${distance})-${threshold})/${softness},0,1)`
      : `gt(sqrt(${distance}),${threshold})`;
    factors.push(effects.invertKey ? `(1-${key})` : key);
    // geq 的四个表达式同时读取原图，去溢色不会影响取键距离。
    if (effects.spillSuppression) suppressSpill(color, effects.spillSuppression / 100, output);
  }
  const { mask = 'none' } = effects;
  if (mask !== 'none') {
    if (mask !== 'circle' && mask !== 'round') throw Error('片段蒙版类型无效');
    if (![width, height].every((value) => Number.isSafeInteger(value) && value > 0))
      throw Error('片段蒙版尺寸无效');
    const short = Math.min(width, height);
    const radius = mask === 'circle' ? short / 2 : Math.min(short / 2, Math.max(2, short / 6));
    const axis = (coordinate, size) => {
      const offset = `abs(${coordinate}-${(size - 1) / 2})`;
      return mask === 'circle' ? offset : `max(0,${offset}-${size / 2 - radius})`;
    };
    const inside = `${radius}-hypot(${axis('X', width)},${axis('Y', height)})`;
    const feather = (short * amount(effects.feather, 0, 100)) / 600;
    factors.push(feather ? `clip((${inside})/${feather},0,1)` : `gt(${inside},0)`);
  }
  if (factors.length === 1) return;
  // 最近邻在整数坐标原样读取末行末列。缺省双线性会重复倒数第二行或列。
  const colors = channels.map((channel, index) => `${channel}='${output[index]}'`);
  return `geq=${colors.join(':')}:a='round(${factors.join('*')})':i=nearest`;
}

// work 是调用方提供并回收的本次渲染目录，FFmpeg 须以它为 cwd，index 为片段序号。
function gradeFilters(effects, { work, index, width, height } = {}) {
  if (!effects || effects.disabled === true) return [];
  if (!validCompositing(effects)) throw Error('片段抠像、透明度或混合参数无效。');
  const filters = sourceAlphaFilters(effects.alphaMode, index);
  const alpha = alphaFilter(effects, width, height);
  if (alpha) filters.push('format=gbrap', alpha);

  const { look = 'neutral' } = effects;
  const intensity = amount(effects.intensity, 0, 100, 100) / 100;
  const adjustment = adjustmentFilter(effects);
  const saturation = amount(effects.saturation, -100, 100);
  const grain = amount(effects.grain, 0, 100);
  const grade = effects.colorGrade === undefined ? undefined : validateColorGrade(effects.colorGrade);
  // 可先选“自定义”再导入。切回原色时面板会保留 LUT 数据，不能继续应用它。
  if (look === 'custom') {
    if (intensity && effects.lut !== undefined) filters.push(cubeFilter(effects.lut, intensity, work, index));
  } else if (intensity && look !== 'neutral') filters.push(lookFilter(look, intensity));
  if (adjustment) filters.push(adjustment);
  if (saturation) filters.push(saturationFilter(1 + saturation / 100));
  if (grade) filters.push(...advancedFilters(grade, work, index));
  if (grain) {
    const strength = Math.max(3, Math.round(grain * 0.32));
    filters.push('format=gbrap', `noise=c0s=${strength}:c1s=${strength}:c2s=${strength}:c3s=0:allf=t+u`);
  }
  if (filters.length) filters.push('format=rgba');
  return filters;
}

module.exports = { gradeFilters, sourceAlphaFilters };
