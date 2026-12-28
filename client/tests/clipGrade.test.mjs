// 通过内存 RGBA 测试图核对 FFmpeg 的实际像素，只有 LUT 用例会在专属临时目录写文件。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/packages/')) return next(name, context);
    return next(new URL(`../../${name.slice(2)}`, import.meta.url).href, context);
  },
});
after(() => hooks.deregister());
const { gradeFilters } = await import('@/packages/renderer/clipGrade.cjs');

const width = 48;
const height = 24;
const frameBytes = width * height * 4;
const options = { width, height, index: 0 };
const solid = Buffer.alloc(frameBytes, Buffer.from([48, 80, 120, 117]));
const ramp = Buffer.from(
  Array.from({ length: width * height }, (_, i) => {
    const level = i % 256;
    return [level, level, level, level];
  }).flat()
);

function render(effects, input = solid, context = options) {
  const filters = gradeFilters(effects, context);
  assert.ok(filters.length);
  const result = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-filter_threads',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${width}x${height}`,
      '-i',
      'pipe:0',
      '-vf',
      filters.join(','),
      '-threads',
      '1',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { cwd: context.work, input, timeout: 10000 }
  );
  assert.equal(result.length, input.length);
  return result;
}

function pixel(frame, x = 0, y = 0) {
  const offset = 4 * (y * width + x);
  return [...frame.subarray(offset, offset + 4)];
}

function alpha(frame) {
  return frame.filter((_, index) => index % 4 === 3);
}

function withWork(run) {
  const work = mkdtempSync(join(tmpdir(), 'cc-clip-grade-测试 空格-'));
  try {
    run(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// 红轴最快，变换为 B、R、G，便于发现通道顺序和强度插值错误。
const lut = {
  name: '../../ignored,split=2[x][y].cube',
  size: 2,
  values: Array.from({ length: 8 }, (_, i) => [i >> 2, i % 2, (i >> 1) % 2]).flat(),
};

test('默认、旁路和其他模块负责的字段均不生成滤镜，切回原色不应用保留的 LUT', () => {
  for (const effects of [
    undefined,
    {},
    { disabled: true, exposure: 1, look: 'custom', lut, mask: 'round' },
    { opacity: 25, blend: 'multiply', shadow: 70, scale: 120, audioIn: 10, reverse: true },
    {
      look: 'neutral',
      lut,
      intensity: 100,
      exposure: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      contrast: 0,
      shadows: '#808080',
      midtones: '#808080',
      highlights: '#808080',
      grain: 0,
      mask: 'none',
      feather: 0,
      similarity: 25,
    },
    { look: 'custom' },
    { look: 'custom', lut, intensity: 0 },
    { look: 'cinema', intensity: 0 },
    { mask: 'none', feather: 80 },
  ])
    assert.deepEqual(gradeFilters(effects, options), []);
});

test('曝光、对比度、色温、色调与饱和度改变 RGB，强度为零时手动参数仍有效', () => {
  assert.deepEqual(pixel(render({ look: 'warm', intensity: 0, exposure: 1 })), [96, 160, 240, 117]);
  assert.deepEqual(pixel(render({ exposure: -2 })), [12, 20, 30, 117]);
  assert.deepEqual(pixel(render({ contrast: -100 })), [128, 128, 128, 117]);
  assert.deepEqual(pixel(render({ temperature: 100, tint: 100 })), [80, 54, 88, 117]);
  const [red, green, blue, opacity] = pixel(render({ saturation: -100 }));
  assert.equal(red, green);
  assert.equal(green, blue);
  assert.equal(opacity, 117);
  const vivid = pixel(render({ saturation: 100 }));
  assert.ok(vivid[0] < 48 && vivid[2] > 120);
});

test('内置风格有不同的色彩方向，三段曲线分别命中暗部、中间调、高光', () => {
  assert.deepEqual(pixel(render({ look: 'warm', intensity: 50 })), [57, 80, 111, 117]);
  assert.deepEqual(pixel(render({ look: 'cool' })), [30, 80, 138, 117]);
  assert.deepEqual(render({ look: 'mono' }), render({ saturation: -100 }));
  const cinema = render({ look: 'cinema' }, ramp);
  assert.ok(cinema[2] > cinema[0]);
  assert.ok(cinema[255 * 4] > cinema[255 * 4 + 2]);
  const tones = render({ shadows: '#ff8080', midtones: '#80ff80', highlights: '#808000' }, ramp);
  assert.deepEqual(pixel(tones), [44, 0, 0, 0]);
  assert.deepEqual(pixel(tones, 32, 2), [128, 172, 128, 128]);
  assert.deepEqual(pixel(tones, 15, 5), [255, 255, 210, 255]);
  assert.deepEqual(alpha(tones), alpha(ramp));
});

test('自定义 LUT 只使用数值网格，按片段隔离，实测三线性插值和半强度', () => {
  withWork((work) => {
    for (const [index, intensity, expected] of [
      [0, 100, [120, 48, 80]],
      [1, 50, [84, 64, 100]],
    ]) {
      const context = { ...options, work, index };
      const effects = { look: 'custom', lut, intensity };
      const color = pixel(render(effects, solid, context));
      expected.forEach((value, channel) => assert.ok(Math.abs(value - color[channel]) <= 1));
      assert.equal(color[3], 117);
      const contents = readFileSync(join(work, `clip-grade-${index}.cube`), 'utf8');
      assert.match(contents, /^LUT_3D_SIZE 2\n(?:[\d.]+ [\d.]+ [\d.]+\n){8}$/);
    }
    assert.deepEqual(readdirSync(work).sort(), ['clip-grade-0.cube', 'clip-grade-1.cube']);
    const combined = render({ look: 'custom', lut, exposure: 0.35, grain: 50, saturation: 15 }, ramp, {
      ...options,
      work,
      index: 2,
    });
    assert.deepEqual(alpha(combined), alpha(ramp));
  });
});

test('拒绝滤镜注入和非有限值，非法尺寸、稀疏或越界的 LUT 均不落盘', () => {
  withWork((work) => {
    const context = { ...options, work };
    const injected = '1,split=2[a][b]';
    for (const effects of [
      { chroma: '#00ff00' + injected },
      { chroma: '#ffaa00', similarity: injected },
      { shadows: injected },
      { look: injected },
      { mask: injected },
      { grain: Infinity },
      { tint: NaN },
      { temperature: '5' },
      { intensity: injected },
      { exposure: 2.1 },
    ])
      assert.throws(() => gradeFilters(effects, context));
    assert.throws(() => gradeFilters({ mask: 'round' }, { ...context, width: injected }));
    for (const index of [-1, 0.5, injected]) {
      assert.throws(() => gradeFilters({ look: 'custom', lut }, { ...context, index }), /LUT/);
    }
    for (const change of [
      { size: 1, values: [0, 0, 0] },
      { size: 18, values: Array(3 * 18 ** 3).fill(0) },
      { size: 2.5 },
      { size: '2' },
      { values: [] },
      { values: Array(24) },
      ...[NaN, Infinity, -0.01, 1.01, injected].map((value) => ({ values: lut.values.with(-1, value) })),
    ])
      assert.throws(() => gradeFilters({ look: 'custom', lut: { ...lut, ...change } }, context), /LUT/);
    assert.deepEqual(readdirSync(work), []);
  });
});

test('圆形按短边内切，圆角矩形保留长边，羽化只向内降低原有透明度', () => {
  const circle = render({ mask: 'circle' });
  const rounded = render({ mask: 'round' });
  for (const frame of [circle, rounded]) {
    assert.equal(pixel(frame)[3], 0);
    assert.deepEqual(pixel(frame, 24, 12), [48, 80, 120, 117]);
  }
  assert.equal(pixel(circle, 1, 12)[3], 0);
  assert.equal(pixel(rounded, 1, 12)[3], 117);
  for (const mask of ['circle', 'round']) {
    const soft = render({ mask, feather: 100 });
    const edge = pixel(soft, 24, 0)[3];
    assert.ok(edge > 0 && edge < pixel(soft, 24, 1)[3]);
    assert.equal(pixel(soft, 24, 12)[3], 117);
  }
});

test('只修改中间调的单个通道时，其余通道和透明度逐像素保持原值', () => {
  const output = render({ midtones: '#80C080' }, ramp);
  assert.ok(output[128 * 4 + 1] > 128);
  assert.ok(output.every((value, index) => index % 4 === 1 || value === ramp[index]));
});

test('先按原色抠像，再叠加遮罩与黑白预设，透明像素和末行末列均保留', () => {
  const input = Buffer.from(solid);
  input.set([0, 255, 0, 255, 0, 165, 0, 100, 180, 40, 10, 0], (12 * width + 22) * 4);
  input.set([33, 99, 77, 26], frameBytes - 4);
  const narrow = render({ chroma: '#00ff00', similarity: 1 }, input);
  assert.equal(pixel(narrow, 22, 12)[3], 0);
  assert.equal(pixel(narrow, 23, 12)[3], 100);
  assert.deepEqual(pixel(narrow, 47, 23), [33, 99, 77, 26]);
  const combined = render({ chroma: '#00FF00', look: 'mono', mask: 'circle', feather: 70 }, input);
  for (const x of [22, 23, 24]) assert.equal(pixel(combined, x, 12)[3], 0);
  assert.equal(pixel(combined, 25, 12)[3], 117);
  assert.equal(pixel(combined)[3], 0);
  assert.ok(pixel(combined, 24, 0)[3] > 0 && pixel(combined, 24, 0)[3] < 117);
});

test('颗粒逐帧变化，三色通道有变化且所有 Alpha 样本保持不变', () => {
  const input = Buffer.concat([ramp, ramp]);
  const output = render({ grain: 80 }, input);
  assert.notDeepEqual(output.subarray(0, frameBytes), output.subarray(frameBytes));
  for (const channel of [0, 1, 2]) {
    assert.ok(output.some((value, i) => i % 4 === channel && value !== input[i]));
  }
  assert.deepEqual(alpha(output), alpha(input));
});
