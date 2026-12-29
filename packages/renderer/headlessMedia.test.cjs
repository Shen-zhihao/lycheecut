// 仅用隔离生成的色块、正弦和字幕运行无界面媒体工作进程，不连接桌面或 MCP 服务。
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { shared } = require('./headlessCore.cjs');
const { transcriptSource } = shared('multitrack');
const { runTimeline } = require('./timeline-run.cjs');
const { timelineBackend, compositionGraph, makeRender } = require('./clipRender.cjs');
const { timelineProjection } = require('./timeline.cjs');
const { normalizeEditing } = require('./runtime/editing.js');
const { snapshotPreviewSources, createPreviewSession } = require('./previewProxy.cjs');
const { timelineCacheSpec } = require('./timeline-cache.cjs');
const { mltRuntime, toolIdentity } = require('./media-encoding.cjs');

const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
const ffprobe = process.env.LIKEAI_FFPROBE || 'ffprobe';
const track = { id: 'v1', kind: 'video', name: '主画面', muted: false, hidden: false };
const clip = {
  id: 'one',
  track: 'v1',
  asset: 'red',
  start: 0,
  in: 0,
  duration: 30,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const timeline = { version: 1, width: 192, height: 128, fps: 30, tracks: [track], clips: [clip] };
const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function setup(context) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cc-headless-media-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: root,
    XDG_CACHE_HOME: root,
    LIKEAI_MLT_ROOT: path.join(root, 'absent'),
    LIKEAI_FFMPEG: ffmpeg,
    LIKEAI_FFPROBE: ffprobe,
    LIKEAI_MEDIA_CACHE_DIR: path.join(root, 'cache'),
    LIKEAI_MEDIA_HARDWARE: 'off',
  };
  const run = (args) =>
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...args], {
      cwd: root,
      env,
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
    });
  function asset(color, frequency, { videoDelay = 0, soundDelay = 0, quiet = 0 } = {}) {
    const file = path.join(root, color + '.mp4');
    run([
      '-itsoffset',
      String(videoDelay),
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=192x128:r=24:d=2`,
      '-itsoffset',
      String(soundDelay),
      '-f',
      'lavfi',
      '-i',
      `aevalsrc='0.15*sin(2*PI*${frequency}*t)*gte(t,${quiet})':s=48000:d=2:channel_layout=mono`,
      '-fps_mode',
      'passthrough',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      file,
    ]);
    const sha256 = digest(file);
    return { path: file, sha256, asset_id: sha256 + '.mp4', kind: 'video', duration: 2, has_audio: true };
  }
  let serial = 0;
  function worker(action, source, args = {}) {
    const work = path.join(root, 'worker-' + ++serial);
    fs.mkdirSync(work);
    const output = execFileSync(process.execPath, [path.join(__dirname, 'headlessEdit.cjs')], {
      input: JSON.stringify({ action, source, args }),
      encoding: 'utf8',
      cwd: work,
      env: { ...env, LIKEAI_WORK_DIR: work },
      timeout: 30000,
    });
    return { file: path.join(work, 'movie.mp4'), receipt: JSON.parse(output) };
  }
  function decode(result, frames) {
    const { file, receipt } = result;
    assert.equal(receipt.error, undefined);
    assert.equal(receipt.fullDecode, true);
    assert.equal(receipt.digest, digest(file));
    assert.equal(receipt.frames, frames);
    const pictures = run([
      '-xerror',
      '-i',
      file,
      '-an',
      '-vf',
      'scale=1:1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    assert.equal(pictures.length, frames * 3);
    const pcm = run(['-xerror', '-i', file, '-vn', '-ar', '48000', '-ac', '1', '-f', 's16le', 'pipe:1']);
    assert.equal(pcm.length, receipt.audioSamples * 2);
    assert.ok(Math.abs(receipt.audioSamples - frames * 1600) <= 1920);
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
    const tone = (frame) => {
      const start = frame * 1600;
      let rising = 0;
      for (let i = start; i < start + 3200; i++) if (samples[i] < 0 && samples[i + 1] >= 0) rising++;
      return rising * 15;
    };
    return { pictures, samples, tone };
  }
  return { root, env, run, asset, worker, decode };
}

test('缺少 MLT 的普通工程可预览、导出和重新解码，篡改文件后复核失败', (context) => {
  const { root, worker, asset, decode } = setup(context);
  const source = { timeline, assets: { red: asset('red', 450) }, editing: {}, subtitles: false };
  for (const action of ['render_preview', 'request_export']) {
    const output = worker(action, source);
    const { tone, pictures } = decode(output, 30);
    assert.ok(pictures[15 * 3] > 200 && Math.abs(tone(8) - 450) < 25);
    assert.equal(output.receipt.subtitles, false);
    const proof = { movie: output.file, digest: output.receipt.digest };
    assert.equal(worker('verify_export', source, proof).receipt.fullDecode, true);
    fs.appendFileSync(output.file, 'changed');
    assert.ok(worker('verify_export', source, proof).receipt.error);
  }
  assert.equal(
    fs.readdirSync(path.join(root, 'cache')).filter((name) => name.startsWith('entry-')).length,
    1
  );
});

test('跨集画面切口与提前四帧的独立音轨分开核对，审片仍覆盖全部有声帧', (context) => {
  const { worker, asset, decode } = setup(context);
  const clips = [clip, { ...clip, id: 'two', start: 30, in: 15, asset: 'blue' }];
  const source = {
    timeline: {
      ...timeline,
      tracks: [
        { ...track, muted: true },
        { ...track, id: 'sound', hidden: true },
      ],
      clips: [
        ...clips,
        { ...clip, id: 'a', track: 'sound', duration: 26 },
        { ...clips[1], id: 'b', track: 'sound', start: 26, in: 11, duration: 34 },
      ],
    },
    assets: { red: asset('red', 450), blue: asset('blue', 900) },
    editing: {},
    subtitles: false,
  };
  const output = worker('render_preview', source);
  const { tone, pictures } = decode(output, 60);
  assert.ok(pictures[29 * 3] > 200 && pictures[30 * 3 + 2] > 200);
  assert.ok(Math.abs(tone(22) - 450) < 25 && Math.abs(tone(27) - 900) < 25);
  const review = worker(
    'review_montage',
    {
      media: { path: output.file, sha256: output.receipt.digest, has_audio: true, kind: 'video' },
    },
    { startFrame: 0, endFrame: 60, width: 192, height: 128, cuts: [26, 30] }
  ).receipt;
  assert.equal(review.items[0].videoFrames, 60);
  assert.ok(review.items[0].audioFrames >= 59);
  assert.deepEqual(
    review.items.filter((item) => item.section === 'cut' && item.complete).map((item) => item.at),
    [26, 30]
  );
});

test('连续拼接按画面首帧计时，保留后起的原声及后续片段的实际入点', (context) => {
  const { worker, asset, decode } = setup(context);
  const source = {
    timeline: { ...timeline, clips: [clip, { ...clip, id: 'second', start: 30, in: 10, asset: 'green' }] },
    assets: { red: asset('red', 450, { soundDelay: 0.25 }), green: asset('green', 750) },
    subtitles: false,
    editing: {},
  };
  const { samples, tone, pictures } = decode(worker('request_export', source), 60);
  const first = samples.findIndex((sample) => Math.abs(sample) > 800) / 48000;
  assert.ok(Math.abs(first - 0.25) < 0.003, '实际起声秒数 ' + first);
  assert.ok(Math.abs(tone(15) - 450) < 25 && Math.abs(tone(39) - 750) < 25);
  assert.ok(pictures[29 * 3] > 200 && pictures[30 * 3 + 1] > 90);
});

test('视频轨晚于容器起点时，片段入点从首个画面开始，原声同步裁切', (context) => {
  const { worker, asset, decode } = setup(context);
  const source = {
    timeline: { ...timeline, clips: [{ ...clip, in: 3 }] },
    assets: { red: asset('red', 450, { videoDelay: 0.25, quiet: 0.6 }) },
    subtitles: false,
    editing: {},
  };
  const { samples } = decode(worker('request_export', source), 30);
  const first = samples.findIndex((sample) => Math.abs(sample) > 800) / 48000;
  assert.ok(Math.abs(first - (0.6 - 0.25 - 0.1)) < 0.003, '裁切后实际起声秒数 ' + first);
});

test('有字幕必须真实烧录，缺少 ASS 时在写入缓存或成片前拒绝', async (context) => {
  const { root, env, asset, run, worker, decode } = setup(context);
  const canvas = { ...timeline, clips: [{ ...clip, asset: 'black' }] };
  const assets = { black: asset('black', 600) };
  canvas.transcriptSource = transcriptSource(canvas, assets);
  const source = {
    timeline: canvas,
    assets,
    subtitles: true,
    editing: {
      captions: [{ id: 'line', start: 0.2, end: 0.8, text: '字幕' }],
      caption_style: { font_size: 38, x: 50, y: 50 },
    },
  };
  if (!/\bass\s+V->V/.test(run(['-hide_banner', '-filters']).toString())) {
    const work = path.join(root, 'blocked');
    const output = path.join(work, 'movie.mp4');
    await assert.rejects(
      runTimeline(
        { ...source, verifyMovie: true, output: { path: output } },
        { preview: false, signal: AbortSignal.timeout(5000), workDir: work, emit() {} }
      ),
      { code: 'not_ready' }
    );
    assert.ok(!fs.existsSync(output) && !fs.existsSync(env.LIKEAI_MEDIA_CACHE_DIR));
    const failed = worker('request_export', source);
    assert.ok(
      failed.receipt.error && !fs.existsSync(failed.file) && !fs.existsSync(env.LIKEAI_MEDIA_CACHE_DIR)
    );
    context.diagnostic('当前 FFmpeg 无 ASS，已确认前置拒绝');
    return;
  }
  const output = worker('request_export', source);
  const { tone } = decode(output, 30);
  assert.ok(output.receipt.subtitles && Math.abs(tone(10) - 600) < 25);
  const raw = run(['-i', output.file, '-an', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1']);
  const visible = (frame) =>
    raw.subarray(frame * 192 * 128, (frame + 1) * 192 * 128).some((value) => value > 175);
  assert.deepEqual([5, 6, 23, 24].map(visible), [false, true, true, false]);
  context.diagnostic('当前 FFmpeg 支持 ASS，已检查字幕起止帧像素');
});

test('MLT 可执行时普通时间线仍优先使用它，特效路径的工具与缓存身份分开', async (context) => {
  const { root } = setup(context);
  const previous = process.env.LIKEAI_MLT_ROOT;
  context.after(() => {
    if (previous === undefined) delete process.env.LIKEAI_MLT_ROOT;
    else process.env.LIKEAI_MLT_ROOT = previous;
  });
  process.env.LIKEAI_MLT_ROOT = root;
  const job = { timeline, assets: {}, editing: {} };
  const signal = AbortSignal.timeout(5000);
  assert.throws(() => mltRuntime(), /MLT/);
  const ff = timelineBackend(timeline);
  assert.equal(ff.tool, 'ffmpeg');
  // 仅验证选择与缓存标识，不把测试路径执行为 MLT。
  fs.symlinkSync(process.execPath, path.join(root, 'melt'));
  assert.equal(timelineBackend(timeline).tool, 'mlt');
  assert.equal(timelineBackend({ ...timeline, graphics: [redPlate] }).tool, 'ffmpeg');
  assert.equal(timelineBackend({ ...timeline, graphics: [] }).tool, 'mlt');
  assert.equal(timelineBackend({ ...timeline, master: { gainDb: -3 } }).tool, 'ffmpeg');
  const selected = (await timelineCacheSpec(job, { duration: 1 }, root, signal, undefined, ff)).identity;
  const normal = (await timelineCacheSpec(job, { duration: 1 }, root, signal)).identity;
  assert.equal(selected.tool, toolIdentity(ff.exe));
  assert.notEqual(selected.purpose, normal.purpose);
});

const graphicBox = { id: 'plate', start: 3, duration: 7, x: 50, y: 50, width: 50, height: 50, opacity: 100 };
const redPlate = { ...graphicBox, kind: 'shape', shape: 'rectangle', color: '#ff0000' };
const title = {
  ...graphicBox,
  kind: 'text',
  text: '荔剪',
  align: 'center',
  color: '#ffffff',
  fontSize: 15,
};

// 直接解码共享画面分支，避免有损编码的色度偏差掩盖透明度和单帧切点。
function graphicPixels(context, canvas, assets = {}, editing = {}, analysis = false) {
  const { root, run } = setup(context);
  const { total, map, fps } = timelineProjection(canvas, assets, editing, { analysis });
  const { inputs, graph } = compositionGraph({ timeline: canvas, assets }, new Map(), map, total, {
    work: root,
    videoOnly: true,
    video: { width: canvas.width, height: canvas.height, fps },
  });
  const raw = run([
    ...inputs,
    '-filter_complex',
    graph.join(';'),
    '-map',
    '[video]',
    '-an',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
  const frameSize = canvas.width * canvas.height * 3;
  assert.equal(raw.length, frameSize * total);
  const pixel = (frame, x, y) => {
    const offset = frame * frameSize + (y * canvas.width + x) * 3;
    return [...raw.subarray(offset, offset + 3)];
  };
  return { pixel, raw, frameSize, total, graph, root };
}

test('纯图文横竖屏按帧绘制矩形和椭圆，顶层透明度不改变底层调色', (context) => {
  for (const [width, height] of [
    [192, 128],
    [128, 192],
  ]) {
    const canvas = {
      ...timeline,
      width,
      height,
      clips: [],
      adjustments: [{ start: 0, duration: 12, effects: { look: 'mono' } }],
      graphics: [
        redPlate,
        { ...redPlate, id: 'top', shape: 'ellipse', start: 5, duration: 3, color: '#00ff00', opacity: 50 },
        { ...redPlate, id: 'off', color: '#0000ff', start: 0, duration: 12, disabled: true },
      ],
    };
    const { pixel, total } = graphicPixels(context, canvas);
    assert.equal(total, 12);
    const center = (frame) => pixel(frame, width / 2, height / 2);
    assert.deepEqual(
      [2, 3, 4, 8, 9, 10, 11].map((frame) => center(frame)[0] > 230),
      [false, true, true, true, true, false, false]
    );
    assert.ok(pixel(5, width / 4 + 3, height / 4 + 3)[0] > 230);
    assert.ok(pixel(5, width / 4 - 4, height / 2)[0] < 15);
    for (const frame of [5, 6, 7]) {
      const [red, green, blue] = center(frame);
      assert.ok(red > 110 && red < 145 && green > 110 && green < 145 && blue < 15, String(center(frame)));
    }
  }
});

test('图文图片只读取已绑定静图，保留透明区与自身透明度，准确覆盖一帧', (context) => {
  const { root, run } = setup(context);
  const image = path.join(root, "贴纸 '[%03d].png");
  run([
    '-f',
    'lavfi',
    '-i',
    'color=c=blue@0:s=48x32,format=rgba,drawbox=x=12:y=8:w=24:h=16:c=blue@0.5:t=fill:replace=1',
    '-frames:v',
    '1',
    '-update',
    '1',
    image,
  ]);
  const picture = { ...graphicBox, id: 'image', kind: 'image', asset: 'logo', start: 5, duration: 1 };
  const canvas = { ...timeline, clips: [], graphics: [redPlate, picture] };
  const { pixel } = graphicPixels(context, canvas, { logo: { kind: 'image', path: image } });
  assert.ok(pixel(4, 96, 64)[0] > 230 && pixel(6, 96, 64)[0] > 230);
  assert.ok(pixel(5, 55, 40)[0] > 230);
  const [red, green, blue] = pixel(5, 96, 64);
  assert.ok(red > 110 && red < 145 && green < 15 && blue > 110 && blue < 145);
  assert.throws(
    () => graphicPixels(context, canvas, { logo: { kind: 'image', path: 'relative.png' } }),
    /图文.*图片素材/
  );
});

test('图文文字只从工作目录按原文绘制，中文、换行和特殊字符不进入滤镜表达式', (context) => {
  const { run } = setup(context);
  const text = "荔剪%{n}\n[1]:',;";
  const canvas = {
    ...timeline,
    clips: [],
    graphics: [{ ...title, text, width: 100, height: 80, fontSize: 12, background: '#0000ff' }],
  };
  if (!run(['-hide_banner', '-filters']).toString().includes(' drawtext ')) {
    assert.throws(() => graphicPixels(context, canvas), { code: 'not_ready' });
    return;
  }
  const { raw, frameSize, graph, root, pixel } = graphicPixels(context, canvas);
  assert.ok(!graph.join(';').includes('荔剪'));
  assert.ok(!graph.join(';').includes(root));
  assert.ok(
    fs
      .readdirSync(root)
      .some((file) => file.endsWith('.txt') && fs.readFileSync(path.join(root, file), 'utf8') === text)
  );
  assert.ok(pixel(2, 8, 64)[2] < 12 && pixel(3, 8, 64)[2] > 230);
  const whiteRows = (from, to) =>
    raw
      .subarray(3 * frameSize + from * 192 * 3, 3 * frameSize + to * 192 * 3)
      .filter((value, index) => index % 3 === 0 && value > 150).length;
  assert.ok(whiteRows(35, 64) > 25 && whiteRows(64, 95) > 25);
  assert.throws(
    () => graphicPixels(context, { ...canvas, graphics: [{ ...title, text: '😀' }] }),
    /图文.*字体.*U\+1F600/
  );
});

test('图文升起与淡变使用元素局部帧，变速后按同一时钟投影首尾', (context) => {
  const canvas = {
    ...timeline,
    clips: [],
    graphics: [
      { ...redPlate, start: 4, duration: 16, height: 12.5, entrance: 'rise', exit: 'rise', motionFrames: 5 },
    ],
  };
  const { pixel } = graphicPixels(context, canvas);
  const row = (frame) => Array.from({ length: 128 }, (_, y) => pixel(frame, 96, y)[0]);
  const intensity = (frame) => Math.max(...row(frame));
  assert.ok(intensity(4) < 10 && intensity(19) < 10);
  assert.ok(intensity(6) > 105 && intensity(6) < 150 && intensity(8) > 235);
  assert.ok(intensity(15) > 235 && intensity(17) > 105 && intensity(17) < 150);
  const top = (frame) => row(frame).findIndex((red) => red > 45);
  assert.ok(top(6) > top(8) && top(17) < top(15));
  const accelerated = graphicPixels(
    context,
    { ...canvas, graphics: [{ ...redPlate, start: 6, duration: 14 }] },
    {},
    { automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } }
  );
  assert.equal(accelerated.total, 10);
  assert.deepEqual(
    [2, 3, 9].map((frame) => accelerated.pixel(frame, 96, 64)[0] > 230),
    [false, true, true]
  );
});

test('图文代理预览保留图片、分窗切换和局部缓存，修改原图后不复用', async (context) => {
  const { root, env, run } = setup(context);
  const previous = process.env.LIKEAI_MEDIA_CACHE_DIR;
  process.env.LIKEAI_MEDIA_CACHE_DIR = env.LIKEAI_MEDIA_CACHE_DIR;
  context.after(() => {
    if (previous === undefined) delete process.env.LIKEAI_MEDIA_CACHE_DIR;
    else process.env.LIKEAI_MEDIA_CACHE_DIR = previous;
  });
  const file = path.join(root, 'only.png');
  run(['-f', 'lavfi', '-i', 'color=blue:s=48x32', '-frames:v', '1', file]);
  const sticker = { ...graphicBox, kind: 'image', asset: 'logo', start: 92, duration: 20, id: 'image' };
  const job = {
    timeline: { ...timeline, clips: [], graphics: [{ ...redPlate, start: 0, duration: 180 }, sticker] },
    editing: normalizeEditing(),
    assets: { logo: { kind: 'image', path: file } },
  };
  const originals = snapshotPreviewSources(job);
  assert.ok(originals.has(file));
  const signal = AbortSignal.timeout(15000);
  function session(source) {
    const preview = createPreviewSession(source, new Map(), {
      settings: { proxy: true, maxSide: 360 },
      total: 180,
      work: root,
      signal,
      report() {},
      originals,
    });
    context.after(async () => {
      await preview.stop();
      preview.cleanup();
    });
    assert.ok(preview.windowed);
    return preview;
  }
  const first = session(job);
  const prepared = await first.prepare();
  assert.equal(prepared.job.assets.logo.path, file);
  assert.equal((await first.prerender(0, root, signal)).reused, false);
  assert.equal((await first.prerender(95, root, signal)).reused, false);
  assert.deepEqual(first.cacheStatus(0, 180).ranges, [
    { start: 0, end: 90 },
    { start: 90, end: 180 },
  ]);
  const moved = structuredClone(job);
  moved.timeline.graphics[1].x = 25;
  assert.deepEqual(session(moved).cacheStatus(0, 180).ranges, [{ start: 0, end: 90 }]);
  fs.appendFileSync(file, 'changed');
  assert.throws(() => first.checkSources(), { code: 'source_changed' });
  assert.deepEqual(first.cacheStatus(0, 180).ranges, [{ start: 0, end: 90 }]);
});

test('图文末帧晚于素材，预览代理索引不遗漏图片，缺失和错误类型给出明确错误', (context) => {
  const { root, run } = setup(context);
  const sticker = { ...graphicBox, kind: 'image', asset: 'image', start: 31, duration: 8 };
  const job = { timeline: { ...timeline, clips: [], graphics: [sticker] }, assets: {} };
  assert.throws(() => snapshotPreviewSources(job), /图文.*图片素材/);
  const file = path.join(root, 'still.png');
  job.assets.image = { kind: 'image', path: file };
  assert.throws(() => snapshotPreviewSources(job), /图文.*图片素材/);
  run(['-f', 'lavfi', '-i', 'color=blue:s=48x32', '-frames:v', '1', file]);
  job.assets.image.kind = 'video';
  assert.throws(() => snapshotPreviewSources(job), /图文.*图片素材/);
});

test('只保留图文即可生成没有影音轨道的画布，仍拒绝完全空白的工程', (context) => {
  const { pixel } = graphicPixels(context, { ...timeline, tracks: [], clips: [], graphics: [redPlate] });
  assert.ok(pixel(5, 96, 64)[0] > 230);
  assert.throws(() => graphicPixels(context, { ...timeline, tracks: [], clips: [], graphics: [] }));
});

test('预览图文文字缺少本机合成组件时及时报错，不能等到请求播放才断流', (context) => {
  const { root } = setup(context);
  const previous = process.env.LIKEAI_FFMPEG;
  process.env.LIKEAI_FFMPEG = path.join(root, 'no-renderer');
  try {
    assert.throws(
      () =>
        createPreviewSession(
          {
            timeline: { ...timeline, clips: [], graphics: [title] },
            assets: {},
            editing: normalizeEditing(),
          },
          new Map(),
          {
            settings: { proxy: false, maxSide: 360 },
            total: 10,
            work: root,
            signal: AbortSignal.timeout(1000),
            report() {},
            originals: new Map(),
          }
        ),
      { code: 'not_ready' }
    );
  } finally {
    if (previous === undefined) delete process.env.LIKEAI_FFMPEG;
    else process.env.LIKEAI_FFMPEG = previous;
  }
});

test('首帧纯图文经分析降帧或全局快放后仍保留一帧', (context) => {
  const canvas = { ...timeline, clips: [], fps: 60, graphics: [{ ...redPlate, start: 0, duration: 1 }] };
  for (const result of [
    graphicPixels(context, canvas, {}, {}, true),
    graphicPixels(
      context,
      canvas,
      {},
      { automation: { version: 1, points: [{ at: 0, speed: 4, gain: 1 }] } }
    ),
  ]) {
    assert.equal(result.total, 1);
    assert.ok(result.pixel(0, 96, 64)[0] > 230);
  }
});

test('同一工作目录预备多个分段时，后一个分段不覆盖先前图文内容', (context) => {
  const { root, run } = setup(context);
  if (!run(['-hide_banner', '-filters']).toString().includes(' drawtext '))
    return context.skip('需要支持 drawtext 的本机 FFmpeg');
  function prepare(text) {
    const draft = { ...timeline, clips: [], graphics: [{ ...title, text, width: 100 }] };
    const { map, total } = timelineProjection(draft, {}, {});
    const { inputs, graph } = compositionGraph({ timeline: draft, assets: {} }, new Map(), map, total, {
      work: root,
      videoOnly: true,
      video: draft,
    });
    return () =>
      run([
        ...inputs,
        '-filter_complex',
        graph.join(';'),
        '-map',
        '[video]',
        '-f',
        'hash',
        'pipe:1',
      ]).toString();
  }
  const first = prepare('荔剪');
  const original = first();
  const second = prepare('不同文字');
  assert.notEqual(second(), original);
  assert.equal(first(), original);
});

test('超宽静图在最窄图文框内至少保留一个像素，预览缩小后也能解码', (context) => {
  const { root, run } = setup(context);
  const file = path.join(root, 'wide.png');
  run(['-f', 'lavfi', '-i', 'color=white:s=256x16', '-frames:v', '1', file]);
  const badge = { ...graphicBox, kind: 'image', asset: 'wide', width: 1, height: 1 };
  const canvas = { ...timeline, width: 16, height: 16, clips: [], graphics: [badge] };
  const { pixel } = graphicPixels(context, canvas, { wide: { kind: 'image', path: file } });
  assert.ok(pixel(3, 8, 8)[0] > 220);
  assert.ok(pixel(3, 8, 7)[0] < 10);
});

test('64 层动效图文在同一工作目录按各自滤镜图渲染，最上层决定中心像素', (context) => {
  const { root, run } = setup(context);
  function prepare(color) {
    const graphics = Array.from({ length: 64 }, (_, index) => ({
      ...redPlate,
      id: 'layer_' + index,
      start: 0,
      duration: 6,
      shape: 'ellipse',
      entrance: 'rise',
      exit: 'rise',
      motionFrames: 3,
      color: index === 63 ? color : '#0000ff',
    }));
    const canvas = { ...timeline, width: 96, height: 64, clips: [], graphics };
    const { map, total } = timelineProjection(canvas, {}, {});
    return makeRender({ timeline: canvas, assets: {} }, new Map(), map, total, {
      work: root,
      videoOnly: true,
    });
  }
  const first = prepare('#ff0000');
  const second = prepare('#00ff00');
  const center = (render, name) => {
    const file = path.join(root, name + '.mp4');
    run(render(0, file));
    return run([
      '-i',
      file,
      '-vf',
      'trim=start_frame=2,setpts=PTS-STARTPTS,crop=8:8,scale=1:1',
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
  };
  assert.ok(center(first, 'first')[0] > 230);
  assert.ok(center(second, 'second')[1] > 230);
});

test('长图文预览在旧响应仍有背压时可跳转和关闭，不遗留旧编码器', { timeout: 20000 }, async (context) => {
  const { root } = setup(context);
  const controller = new AbortController();
  const { promise: opened, resolve } = Promise.withResolvers();
  const duration = 30 * 90;
  const job = {
    timeline: {
      ...timeline,
      width: 960,
      height: 540,
      clips: [],
      graphics: [{ ...redPlate, duration, start: 0 }],
    },
    assets: {},
    editing: normalizeEditing({
      automation: {
        version: 1,
        points: [
          { at: 0, speed: 1, gain: 1 },
          { at: 10, speed: 1.01, gain: 1 },
        ],
      },
    }),
    subtitles: false,
    output: { path: '' },
  };
  const running = runTimeline(job, {
    preview: true,
    signal: controller.signal,
    workDir: root,
    emit: (type, data) => {
      if (type === 'preview') resolve(data.url);
    },
  });
  try {
    const url = await Promise.race([opened, running]);
    for (const frame of [0, 450, 100, 901]) {
      const reader = (
        await fetch(url + 'stream?frame=' + frame, { signal: AbortSignal.timeout(5000) })
      ).body.getReader();
      const first = await reader.read();
      assert.ok(first.value?.length);
      await reader.cancel();
    }
  } finally {
    controller.abort();
    await running;
  }
});
