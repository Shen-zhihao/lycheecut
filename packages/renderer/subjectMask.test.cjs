// 用合成素材逐帧验证主体蒙版的校验、源帧映射与透明合成。
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { compositionGraph, makeRender } = require('./clipRender.cjs');
const { runTimeline } = require('./timeline-run.cjs');
const { reverseMedia } = require('./reverseMedia.cjs');
const { encodeSubjectFrame } = require('./runtime/subjectMask.js');
const { timelineProjection, validateTimeline } = require('./timeline.cjs');

const clip = {
  id: 'one',
  track: 'v1',
  asset: 'source',
  start: 0,
  in: 0,
  duration: 2,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const timeline = {
  version: 1,
  width: 32,
  height: 32,
  fps: 30,
  tracks: [{ id: 'v1', kind: 'video' }],
  clips: [clip],
};
const assets = { source: { kind: 'video', duration: 2 } };
function frame(value) {
  const bytes = new Uint8Array(16 * 16);
  if (typeof value === 'function') {
    for (let i = 0; i < bytes.length; i++) bytes[i] = value(i % 16, Math.floor(i / 16));
  } else bytes.fill(value);
  return encodeSubjectFrame(bytes);
}
const half = frame((x) => (x < 8 ? 255 : 0));
const mask = {
  version: 1,
  width: 16,
  height: 16,
  start: 0,
  frames: [half, half],
  feather: 0,
  inverted: false,
  mode: 'cutout',
};
function masked(subjectMask = mask, effects = {}, range = {}) {
  return { ...timeline, clips: [{ ...clip, ...range, effects: { subjectMask, ...effects } }] };
}

test('时间线拒绝缺帧、无效编码、额外路径及不能覆盖素材区间的主体蒙版', () => {
  assert.equal(validateTimeline(timeline, assets), 2);
  assert.equal(validateTimeline(masked(mask, {}, { duration: 8, sourceDuration: 2 }), assets), 8);
  for (const change of [{ frames: [] }, { frames: [half, '!'] }, { path: 'extra.gray' }, { start: 1 }]) {
    assert.throws(() => validateTimeline(masked({ ...mask, ...change }), assets), /主体|蒙版/);
  }
  assert.throws(() => validateTimeline(masked(mask, {}, { sourceDuration: 3 }), assets), /主体|蒙版/);
  assert.throws(() => validateTimeline(masked(), {}), /关联/);
});

test('按工程帧率限制分析长度，24 fps 接受 288 帧、拒绝 289 帧', () => {
  const at24 = (count) => ({ ...masked({ ...mask, frames: Array(count).fill(half) }), fps: 24 });
  assert.equal(validateTimeline(at24(288), assets), 2);
  assert.throws(() => validateTimeline(at24(289), assets), /主体|蒙版/);
});

for (const kind of ['audio', 'image', 'adjustment']) {
  test('主体蒙版不能用于 ' + kind, () => {
    const draft = masked();
    const sources = structuredClone(assets);
    if (kind === 'adjustment') {
      draft.adjustments = [{ start: 0, duration: 2, effects: draft.clips[0].effects }];
      draft.clips = [clip];
    } else {
      sources.source.kind = kind;
      if (kind === 'audio') draft.tracks = [{ id: 'v1', kind }];
    }
    assert.throws(() => validateTimeline(draft, sources), /主体|蒙版/);
  });
}

function fixture(context, { width = 32, height = 32, alpha = 255, stripes = false } = {}) {
  const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'subject-render-'));
  context.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const run = (args, input) =>
    execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args], {
      cwd: work,
      input,
      stdio: 'pipe',
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
    });
  const file = path.join(work, 'source.mkv');
  const pixels = Buffer.alloc(width * height * 4 * 12);
  for (let i = 0; i < pixels.length / 4; i++) {
    const value = stripes ? (i % 2) * 255 : 240;
    pixels.set([value, stripes ? value : 32, stripes ? value : 16, alpha], i * 4);
  }
  run(
    [
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      width + 'x' + height,
      '-framerate',
      '30',
      '-i',
      'pipe:0',
      '-c:v',
      'ffv1',
      '-pix_fmt',
      'bgra',
      file,
    ],
    pixels
  );
  const sources = { source: { kind: 'video', path: file, duration: 12 / 30, has_audio: false } };
  const probes = new Map([['source', [{ codec_type: 'video', width, height }]]]);
  function render(canvas, { video = { alpha: true }, prepared } = {}) {
    const { map, total } = timelineProjection(canvas, sources);
    const { inputs, graph } = compositionGraph({ timeline: canvas, assets: sources }, probes, map, total, {
      work,
      prepared,
      videoOnly: true,
      video: { width: canvas.width, height: canvas.height, fps: canvas.fps, ...video },
    });
    const raw = run([
      ...inputs,
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[video]',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    assert.equal(raw.length, total * canvas.width * canvas.height * 4);
    return (n, x = 16, y = 16) => {
      const offset = ((n * canvas.height + y) * canvas.width + x) * 4;
      return [...raw.subarray(offset, offset + 4)];
    };
  }
  return { work, run, render, sources, probes };
}

test('八位灰度乘原始透明度，反选不复活源透明度，opaque 只解释一次', (context) => {
  const { render } = fixture(context, { alpha: 128 });
  const selected = { ...mask, frames: [frame(64), frame(192)] };
  const normal = render(masked(selected));
  assert.deepEqual([normal(0)[3], normal(1)[3]], [32, 96]);
  const inverse = render(masked({ ...selected, inverted: true }));
  assert.ok(Math.abs(inverse(0)[3] - 96) <= 1 && Math.abs(inverse(1)[3] - 32) <= 1);
  const opaque = render(masked(selected, { alphaMode: 'opaque' }));
  assert.deepEqual([opaque(0)[3], opaque(1)[3]], [64, 192]);
});

test('智能画幅在原片坐标跟随、硬切、反向取帧，已存蒙版随画面一起裁切', (context) => {
  const { render } = fixture(context, { width: 64, height: 32 });
  const track = {
    points: [
      { frame: 2, x: 0.25, y: 0.5 },
      { frame: 4, x: 0.75, y: 0.5, cut: true },
    ],
  };
  const subject = { ...mask, start: 2, frames: [half, half, half, half] };
  const draft = (reverse) => masked(subject, { reframe: track, reverse }, { in: 2, duration: 4 });
  for (const reverse of [false, true]) {
    const pixels = render(draft(reverse));
    assert.deepEqual(
      [0, 1, 2, 3].map((frame) => pixels(frame)[3]),
      reverse ? [0, 0, 255, 255] : [255, 255, 0, 0]
    );
  }
  const bad = draft(false);
  bad.clips[0].effects.reframe = { points: [{ frame: 2, x: '0.3', y: 0 }] };
  assert.throws(() => validateTimeline(bad, assets));
});

const timedMask = { ...mask, start: 2, frames: [16, 48, 96, 144, 192, 240].map(frame) };
const range = { in: 3, sourceDuration: 4, duration: 4 };

test('先截取源帧区间再倒放、定格或变速，不使用时间线起点作为入点', (context) => {
  const { render } = fixture(context);
  const samples = (effects, duration) => {
    const picture = render(masked(timedMask, effects, { ...range, start: 1, duration }));
    return Array.from({ length: duration + 1 }, (_, n) => picture(n)[3]);
  };
  assert.deepEqual(samples({}, 4), [0, 48, 96, 144, 192]);
  assert.deepEqual(samples({ reverse: true }, 4), [0, 192, 144, 96, 48]);
  assert.deepEqual(samples({ freeze: 2 }, 4), [0, 144, 144, 144, 144]);
  assert.deepEqual(samples({}, 2), [0, 48, 144]);
  assert.deepEqual(samples({ reverse: true }, 8), [0, 192, 192, 144, 144, 96, 96, 48, 48]);
});

test('分块倒放只反转所用的灰度帧，与直接倒放保持一致', async (context) => {
  const { work, render, sources } = fixture(context);
  const canvas = masked(timedMask, { reverse: true }, range);
  // 只把分块预算设成每次容纳两帧，实际视频仍是隔离生成的小尺寸样片。
  const large = new Map([['source', [{ codec_type: 'video', width: 5120, height: 5120 }]]]);
  const prepared = await reverseMedia(
    { timeline: canvas, assets: sources },
    large,
    work,
    AbortSignal.timeout(10000)
  );
  assert.ok(prepared.has(clip.id));
  const picture = render(canvas, { prepared });
  assert.deepEqual(
    [0, 1, 2, 3].map((n) => picture(n)[3]),
    [192, 144, 96, 48]
  );
});

test('源空间的蒙版随适应、填充裁切和缩小一起变化', (context) => {
  const { render } = fixture(context, { width: 64, height: 32 });
  const band = frame((x, y) => (x < 8 && y < 8 ? 255 : 0));
  const quadrant = { ...mask, frames: [band, band] };
  const contain = render(masked(quadrant, { fit: 'contain', alphaMode: 'opaque' }));
  assert.deepEqual(
    [4, 10, 21].map((y) => contain(0, 6, y)[3]),
    [0, 255, 0]
  );
  const cover = render(masked(quadrant, { fit: 'cover', x: 100 }));
  assert.equal(cover(0, 8, 6)[3], 0);
  const shrunk = render(masked(mask, { scale: 50 }));
  assert.deepEqual(
    [2, 10, 22].map((x) => shrunk(1, x, 16)[3]),
    [0, 255, 0]
  );
});

test('主体与反选背景模糊只混合选中区域的 RGB，保留原透明度', (context) => {
  const { render } = fixture(context, { stripes: true, alpha: 128 });
  for (const inverted of [false, true]) {
    const picture = render(masked({ ...mask, mode: 'blur', inverted }));
    const blurred = picture(1, inverted ? 24 : 8);
    const sharp = picture(1, inverted ? 8 : 24);
    assert.ok(blurred[0] > 75 && blurred[0] < 180, String(blurred));
    assert.deepEqual(sharp, [0, 0, 0, 128]);
    assert.equal(blurred[3], 128);
  }
});

test('羽化扩展边缘的半透明区域，反选只改变蒙版', (context) => {
  const { render } = fixture(context);
  const soft = render(masked({ ...mask, feather: 100 }));
  const inverted = render(masked({ ...mask, feather: 100, inverted: true }));
  assert.ok(soft(0, 13)[3] > 128 && soft(0, 13)[3] < 250);
  assert.ok(soft(0, 18)[3] > 5 && soft(0, 18)[3] < 128);
  assert.ok(Math.abs(soft(0, 18)[3] + inverted(0, 18)[3] - 255) <= 1);
});

test('重读工程后普通成片、预览、网格和黑白遮罩使用同一份逐帧透明度', (context) => {
  const { work, run, sources, probes } = fixture(context);
  const saved = JSON.stringify(masked({ ...mask, frames: [half, frame(128)] }));
  const renders = ['export', 'preview', 'matte', 'grid'].map((view) => {
    const canvas = JSON.parse(saved);
    const job = {
      timeline: canvas,
      assets: sources,
      previewSettings: { alphaView: ['matte', 'grid'].includes(view) ? view : undefined },
    };
    const { map, total } = timelineProjection(canvas, sources);
    return makeRender(job, probes, map, total, { work, preview: view !== 'export', videoOnly: true });
  });
  for (const [index, render] of renders.entries()) {
    const result = path.join(work, 'view-' + index + '.mp4');
    run(render(0, result));
    const pixels = run(['-xerror', '-i', result, '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
    assert.equal(pixels.length, 2 * 32 * 32 * 3);
    const red = (n, x) => pixels[((n * 32 + 16) * 32 + x) * 3];
    assert.ok(red(0, 4) > 220);
    if (index === 3) {
      assert.ok(red(0, 26) > 50 && red(0, 26) < 120);
      assert.ok(red(1, 4) > 140 && red(1, 4) < 190);
    } else {
      assert.ok(red(0, 26) < 12);
      assert.ok(Math.abs(red(1, 4) - (index === 2 ? 128 : 120)) < 10);
    }
  }
});

test('ProRes 4444 真实导出保留孔洞、多个主体和半透明边缘，仍核验源文件', async (context) => {
  const { work, run, sources } = fixture(context);
  const detail = frame((x, y) => {
    if (x >= 3 && x <= 5 && y >= 6 && y <= 10) return 0;
    if (x < 7 || x >= 12) return 255;
    return x === 9 ? 96 : 0;
  });
  const profile = {
    kind: 'video',
    codec: 'prores4444',
    container: 'mov',
    audio: 'none',
    fps: 30,
    encoder: 'cpu',
  };
  const file = path.join(work, 'transparent.mov');
  const job = {
    kind: 'timeline',
    timeline: masked({ ...mask, frames: [detail, frame(128)] }),
    assets: sources,
    editing: {},
    subtitles: false,
    delivery: { width: 32, height: 32, x: 0.5, y: 0.5, start: 0, end: 2, profile },
    output: { path: file },
  };
  const render = () =>
    runTimeline(JSON.parse(JSON.stringify(job)), {
      workDir: work,
      preview: false,
      signal: AbortSignal.timeout(15000),
      emit() {},
    });
  sources.source.sha256 = '0'.repeat(64);
  await assert.rejects(render(), /素材/);
  assert.ok(!fs.existsSync(file));
  sources.source.sha256 = createHash('sha256').update(fs.readFileSync(sources.source.path)).digest('hex');
  await render();
  const raw = run(['-xerror', '-i', file, '-an', '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1']);
  assert.equal(raw.length, 2 * 32 * 32 * 4);
  const alpha = (n, x) => raw[((n * 32 + 16) * 32 + x) * 4 + 3];
  assert.deepEqual(
    [2, 8, 16, 28].map((x) => alpha(0, x)),
    [255, 0, 0, 255]
  );
  assert.ok(Math.abs(alpha(0, 19) - 72) < 4);
  assert.ok(Math.abs(alpha(1, 8) - 128) < 4);
  assert.ok(
    !fs.readdirSync(work).some((name) => name.startsWith('.lycheecut-export-') || name.endsWith('.gray'))
  );
});

test('缩放、旋转、源预乘和透明度叠加后仍能保留主体边界', (context) => {
  const { render } = fixture(context, { alpha: 128 });
  const zoom = render(masked(mask, { scale: 125, opacity: 50, alphaMode: 'premultiplied' }));
  assert.equal(zoom(0, 26)[3], 0);
  assert.ok(Math.abs(zoom(0, 6)[3] - 64) <= 1);
  assert.ok(Math.abs(zoom(0, 6)[1] - 64) <= 2);
  const rotate = render(masked(mask, { rotation: 180 }));
  assert.deepEqual(
    [6, 26].map((x) => rotate(0, x)[3]),
    [0, 128]
  );
});

test('隐藏轨道、禁用效果与纯混音不展开灰度文件', (context) => {
  const { work, render, sources, probes } = fixture(context);
  const original = fs.readdirSync(work);
  const hidden = { ...masked(), tracks: [{ ...timeline.tracks[0], hidden: true }] };
  assert.equal(render(hidden)(0, 26)[3], 0);
  assert.equal(render(masked(mask, { disabled: true }))(0, 26)[3], 255);
  const canvas = masked();
  const { map, total } = timelineProjection(canvas, sources);
  compositionGraph({ timeline: canvas, assets: sources }, probes, map, total, { work });
  assert.deepEqual(fs.readdirSync(work), original);
});

test('逐帧灰度输入不占用原声、后续片段和图片图层的流编号', (context) => {
  const { work, run, sources, probes } = fixture(context);
  const movie = path.join(work, 'with-audio.mp4');
  run([
    '-i',
    sources.source.path,
    '-f',
    'lavfi',
    '-i',
    'sine=f=500:r=48000:d=0.4',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    movie,
  ]);
  const logo = path.join(work, 'logo.png');
  run(['-f', 'lavfi', '-i', 'color=blue:s=16x16', '-frames:v', '1', '-update', '1', logo]);
  sources.sound = { kind: 'video', path: movie, has_audio: true, duration: 0.4 };
  sources.logo = { kind: 'image', path: logo };
  probes.set('sound', [{ codec_type: 'video', width: 32, height: 32 }, { codec_type: 'audio' }]);
  const canvas = masked({ ...mask, frames: Array(6).fill(half) }, {}, { asset: 'sound', duration: 6 });
  canvas.clips.push({ ...clip, id: 'two', start: 6, effects: { subjectMask: { ...mask, inverted: true } } });
  canvas.graphics = [
    {
      id: 'logo',
      kind: 'image',
      asset: 'logo',
      start: 7,
      duration: 1,
      x: 50,
      y: 50,
      width: 50,
      height: 50,
      opacity: 100,
    },
  ];
  const { map, total } = timelineProjection(canvas, sources);
  const render = makeRender({ timeline: canvas, assets: sources }, probes, map, total, { work });
  const result = path.join(work, 'layers.mp4');
  run(render(0, result));
  const pixels = run(['-i', result, '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  const pixel = (n, x, channel = 0) => pixels[((n * 32 + 16) * 32 + x) * 3 + channel];
  assert.equal(pixels.length, 8 * 32 * 32 * 3);
  assert.ok(pixel(2, 4) > 200 && pixel(2, 28) < 15);
  assert.ok(pixel(6, 4) < 15 && pixel(6, 28) > 200);
  assert.ok(pixel(7, 16, 2) > 210 && pixel(7, 16) < 25);
  const audio = run(['-i', result, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1']);
  assert.ok(
    new Int16Array(audio.buffer, audio.byteOffset, audio.length / 2)
      .slice(1600, 6400)
      .some((sample) => sample > 500)
  );
});

test('全范围输入经主体合成后按视频范围交付，白色主体和黑底没有剪裁或偏灰', async (context) => {
  const { work, run } = fixture(context);
  const source = path.join(work, 'full.mp4');
  run([
    '-f',
    'lavfi',
    '-i',
    'color=c=white:s=128x128:r=30:d=0.2',
    '-vf',
    'scale=in_range=tv:out_range=pc,format=yuv420p',
    '-color_range',
    'pc',
    '-c:v',
    'libx264',
    source,
  ]);
  const movie = path.join(work, 'program.mp4');
  const profile = { kind: 'video', codec: 'h264', container: 'mp4', fps: 30, encoder: 'cpu', audio: 'none' };
  const job = {
    kind: 'timeline',
    timeline: { ...masked(), width: 128, height: 128 },
    assets: { source: { kind: 'video', path: source } },
    editing: {},
    subtitles: false,
    delivery: { width: 128, height: 128, x: 0.5, y: 0.5, start: 0, end: 2, profile },
    output: { path: movie },
  };
  await runTimeline(job, { workDir: work, signal: AbortSignal.timeout(15000), preview: false, emit() {} });
  const pixels = run(['-i', movie, '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']);
  assert.ok(Math.abs(pixels[64 * 128 + 15] - 235) <= 3);
  assert.ok(Math.abs(pixels[64 * 128 + 112] - 16) <= 3);
  const ordinary = path.join(work, 'verified.mp4');
  let receipt;
  await runTimeline(
    {
      timeline: job.timeline,
      assets: job.assets,
      editing: {},
      output: { path: ordinary },
      subtitles: false,
      preferFfmpeg: true,
      verifyMovie: true,
    },
    {
      workDir: work,
      signal: AbortSignal.timeout(15000),
      preview: false,
      emit(type, value) {
        if (type === 'result') receipt = value;
      },
    }
  );
  assert.equal(receipt.verifiedFrames, 2);
  const normal = run(['-i', ordinary, '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']);
  assert.ok(Math.abs(normal[64 * 128 + 15] - 235) <= 3 && Math.abs(normal[64 * 128 + 112] - 16) <= 3);
});

test('不提供工作目录时不能把工程内的蒙版写到当前目录', (context) => {
  const { sources, probes } = fixture(context);
  const canvas = masked();
  const { map, total } = timelineProjection(canvas, sources);
  for (const work of [undefined, '']) {
    assert.throws(
      () => makeRender({ timeline: canvas, assets: sources }, probes, map, total, { work }),
      /工作目录/
    );
  }
});

test('单帧同尺寸蒙版逐像素保留全部 256 个灰阶，透明源像素始终透明', (context) => {
  const ramp = frame((x, y) => 16 * y + x);
  const canvas = { ...masked({ ...mask, frames: [ramp] }, {}, { duration: 1 }), width: 16, height: 16 };
  const opaque = fixture(context, { width: 16, height: 16 }).render(canvas);
  const transparent = fixture(context, { width: 16, height: 16, alpha: 0 }).render(canvas);
  for (let i = 0; i < 256; i++) {
    const x = i % 16,
      y = Math.floor(i / 16);
    assert.equal(opaque(0, x, y)[3], i);
    assert.equal(transparent(0, x, y)[3], 0);
  }
});
