// 检查器和渲染器共用曲线插值，工程与本机预设共用同一份数值校验。
export const maxGradePoints = 17;
export const hueCenters = Object.freeze({
  red: 0,
  orange: 30,
  yellow: 60,
  green: 120,
  cyan: 180,
  blue: 240,
  purple: 270,
  magenta: 300,
});

function fields(input, allowed) {
  if (
    !input ||
    typeof input !== 'object' ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(input))
  ) {
    throw Error('高级调色参数无效。');
  }
  const keys = Reflect.ownKeys(input);
  if (!keys.length || keys.some((key) => !allowed.includes(key))) throw Error('高级调色字段无效。');
  return allowed.filter((key) => Object.hasOwn(input, key));
}

function curvePoints(input) {
  if (
    !Array.isArray(input) ||
    input.length < 2 ||
    input.length > maxGradePoints ||
    Reflect.ownKeys(input).length !== input.length + 1
  ) {
    throw Error(`调色曲线须有 2 至 ${maxGradePoints} 个控制点。`);
  }
  // 逐项读取以拒绝稀疏数组，端点可抬黑、压白，横坐标不可越过相邻点。
  const points = [];
  for (let index = 0; index < input.length; index++) {
    const point = input[index];
    fields(point, ['x', 'y']);
    const { x, y } = point;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x <= (points.at(-1)?.x ?? -1) || y < 0 || y > 255) {
      throw Error('调色曲线横坐标须递增，输入和输出均为 0 至 255 的整数。');
    }
    points.push({ x, y });
  }
  if (points[0].x !== 0 || points.at(-1).x !== 255) throw Error('调色曲线必须包含输入 0 和 255。');
  return points;
}

export function validateColorGrade(input) {
  const grade = {};
  for (const group of fields(input, ['curves', 'hsl'])) {
    const source = input[group];
    if (group === 'curves') {
      grade.curves = {};
      for (const channel of fields(source, ['master', 'red', 'green', 'blue'])) {
        grade.curves[channel] = curvePoints(source[channel]);
      }
    } else {
      grade.hsl = {};
      for (const band of fields(source, Object.keys(hueCenters))) {
        const adjustment = source[band];
        const result = {};
        for (const key of fields(adjustment, ['hue', 'saturation', 'lightness'])) {
          const value = adjustment[key];
          if (!Number.isInteger(value) || Math.abs(value) > (key === 'hue' ? 180 : 100)) {
            throw Error('色区色相须在 ±180° 内，饱和度和明度须在 ±100% 内，均为整数。');
          }
          result[key] = value;
        }
        grade.hsl[band] = result;
      }
    }
  }
  return grade;
}

// 分段三次 Hermite 插值。相邻斜率变号或出现平台时令切线水平，其余取加权调和平均，避免过冲。
export function gradeCurve(points) {
  if (!points) return (level) => level;
  const spans = points.slice(1).map((point, index) => point.x - points[index].x);
  const slopes = spans.map((span, index) => (points[index + 1].y - points[index].y) / span);
  const tangents = points.map((_, index) => {
    if (index === 0) return slopes[0];
    if (index === slopes.length) return slopes.at(-1);
    const left = slopes[index - 1],
      right = slopes[index];
    if (left * right <= 0) return 0;
    const a = 2 * spans[index] + spans[index - 1];
    const b = spans[index] + 2 * spans[index - 1];
    return (a + b) / (a / left + b / right);
  });
  return (level) => {
    if (level <= 0) return points[0].y;
    if (level >= 255) return points.at(-1).y;
    const index = points.findIndex(({ x }) => x >= level) - 1;
    const span = spans[index];
    const t = (level - points[index].x) / span;
    const start = points[index].y;
    const end = points[index + 1].y;
    return (
      start +
      (end - start) * t * t * (3 - 2 * t) +
      span * t * (1 - t) * ((1 - t) * tangents[index] - t * tangents[index + 1])
    );
  };
}
