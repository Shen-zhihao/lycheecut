// 用内存 RGBA 图和临时合成素材核对调色、预设及预览与成片的实际像素。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const base = name.startsWith('@/packages/') ? '../../' : '../src/';
    const suffix = name === '@/domain/timeline' ? '/index.ts' : '';
    return next(new URL(base + name.slice(2) + suffix, import.meta.url).href, context);
  },
});
after(() => hooks.deregister());
const { gradeFilters } = await import('@/packages/renderer/clipGrade.cjs');
const { compositionGraph, makeRender } = await import('@/packages/renderer/clipRender.cjs');
const { createTimeMap } = await import('@/packages/renderer/runtime/automation.js');
const { emptyTimeline, validateColorGrade, gradeCurve, maxGradePoints } = await import('@/domain/timeline');
const { readTimeline } = await import('@/domain/timelineBook/index.ts');
const { groupValues, mergeEffects } =
  await import('@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups/index.ts');
const { gradePresets } =
  await import('@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade/data/presets.ts');
const { readPresets, presetValues } =
  await import('@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade/lib/gradePresets/index.ts');
const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';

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
  return renderFilters(gradeFilters(effects, context), input, context);
}

function renderFilters(filters, input, context) {
  assert.ok(filters.length);
  const result = execFileSync(
    ffmpeg,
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
      { chroma: '#00ff00', chromaSoftness: -1 },
      { chroma: '#00ff00', chromaSoftness: injected },
      { chroma: '#00ff00', spillSuppression: 101 },
      { chroma: '#00ff00', spillSuppression: NaN },
      { chroma: '#00ff00', invertKey: 1 },
      { alphaMode: 'auto' },
      { blend: injected },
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

test('色键保留旧预设的八级过渡，零柔化为硬边，反选只反转键控权重', () => {
  const input = Buffer.from(solid);
  const key = { chroma: '#00ff00', similarity: 10 };
  const distances = [0, 44, 48, 60, 80, 105, 220];
  input.set(distances.flatMap((distance) => [distance, 255, 0, 150]));
  input.set([0, 255, 0, 0], distances.length * 4);
  const legacy = render(key, input);
  const hard = render({ ...key, chromaSoftness: 0 }, input);
  const soft = render({ ...key, chromaSoftness: 40 }, input);
  const inverted = render({ ...key, chromaSoftness: 40, invertKey: true }, input);
  assert.deepEqual(
    distances.map((_, x) => pixel(legacy, x)[3]),
    [0, 0, 72, 150, 150, 150, 150]
  );
  assert.deepEqual(
    distances.map((_, x) => pixel(hard, x)[3]),
    [0, 0, 150, 150, 150, 150, 150]
  );
  const samples = distances.map((_, x) => pixel(soft, x)[3]);
  assert.equal(samples[1], 0);
  assert.equal(samples.at(-1), 150);
  for (let x = 2; x < samples.length; x++) assert.ok(samples[x] > samples[x - 1], samples.join());
  samples.forEach((sample, x) => assert.equal(sample + pixel(inverted, x)[3], 150));
  assert.equal(pixel(inverted, distances.length)[3], 0);
});

test('溢色抑制跟随绿、蓝、红、黄和自定义幕色，保留灰色、异色和原始键控结果', () => {
  for (const [chroma, source, expected, unrelated] of [
    ['#00ff00', [40, 190, 40], [40, 40, 40], [60, 30, 180]],
    ['#0000ff', [40, 40, 190], [40, 40, 40], [60, 180, 30]],
    ['#ff0000', [190, 40, 40], [40, 40, 40], [30, 180, 60]],
    ['#ffff00', [190, 190, 40], [40, 40, 40], [40, 40, 190]],
    ['#f07800', [192, 116, 40], [40, 40, 40], [40, 40, 190]],
  ]) {
    const input = Buffer.from(solid);
    input.set([...source, 180, ...unrelated, 144, 128, 128, 128, 199]);
    const key = { chroma, similarity: 10, chromaSoftness: 50 };
    const original = render(key, input);
    const half = render({ ...key, spillSuppression: 50 }, input);
    const full = render({ ...key, spillSuppression: 100 }, input);
    assert.ok(original[3] > 0 && original[3] < 180);
    assert.deepEqual(pixel(half), [...source.map((v, i) => (v + expected[i]) / 2), original[3]]);
    assert.deepEqual(pixel(full), [...expected, original[3]]);
    assert.deepEqual(pixel(full, 1), pixel(original, 1));
    assert.deepEqual(pixel(full, 2), pixel(original, 2));
    assert.deepEqual(alpha(full), alpha(original));
  }
  assert.deepEqual(render({ chroma: '#808080', spillSuppression: 100 }), render({ chroma: '#808080' }));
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

test('预乘输入只还原一次，透明黑、低透明度和饱和色不溢出', () => {
  const input = Buffer.from(solid);
  input.set([3, 2, 4, 0, 1, 2, 3, 2, 96, 48, 24, 128, 80, 16, 24, 255]);
  const filters = gradeFilters({ alphaMode: 'premultiplied' }, options);
  const output = renderFilters(filters, input, options);
  assert.deepEqual(pixel(output), [0, 0, 0, 0]);
  assert.deepEqual(pixel(output, 1), [128, 255, 255, 2]);
  assert.deepEqual(pixel(output, 2), [191, 96, 48, 128]);
  assert.deepEqual(pixel(output, 3), [80, 16, 24, 255]);
  assert.deepEqual(alpha(output), alpha(input));
  // 较旧的 FFmpeg 不支持输入透明度标记，也没有自动转换行为。
  const supported = execFileSync(ffmpeg, ['-hide_banner', '-h', 'filter=setparams'], { encoding: 'utf8' });
  if (supported.includes('alpha_mode')) {
    const tagged = ['setparams=alpha_mode=premultiplied', ...filters, 'format=rgba:alpha_modes=straight'];
    assert.deepEqual(pixel(renderFilters(tagged, input, options), 2), pixel(output, 2));
  }
});

const identity = [
  { x: 0, y: 0 },
  { x: 255, y: 255 },
];
const inverse = [
  { x: 0, y: 255 },
  { x: 255, y: 0 },
];
const redShift = { hsl: { red: { hue: 120 } } };

function closePixel(actual, expected) {
  assert.equal(actual[3], expected[3]);
  for (const channel of [0, 1, 2]) {
    assert.ok(Math.abs(actual[channel] - expected[channel]) <= 1, `${actual} ≠ ${expected}`);
  }
}

// 每条轨道用一张自制透明图或一段无损视频，直接解码合成图的 [video]，保留逐帧的颜色和透明度。
function compose(
  work,
  layers,
  { total = 6, alpha = true, prores = false, adjustments, bufferedFrames } = {}
) {
  const assets = {};
  const tracks = [];
  const fps = 30;
  const config = { cwd: work, timeout: 10000 };
  const clips = layers.map(({ color, pixels, frames, sourceWidth = width, ...clip }, index) => {
    const id = `layer${index}`;
    const path = join(work, id + (frames ? '.mkv' : '.pam'));
    if (frames) {
      const input = Buffer.concat(frames.map((rgba) => Buffer.alloc(frameBytes, Buffer.from(rgba))));
      execFileSync(
        ffmpeg,
        [
          '-v',
          'error',
          '-y',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgba',
          '-s',
          `${width}x${height}`,
          '-framerate',
          String(fps),
          '-i',
          'pipe:0',
          '-c:v',
          'ffv1',
          '-pix_fmt',
          'bgra',
          path,
        ],
        { ...config, input }
      );
    } else {
      const header = Buffer.from(
        `P7\nWIDTH ${sourceWidth}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`
      );
      writeFileSync(
        path,
        Buffer.concat([header, pixels ?? Buffer.alloc(sourceWidth * height * 4, Buffer.from(color))])
      );
    }
    assets[id] = { kind: frames ? 'video' : 'image', path };
    tracks.push({ id, kind: 'video', muted: false, hidden: false });
    return {
      id,
      track: id,
      asset: id,
      in: 0,
      start: 0,
      duration: total,
      fade_in: 0,
      fade_out: 0,
      volume_db: 0,
      ...clip,
    };
  });
  const timeline = { version: 1, width, height, fps, tracks, clips, adjustments };
  const map = createTimeMap(undefined, total / fps);
  const { inputs, graph } = compositionGraph({ timeline, assets }, new Map(), map, total, {
    work,
    videoOnly: true,
    video: { width, height, fps, alpha, prores, losslessRgb: !prores },
  });
  const output = execFileSync(
    ffmpeg,
    [
      ...(bufferedFrames ? ['-filter_buffered_frames', String(bufferedFrames)] : []),
      ...inputs,
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[video]',
      '-threads',
      '1',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    config
  );
  assert.equal(output.length, frameBytes * total);
  return (frame, x = width / 2, y = height / 2) => pixel(output, x, frame * height + y);
}

test('半透明素材经过色轮、旋转与缩放后仍保留源透明度，透明边缘不变成黑色填充', () => {
  withWork((work) => {
    const color = [130, 60, 25, 128];
    const rotation = {
      rotation: 14,
      scale: 65,
      opacity: 75,
      look: 'warm',
      mask: 'round',
      feather: 8,
      grain: 10,
    };
    const result = compose(work, [{ color, effects: rotation }]);
    assert.ok(Math.abs(result(1)[3] - 96) <= 2, JSON.stringify(result(1)));
    assert.equal(result(3, 0, 0)[3], 0);
    const zoom = compose(work, [{ color, effects: { scale: 125, look: 'warm', opacity: 70 } }]);
    assert.ok(Math.abs(zoom(0)[3] - 90) <= 2, JSON.stringify(zoom(0)));
    const grade = compose(work, [{ color, effects: { colorGrade: redShift, opacity: 50 } }]);
    assert.ok(Math.abs(grade(0)[3] - 64) <= 2, JSON.stringify(grade(0)));
  });
});

test('透明视频按源入点和时间线位置合成，片尾与空隙不重复末帧，普通输出铺黑底', () => {
  withWork((work) => {
    const frames = [
      [255, 0, 0, 255],
      [184, 30, 40, 128],
      [0, 12, 220, 55],
      [40, 210, 10, 200],
    ];
    const layer = { frames, in: 1, start: 2, duration: 3 };
    const result = compose(work, [layer]);
    for (const frame of [0, 1, 5]) assert.deepEqual(result(frame), [0, 0, 0, 0]);
    for (const frame of [2, 3, 4]) closePixel(result(frame), frames[frame - 1]);
    const end = compose(work, [{ ...layer, start: 3 }], { prores: true });
    closePixel(end(5), frames[3]);
    const flat = compose(work, [layer], { alpha: false });
    assert.deepEqual(flat(1), [0, 0, 0, 255]);
    closePixel(flat(2), [92, 15, 20, 255]);
    assert.deepEqual(flat(5), [0, 0, 0, 255]);
  });
});

test('预乘素材还原直通色后抠像，忽略源透明度只针对原图，不填满画幅、键或蒙版', () => {
  withWork((work) => {
    const layer = { color: [96, 48, 24, 128], effects: { alphaMode: 'premultiplied' } };
    closePixel(compose(work, [layer])(0), [191, 96, 48, 128]);
    const key = { ...layer.effects, chroma: '#bf6030', similarity: 1 };
    assert.equal(compose(work, [{ ...layer, effects: key }])(0)[3], 0);
    const sourceWidth = height;
    const pixels = Buffer.alloc(sourceWidth * height * 4, Buffer.from([120, 80, 32, 0]));
    pixels.set([0, 255, 0, 0], (sourceWidth * 12 + 12) * 4);
    const effects = { alphaMode: 'opaque', chroma: '#00ff00', mask: 'round', opacity: 50 };
    const output = compose(work, [{ pixels, sourceWidth, effects }]);
    assert.equal(output(0, 2)[3], 0);
    assert.equal(output(0)[3], 0);
    closePixel(output(0, 18), [120, 80, 32, 128]);
    assert.equal(compose(work, [{ ...layer, effects: { ...effects, mask: 'circle' } }])(0, 1)[3], 0);
  });
});

test('十种混合按底图和前景的 RGB 通道计算，保留入点、出点及半透明前景', () => {
  withWork((work) => {
    const backdrop = { color: [64, 96, 192, 255] };
    const source = { color: [192, 64, 32, 128], start: 2, duration: 3 };
    const colors = {
      normal: [192, 64, 32],
      screen: [208, 136, 200],
      multiply: [48, 24, 24],
      overlay: [96, 48, 145],
      darken: [64, 64, 32],
      lighten: [192, 96, 192],
      addition: [255, 160, 224],
      difference: [128, 32, 160],
      softlight: [86, 64, 154],
      hardlight: [161, 48, 48],
      exclusion: [160, 112, 176],
    };
    for (const [blend, rgb] of Object.entries(colors)) {
      const layer = { ...source, effects: { blend } };
      const output = compose(work, [backdrop, layer], { alpha: false });
      const expected = rgb.map((v, i) => Math.round((v * 128 + backdrop.color[i] * 127) / 255));
      for (const frame of [1, 5]) closePixel(output(frame), backdrop.color);
      for (const frame of [2, 4]) closePixel(output(frame), [...expected, 255]);
      const clear = compose(work, [layer]);
      closePixel(clear(4), source.color);
      assert.equal(clear(5)[3], 0);
    }
  });
});

test('半透明底图只在重叠区域参与混合，调整图层、缩放和局部蒙版保留覆盖率', () => {
  withWork((work) => {
    const under = { color: [64, 96, 192, 128] };
    const top = { color: [192, 64, 32, 128], start: 2, duration: 4 };
    const normal = compose(work, [under, top]);
    closePixel(normal(2), [149, 75, 85, 192]);
    const points = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 100 },
      { x: 0, y: 100 },
    ];
    const regionMask = { mode: 'cutout', points, inverted: false, feather: 0 };
    const effects = { blend: 'overlay', scale: 125, regionMask };
    const adjustments = [{ start: 3, duration: 2, effects: { look: 'warm', saturation: 1, grain: 10 } }];
    const result = compose(work, [under, { ...top, effects }], { adjustments });
    closePixel(result(1, 12), under.color);
    closePixel(result(2, 12), [117, 69, 123, 192]);
    closePixel(result(5, 12), [117, 69, 123, 192]);
    closePixel(result(5, 36), under.color);
    assert.equal(result(3, 12)[3], 192);
    assert.equal(result(3, 36)[3], 128);
    assert.ok(result(3, 12)[0] > result(2, 12)[0]);
  });
});

test('同帧混合动态透明视频与变化的底图，保留延迟入场的第一帧和单帧片尾', () => {
  withWork((work) => {
    const frames = [
      [240, 60, 30, 192],
      [32, 72, 8, 0],
      [144, 80, 240, 255],
    ];
    const source = { frames, start: 3, duration: 3, effects: { blend: 'multiply' } };
    const back = { frames: Array.from({ length: 6 }, (_, i) => [120, 80, 45, i === 3 ? 0 : 255]) };
    const full = compose(work, [back, source]);
    closePixel(full(3), frames[0]);
    closePixel(full(4), back.frames[4]);
    closePixel(full(5), [68, 25, 42, 255]);
    for (const alpha of [true, false]) {
      const last = compose(work, [back, { ...source, in: 2, start: 5, duration: 1 }], { alpha });
      closePixel(last(4), back.frames[4]);
      closePixel(last(5), full(5));
    }
  });
});

test('延迟入场的透明混合层不会缓存入点前的整段底图', () => {
  withWork((work) => {
    const help = execFileSync(ffmpeg, ['-hide_banner', '-h', 'long'], { encoding: 'utf8' });
    const bufferedFrames = help.includes('-filter_buffered_frames') ? 48 : undefined;
    const base = { color: [64, 96, 192, 128] };
    const source = { color: [192, 64, 32, 128], start: 147, duration: 3, effects: { blend: 'overlay' } };
    const output = compose(work, [base, source], { total: 150, bufferedFrames });
    closePixel(output(146), base.color);
    closePixel(output(147), [117, 69, 123, 192]);
    closePixel(output(149), [117, 69, 123, 192]);
  });
});

test('键控后调色、形状蒙版、局部效果和透明度关键帧按片内帧叠加', () => {
  withWork((work) => {
    const points = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const pixels = Buffer.alloc(frameBytes, Buffer.from([40, 190, 40, 200]));
    pixels.set([0, 255, 0, 255], (width * 12 + 20) * 4);
    const key = { chroma: '#00ff00', similarity: 10, chromaSoftness: 50, spillSuppression: 100 };
    const opacity = [
      { frame: 0, value: 0 },
      { frame: 2, value: 100 },
    ];
    const coverage = pixel(render(key, pixels), 24, 12)[3];
    for (const mode of ['grade', 'blur', 'cutout']) {
      const regionMask = { points, mode, inverted: false, feather: 0, exposure: 1, blur: 50 };
      const effects = { ...key, mask: 'circle', look: 'warm', keyframes: { opacity }, regionMask };
      const result = compose(work, [{ pixels, start: 3, duration: 3, effects }]);
      assert.equal(result(3)[3], 0);
      assert.ok(Math.abs(result(4)[3] - coverage / 2) <= 1);
      assert.equal(result(5, 20)[3], 0);
      assert.equal(result(5, 1)[3], 0);
      closePixel(result(5), mode === 'grade' ? [116, 80, 44, coverage] : [58, 40, 22, coverage]);
    }
  });
});

test('抠像后缩小和旋转只在可见颜色之间插值，半透明轮廓不混入绿色或黑色', () => {
  withWork((work) => {
    const pixels = Buffer.alloc(frameBytes, Buffer.from([0, 255, 0, 255]));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < 23; x++) pixels.set([192, 64, 32, 255], (y * width + x) * 4);
    }
    for (const transform of [{ scale: 50 }, { rotation: 45 }]) {
      const effects = { chroma: '#00ff00', ...transform };
      const result = compose(work, [{ pixels, effects }]);
      let samples = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const [red, green, blue, opacity] = result(0, x, y);
          if (opacity < 96 || opacity > 160) continue;
          assert.ok(
            Math.abs(red - 192) <= 4 && Math.abs(green - 64) <= 4 && Math.abs(blue - 32) <= 4,
            result(0, x, y).join()
          );
          samples++;
        }
      }
      assert.ok(samples > 0);
    }
  });
});

test('高级调色按通道曲线、主曲线的顺序映射，独立控制相邻输入级，保留全部 Alpha', () => {
  withWork((work) => {
    const red = [identity[0], { x: 47, y: 47 }, { x: 48, y: 192 }, { x: 49, y: 49 }, identity[1]];
    const curves = {
      red,
      green: inverse,
      blue: [
        { x: 0, y: 32 },
        { x: 255, y: 32 },
      ],
      master: inverse,
    };
    const context = { ...options, work };
    assert.deepEqual(pixel(render({ colorGrade: { curves } }, solid, context)), [63, 80, 223, 117]);
    const output = render({ colorGrade: { curves: { red } } }, ramp, context);
    closePixel(pixel(output, 47), [47, 47, 47, 47]);
    assert.deepEqual(pixel(output, 0, 1), [192, 48, 48, 48]);
    closePixel(pixel(output, 1, 1), [49, 49, 49, 49]);
    assert.ok(output.every((value, i) => i % 4 === 0 || value === ramp[i]));
    assert.deepEqual(alpha(output), alpha(ramp));
  });
});

test('八个色区分别命中色相、饱和度和明度，过红色接缝连续，灰阶不染色', () => {
  withWork((work) => {
    const context = { ...options, work };
    const input = Buffer.from(ramp);
    input.set([
      255, 0, 0, 0, 255, 128, 0, 22, 255, 255, 0, 44, 0, 255, 0, 66, 0, 255, 255, 88, 0, 0, 255, 110, 128, 0,
      255, 132, 255, 0, 255, 154, 255, 0, 2, 176, 255, 2, 0, 198, 192, 64, 64, 220,
    ]);
    const hsl = {
      red: { hue: 120 },
      orange: { saturation: -100 },
      yellow: { lightness: -100 },
      green: { hue: -120 },
      cyan: { lightness: 100 },
      blue: { hue: 60 },
      purple: { saturation: -100 },
      magenta: { hue: 60 },
    };
    const frame = render({ colorGrade: { hsl } }, input, context);
    [
      [0, 255, 0, 0],
      [128, 128, 128, 22],
      [0, 0, 0, 44],
      [255, 0, 0, 66],
      [255, 255, 255, 88],
      [255, 0, 255, 110],
      [128, 128, 128, 132],
      [255, 0, 0, 154],
    ].forEach((expected, x) => closePixel(pixel(frame, x), expected));
    for (const x of [8, 9]) assert.ok(pixel(frame, x)[1] > 248);
    for (let i = 11 * 4; i < frame.length; i += 4) {
      assert.equal(frame[i], frame[i + 1]);
      assert.equal(frame[i], frame[i + 2]);
      assert.ok(Math.abs(frame[i] - input[i]) <= 1);
    }
    assert.deepEqual(alpha(frame), alpha(input));
    const isolated = render({ colorGrade: { hsl: { red: { saturation: 100 } } } }, input, context);
    closePixel(pixel(isolated, 5), [0, 0, 255, 110]);
    assert.ok(pixel(isolated, 10)[0] > 239 && pixel(isolated, 10)[1] < 16);
  });
});

test('高级调色叠加导入 LUT、原有调节和遮罩，同参数跨片段复用，改值后旧图仍能渲染', () => {
  withWork((work) => {
    const context = { ...options, work };
    const colorGrade = { curves: { red: inverse }, ...redShift };
    const first = gradeFilters({ colorGrade }, context);
    assert.equal(readdirSync(work).length, 2);
    assert.deepEqual(
      gradeFilters({ colorGrade: structuredClone(colorGrade) }, { ...context, index: 1 }),
      first
    );
    assert.equal(readdirSync(work).length, 2);
    const next = gradeFilters({ colorGrade: { curves: { blue: inverse }, ...redShift } }, context);
    assert.notDeepEqual(next, first);
    assert.equal(readdirSync(work).length, 3);
    const black = Buffer.alloc(frameBytes, Buffer.from([0, 0, 0, 117]));
    closePixel(pixel(renderFilters(first, black, context)), [0, 255, 0, 117]);
    closePixel(pixel(renderFilters(next, black, context)), [0, 0, 255, 117]);
    const combined = { look: 'custom', lut, exposure: -1, colorGrade: { curves: { red: inverse } } };
    closePixel(pixel(render(combined, solid, context)), [195, 24, 40, 117]);
    const base = {
      ...combined,
      mask: 'circle',
      feather: 45,
      chroma: '#00ff00',
      midtones: '#90FF80',
      grain: 80,
    };
    assert.deepEqual(
      alpha(render({ ...base, colorGrade }, ramp, context)),
      alpha(render({ ...base, colorGrade: undefined }, ramp, context))
    );
    assert.ok(readdirSync(work).every((name) => /^[a-z0-9-]+\.cube$/.test(name)));
  });
});

test('恒等曲线、全零色区和停用效果无需目录，不接收非法字段、数值、控制点或工作上下文', () => {
  assert.deepEqual(
    gradeFilters({ colorGrade: { curves: { green: identity }, hsl: { blue: { saturation: 0 } } } }),
    []
  );
  assert.deepEqual(gradeFilters({ colorGrade: redShift, disabled: true }), []);
  assert.throws(() => gradeFilters({ colorGrade: redShift }), /LUT/);
  withWork((work) => {
    for (const index of [-1, 1.5, '2,split']) {
      assert.throws(() => gradeFilters({ colorGrade: redShift }, { work, index }), /LUT/);
    }
    const malformed = [
      null,
      [],
      true,
      'warm',
      {},
      { file: 'fake.cube' },
      { curves: null },
      { curves: {} },
      { curves: { cyan: identity } },
      { hsl: [] },
      { hsl: { red: {} } },
      { hsl: { red: { value: 1 } } },
      { hsl: { teal: { hue: 1 } } },
      { hsl: { red: { hue: 181 } } },
      { hsl: { red: { lightness: -101 } } },
      { hsl: { red: { saturation: '30' } } },
      { hsl: { red: { saturation: NaN } } },
      { hsl: { red: { hue: Infinity } } },
      { hsl: { red: { hue: undefined } } },
      { hsl: JSON.parse('{"__proto__":{"hue":1}}') },
      ...[
        [],
        Array(2),
        Object.assign([...identity], { file: 'other.cube' }),
        [identity[0]],
        [...identity, identity[1]],
        [{ x: 1, y: 0 }, identity[1]],
        [identity[0], { x: 254, y: 1 }],
        [identity[0], { x: 5, y: 2 }, { x: 4, y: 8 }, identity[1]],
        [identity[0], { x: 3.5, y: 4 }, identity[1]],
        [identity[0], { x: 5, y: 256 }, identity[1]],
        [identity[0], { x: 5, y: 4, file: 'evil' }, identity[1]],
        [...Array.from({ length: 17 }, (_, x) => ({ x, y: x })), identity[1]],
      ].map((red) => ({ curves: { red } })),
    ];
    for (const colorGrade of malformed) {
      assert.throws(
        () => gradeFilters({ look: 'custom', lut, colorGrade }, { ...options, work }),
        /调色|曲线|色区/
      );
    }
    assert.deepEqual(readdirSync(work), []);
  });
});

test('校验返回与原输入隔离的快照，曲线穿过控制点且极值和平台没有过冲', () => {
  const source = {
    curves: {
      master: [
        { x: 0, y: 12 },
        { x: 110, y: 246 },
        { x: 112, y: 246 },
        { x: 113, y: 45 },
        { x: 255, y: 190 },
      ],
    },
    hsl: { red: { hue: -180 } },
  };
  const grade = validateColorGrade(source);
  assert.deepEqual(grade, source);
  source.curves.master[1].y = 10;
  source.hsl.red.hue = 900;
  assert.equal(grade.hsl.red.hue, -180);
  const sample = gradeCurve(grade.curves.master);
  const points = Array.from({ length: maxGradePoints }, (_, index) => {
    const level = Math.round((index * 255) / (maxGradePoints - 1));
    return { x: level, y: level };
  });
  assert.doesNotThrow(() => validateColorGrade({ curves: { master: points } }));
  points.splice(1, 0, { x: 1, y: 1 });
  assert.throws(() => validateColorGrade({ curves: { master: points } }));
  assert.deepEqual([0, 110, 111, 112, 113, 255].map(sample), [12, 246, 246, 246, 45, 190]);
  for (let input = 0; input <= 255; input += 0.125) {
    const output = sample(input);
    assert.ok(output >= 12 && output <= 246);
    if (input >= 113) assert.ok(output >= 45 && output <= 190);
  }
});

test('同一目录预备全片和分段时，编号相同的不同导入 LUT 强度互不覆盖', () => {
  withWork((work) => {
    const context = { ...options, work };
    const effects = { look: 'custom', lut, colorGrade: { curves: { red: inverse } } };
    const full = gradeFilters(effects, context);
    const segment = gradeFilters({ ...effects, intensity: 50 }, context);
    closePixel(pixel(renderFilters(full, solid, context)), [135, 48, 80, 117]);
    closePixel(pixel(renderFilters(segment, solid, context)), [171, 64, 100, 117]);
    assert.deepEqual(gradeFilters(effects, context), full);
  });
});

test('调色预设仅保存曲线、HSL 与色轮，拒绝同名、路径、异常色值及越界参数', () => {
  const source = {
    colorGrade: redShift,
    midtones: '#8F92AA',
    look: 'custom',
    lut,
    exposure: 1,
    reverse: true,
  };
  const item = { name: '人像', values: presetValues(source) };
  const stored = JSON.stringify([item]);
  const [saved] = readPresets(stored);
  assert.deepEqual(saved, { name: '人像', values: { colorGrade: redShift, midtones: '#8F92AA' } });
  assert.deepEqual(readPresets(JSON.stringify(gradePresets)), gradePresets);
  assert.deepEqual(
    { ...source, highlights: '#FF0000', ...presetValues(saved.values) },
    { ...source, shadows: undefined, highlights: undefined }
  );
  for (const invalid of [
    [item, item],
    [{ ...item, name: ' ' }],
    [{ ...item, path: 'other.cube' }],
    ...[
      { lut },
      { shadows: 'red' },
      { midtones: '#FFFFFF,split' },
      { colorGrade: { hsl: { red: { saturation: 200 } } } },
    ].map((values) => [{ name: '预设', values }]),
  ])
    assert.throws(() => readPresets(JSON.stringify(invalid)));
});

test('单独启用高级调色时，缩放预览与原尺寸成片都先把黑色反转为红色再转为绿色', () => {
  withWork((work) => {
    const path = join(work, 'black.ppm');
    writeFileSync(path, Buffer.concat([Buffer.from('P6\n128 64\n255\n'), Buffer.alloc(128 * 64 * 3)]));
    const clip = {
      id: 'c',
      track: 'v',
      asset: 'source',
      in: 0,
      start: 0,
      duration: 9,
      fade_in: 0,
      fade_out: 0,
      volume_db: 0,
      effects: { colorGrade: { curves: { red: inverse }, ...redShift } },
    };
    const timeline = {
      version: 1,
      width: 128,
      height: 64,
      fps: 30,
      tracks: [{ id: 'v', kind: 'video', muted: false, hidden: false }],
      clips: [clip],
    };
    const job = { timeline, assets: { source: { kind: 'image', path } } };
    const map = createTimeMap(undefined, clip.duration / timeline.fps);
    const config = { cwd: work, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] };
    for (const preview of [true, false]) {
      const output = join(work, preview ? 'preview.mp4' : 'final.mp4');
      const command = makeRender(job, new Map(), map, clip.duration, {
        work,
        preview,
        maxSide: 64,
        videoOnly: true,
      });
      execFileSync(ffmpeg, command(0, output), config);
      const frames = execFileSync(
        ffmpeg,
        ['-v', 'error', '-i', output, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
        config
      );
      const stride = (preview ? 64 * 32 : 128 * 64) * 3;
      assert.equal(frames.length, clip.duration * stride);
      for (let offset = 0; offset < frames.length; offset += stride) {
        assert.ok(frames[offset] < 5 && frames[offset + 1] > 245 && frames[offset + 2] < 5);
      }
    }
  });
});

test('调色分组复制后能保存、读回和重置，工程拒绝无效控制点', () => {
  const colorGrade = { curves: { blue: inverse }, ...redShift };
  const copy = structuredClone(groupValues('grade', { colorGrade, shadows: '#8080FF', mask: 'round' }));
  const effects = mergeEffects({ lut, scale: 110 }, copy);
  assert.deepEqual(effects, { colorGrade, shadows: '#8080FF', scale: 110 });
  assert.notEqual(effects.colorGrade.curves.blue, inverse);
  const timeline = emptyTimeline();
  timeline.clips.push({
    id: 'grade',
    track: 'v1',
    asset: 'sample',
    in: 0,
    start: 0,
    duration: 10,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
    effects,
  });
  const restored = readTimeline(JSON.parse(JSON.stringify(timeline))).clips[0].effects;
  assert.deepEqual(restored, effects);
  assert.deepEqual(mergeEffects(restored, groupValues('grade')), { scale: 110 });
  effects.colorGrade.curves.blue[0].x = -1;
  assert.throws(() => readTimeline(timeline), /曲线/);
});
