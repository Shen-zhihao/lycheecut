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
const instance = { id: 'take', sourceId: 'child', start: 0, in: 0, duration: 10 };
const sequence = (canvas, editing = {}, subtitles = false) => ({ timeline: canvas, editing, subtitles });
const parent = (nested, sequenceSources) => ({
  ...timeline,
  tracks: [],
  clips: [],
  nested,
  ...(sequenceSources && { sequenceSources }),
});
const plateSequence = sequence({ ...timeline, clips: [], graphics: [redPlate] });

test('嵌套按子序列变速后的帧数裁剪，禁用尾段仍参与父级时长', () => {
  const fast = { automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } };
  const child = sequence(plateSequence.timeline, fast);
  const take = { ...instance, in: 2, duration: 3 };
  const canvas = parent([take, { ...take, id: 'tail', start: 21, disabled: true }], { child });
  const { sourceTotal, total } = timelineProjection(canvas, {}, fast);
  assert.deepEqual([sourceTotal, total], [24, 12]);
  assert.throws(() => timelineProjection(parent([{ ...take, in: 3 }], { child }), {}), /子序列.*(范围|时长)/);
  const slow = { automation: { version: 1, points: [{ at: 0, speed: 0.25, gain: 1 }] } };
  const long = sequence(
    { ...timeline, clips: [], graphics: [{ ...redPlate, start: 0, duration: 54000 }] },
    slow
  );
  assert.equal(timelineProjection(parent([{ ...instance, in: 215990 }], { child: long }), {}).total, 10);
});

test('嵌套图拒绝循环、缺失、异帧率、不可达快照及从短路径复用的第五层', () => {
  const child = sequence(parent([instance]));
  const ref = (sourceId) => ({ ...instance, id: sourceId, sourceId });
  const graph = {
    child: plateSequence,
    b: child,
    c: sequence(parent([ref('b')])),
    d: sequence(parent([ref('c')])),
  };
  const nested = [instance, { ...ref('d'), start: 10 }];
  assert.equal(timelineProjection(parent(nested, graph), {}).total, 20);
  const invalid = [
    parent([instance]),
    parent([instance], {}),
    parent([{ ...instance, disabled: true }], { child }),
    parent([instance], { child: sequence(parent([ref('b')])), b: child }),
    parent([instance], { child: sequence({ ...plateSequence.timeline, fps: 25 }) }),
    parent([instance], graph),
    parent([instance, ref('e')], { ...graph, e: sequence(parent([ref('d')])) }),
    parent([], { child: plateSequence }),
  ];
  for (const canvas of invalid) assert.throws(() => timelineProjection(canvas, {}), /嵌套|子序列/);
});

test('嵌套实例、快照和素材只允许工程字段，拒绝路径、任务参数和继承槽位', () => {
  const canvas = {
    ...timeline,
    clips: [],
    graphics: [redPlate],
    nested: [instance],
    sequenceSources: { child: plateSequence },
  };
  const takes = Array.from({ length: 64 }, (_, index) => ({
    ...instance,
    id: 'i' + index,
    start: index * 10,
  }));
  assert.equal(timelineProjection({ ...canvas, nested: takes }, {}).total, 640);
  for (const nested of [null, {}, [null], [instance, instance], [...takes, instance]])
    assert.throws(() => timelineProjection({ ...canvas, nested }, {}));
  for (const patch of [
    { id: 'a'.repeat(65) },
    { sourceId: '../child' },
    { sourceId: 'constructor' },
    { in: -1 },
    { start: 0.5 },
    { start: 216000 },
    { duration: 0 },
    { muted: 1 },
    { disabled: 'false' },
    { volumeDb: -61 },
    { volumeDb: 12.1 },
    { volumeDb: NaN },
    { path: '/no-media' },
  ])
    assert.throws(() => timelineProjection({ ...canvas, nested: [{ ...instance, ...patch }] }, {}));
  for (const patch of [
    { assets: {} },
    { job: {} },
    { output: { path: '/no-output' } },
    { subtitles: 'true' },
    { editing: { delivery: {} } },
    { editing: { caption_style: { path: '/no-font' } } },
    { timeline: { ...plateSequence.timeline, sequenceSources: {} } },
    { timeline: { ...plateSequence.timeline, workDir: '/no-work' } },
    { timeline: { ...timeline, clips: [{ ...clip, asset: 'constructor' }] } },
    { timeline: { ...timeline, clips: [{ ...clip, asset: ['red'] }] } },
    { timeline: { ...timeline, clips: [{ ...clip, effects: { lut: { path: '/no-lut' } } }] } },
  ])
    assert.throws(() =>
      timelineProjection(
        { ...canvas, sequenceSources: { child: { ...plateSequence, ...patch } } },
        { red: { kind: 'video', duration: 1 } }
      )
    );
});

function nestedRender(context) {
  const media = setup(context);
  const { root, env, run } = media;
  for (const key of [
    'LIKEAI_MEDIA_CACHE_DIR',
    'LIKEAI_WORK_DIR',
    'LIKEAI_MEDIA_HARDWARE',
    'LIKEAI_MLT_ROOT',
  ]) {
    const previous = process.env[key];
    process.env[key] = key === 'LIKEAI_WORK_DIR' ? root : env[key];
    context.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  let index = 0;
  async function render(source, delivery, extension = 'mp4') {
    const file = path.join(root, 'result-' + ++index + '.' + extension);
    const events = [];
    let intermediates;
    await runTimeline(
      { kind: 'timeline', ...source, delivery, output: { path: file } },
      {
        preview: false,
        workDir: root,
        signal: AbortSignal.timeout(25000),
        emit(type, data) {
          events.push({ type, ...data });
          if (type === 'result')
            intermediates = fs
              .readdirSync(root, { recursive: true })
              .filter((name) => path.basename(name) === 'sequence.mov').length;
        },
      }
    );
    const results = events.filter((event) => event.type === 'result');
    assert.equal(results.length, 1);
    assert.equal(results[0].verifiedSha256, digest(file));
    return { file, events, receipt: results[0], intermediates };
  }
  function pixels(file, width = 192, height = 128) {
    const rgb = run(['-xerror', '-i', file, '-an', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    return (frame, x = width / 2, y = height / 2) => {
      const start = ((frame * height + y) * width + x) * 3;
      return [...rgb.subarray(start, start + 3)];
    };
  }
  return { ...media, render, pixels };
}

const selection = { width: 192, height: 128, x: 0.5, y: 0.5, start: 0, end: 30 };
test('父级走完后子图文保持终点，父子透明度相乘，移动和隐藏都影响成片', async (context) => {
  const { render, pixels } = nestedRender(context);
  const base = {
    ...redPlate,
    id: 'root',
    width: 15,
    height: 8,
    x: 20,
    y: 16,
    start: 2,
    duration: 11,
    opacity: 50,
    motionPath: [
      { frame: 0, x: 0, y: 0 },
      { frame: 10, x: 40, y: 0 },
    ],
  };
  const title = {
    ...redPlate,
    id: 'child',
    x: 20,
    y: 50,
    width: 15,
    height: 12,
    opacity: 80,
    parentId: 'root',
    parentAnchor: { x: 20, y: 16 },
    start: 0,
    duration: 18,
  };
  const source = {
    timeline: { ...timeline, clips: [], graphics: [title, base] },
    editing: {},
    subtitles: false,
    assets: {},
  };
  const result = await render(source);
  const read = pixels(result.file);
  for (const [frame, x] of [
    [0, 38],
    [7, 77],
    [12, 115],
    [17, 115],
  ]) {
    const [red, green, blue] = read(frame, x, 64);
    assert.ok(
      Math.abs(red - 102) < 8 && green < 8 && blue < 8,
      JSON.stringify({ frame, x, red, green, blue })
    );
  }
  assert.ok(read(17, 38, 64)[0] < 10);
  base.disabled = true;
  const hidden = await render(source);
  assert.ok(pixels(hidden.file)(7, 77, 64)[0] < 10);
});

test('透明母版两层嵌套包含半透明图形、父子移动和空白帧，直通颜色和透明区可独立解码', async (context) => {
  const { render, run } = nestedRender(context);
  const base = {
    ...redPlate,
    id: 'leader',
    x: 30,
    y: 20,
    start: 0,
    duration: 12,
    width: 16,
    height: 12,
    opacity: 50,
    motionPath: [
      { frame: 0, x: 0, y: 0 },
      { frame: 8, x: 40, y: 0 },
    ],
  };
  const top = {
    ...redPlate,
    id: 'logo',
    parentId: 'leader',
    parentAnchor: { x: 30, y: 20 },
    opacity: 80,
    x: 30,
    y: 50,
    start: 0,
    duration: 12,
    width: 24,
    height: 26,
  };
  const child = sequence({ ...timeline, clips: [], graphics: [base, top] });
  const middle = sequence(parent([{ ...instance, duration: 12 }]));
  const canvas = parent([{ ...instance, sourceId: 'middle', duration: 12, start: 1 }], { middle, child });
  const profile = {
    kind: 'video',
    codec: 'prores4444',
    container: 'mov',
    audio: 'none',
    fps: 30,
    encoder: 'cpu',
  };
  const { file, receipt } = await render(
    { timeline: canvas, assets: {}, editing: {}, subtitles: false },
    { ...selection, end: 13, profile },
    'mov'
  );
  assert.equal(receipt.verifiedFrames, 13);
  const bytes = run(['-i', file, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1']);
  const at = (frame, x, y) => [
    ...bytes.subarray(((frame * 128 + y) * 192 + x) * 4, ((frame * 128 + y) * 192 + x + 1) * 4),
  ];
  for (const [frame, x] of [
    [1, 58],
    [5, 96],
    [11, 134],
  ]) {
    const [r, g, b, a] = at(frame, x, 64);
    assert.ok(Math.abs(a - 102) < 5 && r > 235 && g < 19 && b < 19, JSON.stringify({ frame, x, r, g, b, a }));
  }
  assert.equal(at(0, 58, 64)[3], 0);
  assert.equal(at(10, 10, 64)[3], 0);
});
test('同一子序列的两个实例可以选择透明或黑底，原工程默认仍是黑底', async (context) => {
  const { render, pixels, asset } = nestedRender(context);
  const child = sequence({ ...timeline, clips: [], graphics: [{ ...redPlate, start: 0, duration: 10 }] });
  const canvas = {
    ...timeline,
    clips: [{ ...clip, asset: 'blue' }],
    sequenceSources: { child },
    nested: [
      { ...instance, transparent: true },
      { ...instance, id: 'second', start: 10, transparent: false },
      { ...instance, id: 'old', start: 20 },
    ],
  };
  const { file, intermediates } = await render({
    timeline: canvas,
    assets: { blue: asset('blue', 300) },
    editing: {},
    subtitles: false,
  });
  assert.equal(intermediates, 2);
  const read = pixels(file);
  assert.ok(read(5, 8, 8)[2] > 220);
  assert.ok(read(5, 96, 64)[0] > 220);
  for (const frame of [15, 25]) assert.ok(read(frame, 8, 8).every((value) => value < 10));
});

test('嵌套子画面按数组顺序合成，父图文在上，重复实例复用同一份音画并保持源快照', async (context) => {
  const { asset, render, pixels, root } = nestedRender(context);
  const assets = { red: asset('red', 450), blue: asset('blue', 900) };
  const child = sequence({
    ...timeline,
    clips: [{ ...clip, asset: 'blue' }],
    graphics: [{ ...redPlate, start: 12, duration: 6 }],
  });
  const source = {
    assets,
    timeline: {
      ...timeline,
      nested: [
        { ...instance, start: 5, in: 2, duration: 20 },
        { ...instance, id: 'top', start: 17, in: 1, duration: 4, muted: true },
        { ...instance, id: 'tail', start: 30, disabled: true },
      ],
      sequenceSources: { child },
      graphics: [{ ...redPlate, start: 16, duration: 2, color: '#00ff00' }],
    },
    editing: {},
    subtitles: false,
  };
  const before = structuredClone(source);
  const { file, receipt, intermediates } = await render(source);
  assert.equal(intermediates, 1);
  assert.deepEqual(source, before);
  assert.equal(receipt.verifiedFrames, 40);
  const rgb = pixels(file);
  for (const [frame, channel] of [
    [4, 0],
    [5, 2],
    [14, 2],
    [15, 0],
    [16, 1],
    [17, 1],
    [18, 2],
    [21, 2],
    [24, 2],
    [25, 0],
  ])
    assert.ok(rgb(frame)[channel] > 210, frame + ' ' + rgb(frame));
  assert.ok(rgb(39).every((v) => v < 15));
  assert.ok((await render(source)).events.some((e) => e.stage === 'cache-hit'));
  assert.ok(!fs.readdirSync(root).some((name) => name.startsWith('sequences-')));
});

test('嵌套在五档工程帧率下按子级快放后的出点取帧，跨层选区正确换算自定义帧率', async (context) => {
  const { render, pixels } = nestedRender(context);
  for (const fps of [24, 25, 30, 50, 60]) {
    const child = sequence(
      { ...timeline, fps, clips: [], graphics: [{ ...redPlate, start: 8, duration: 12 }] },
      { automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } }
    );
    const sub = sequence({ ...parent([{ ...instance, in: 1, duration: 9 }]), fps });
    const canvas = { ...parent([{ ...instance, sourceId: 'sub', in: 1, duration: 8 }], { child, sub }), fps };
    const source = { timeline: canvas, assets: {}, editing: {}, subtitles: false };
    const { file, receipt } = await render(source);
    assert.equal(receipt.verifiedFrames, 8);
    const pixel = pixels(file);
    assert.deepEqual(
      [1, 2, 7].map((i) => pixel(i)[0] > 200),
      [false, true, true],
      String(fps)
    );
    const custom = await render(
      source,
      {
        ...selection,
        start: 1,
        end: 8,
        profile: { kind: 'video', codec: 'h264', container: 'mov', audio: 'pcm', fps: 60, encoder: 'cpu' },
      },
      'mov'
    );
    assert.equal(custom.receipt.verifiedFrames, Math.round((7 * 60) / fps));
    assert.equal(custom.receipt.audioSamples, 7 * (48000 / fps));
    const selected = pixels(custom.file);
    assert.ok(selected(0)[0] < 15 && selected(custom.receipt.verifiedFrames - 1)[0] > 200);
  }
});

test('嵌套混音保留父子两路声音、实例静音及增益，WAV 选区精确到采样', async (context) => {
  const { render, asset, run } = nestedRender(context);
  const assets = { red: asset('red', 450), blue: asset('blue', 900) };
  const child = sequence({ ...timeline, clips: [{ ...clip, asset: 'blue' }] });
  const nested = [
    instance,
    { ...instance, id: 'quiet', start: 10, volumeDb: -6 },
    { ...instance, id: 'mute', start: 20, muted: true },
  ];
  const source = {
    timeline: { ...timeline, nested, sequenceSources: { child } },
    assets,
    editing: {},
    subtitles: false,
  };
  const delivery = { ...selection, start: 1, end: 29, profile: { kind: 'audio', codec: 'wav' } };
  const { file, receipt } = await render(source, delivery, 'wav');
  assert.equal(receipt.audioSamples, 44800);
  const bytes = run(['-i', file, '-ac', '1', '-f', 's16le', 'pipe:1']);
  const amplitude = (start, hz) => {
    let x = 0,
      y = 0;
    for (let i = 0; i < 4800; i++) {
      const sample = bytes.readInt16LE(2 * (start * 1600 + i));
      const angle = (2 * Math.PI * hz * i) / 48000;
      x += sample * Math.cos(angle);
      y += sample * Math.sin(angle);
    }
    return Math.hypot(x, y) / 2400;
  };
  const first = amplitude(2, 900);
  assert.ok(first > 1800 && Math.abs(amplitude(12, 900) / first - 0.5) < 0.025 && amplitude(22, 900) < 80);
  for (const start of [2, 12, 22]) assert.ok(amplitude(start, 450) > 1800);
  const muted = {
    ...source,
    assets: { blue: assets.blue },
    timeline: { ...source.timeline, clips: [], nested: [{ ...instance, muted: true }] },
  };
  await assert.rejects(render(muted, { ...delivery, end: 10 }, 'wav'), /声音/);
});

test('嵌套子字幕按子画幅烧录，父字幕关闭仍可见，样式改变不能复用旧画面', async (context) => {
  const { render, run } = nestedRender(context);
  const source = {
    timeline: parent([{ ...instance, duration: 18 }], {
      child: sequence(
        {
          ...timeline,
          width: 128,
          height: 192,
          clips: [],
          graphics: [{ ...redPlate, start: 0, duration: 18, disabled: true }],
        },
        {
          captions: [{ id: 'line', start: 0.1, end: 0.5, text: '字幕' }],
          caption_style: { font_size: 72, x: 50, y: 50, color: '#FF0000', outline_width: 0 },
        },
        true
      ),
    }),
    assets: {},
    editing: {},
    subtitles: false,
  };
  if (!/\bass\s+V->V/.test(run(['-hide_banner', '-filters']).toString())) {
    await assert.rejects(render(source), { code: 'not_ready' });
    return;
  }
  const colors = async (channel) => {
    const { file, events } = await render(source);
    const bytes = run(['-i', file, '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
    const size = 192 * 128 * 3;
    const lit = (frame) =>
      bytes.subarray(frame * size, (frame + 1) * size).some((v, i) => i % 3 === channel && v > 120);
    assert.deepEqual([2, 3, 14, 15].map(lit), [false, true, true, false]);
    assert.ok(!events.some((event) => event.stage === 'cache-hit'));
  };
  await colors(0);
  source.timeline.sequenceSources.child.editing.caption_style.color = '#00FF00';
  await colors(1);
});

test('嵌套审片读取传递依赖、抽取真实混音、保留边界且回收工作目录', async (context) => {
  const { root, asset } = nestedRender(context);
  const { runTimelineReview } = require('./reviewTimeline.cjs');
  const source = {
    schema_version: 1,
    kind: 'review-timeline',
    timeline: parent([{ ...instance, duration: 30 }], { child: sequence(timeline) }),
    assets: { red: asset('red', 450) },
    editing: {},
    coverage: [{ startFrame: 0, endFrame: 30 }],
  };
  const events = [];
  await runTimelineReview(source, {
    signal: AbortSignal.timeout(10000),
    emit(type, value) {
      if (type === 'review-timeline') events.push(value);
    },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].frames, 30);
  assert.ok(events[0].audioSamples >= 48000);
  assert.deepEqual(events[0].quiet, []);
  assert.ok(!fs.readdirSync(root).some((name) => name.startsWith('review-timeline-')));
});

test('真实预览流按透明模式隔离缓存，跨选区读取父级路径的片尾且不重复输出检查背景', async (context) => {
  const { root, pixels } = nestedRender(context);
  const controllerLayer = {
    ...redPlate,
    id: 'move',
    x: 20,
    y: 10,
    width: 7,
    height: 6,
    start: 0,
    duration: 20,
    motionPath: [
      { frame: 0, x: 0, y: 0 },
      { frame: 19, x: 30, y: 0 },
    ],
  };
  const title = {
    ...redPlate,
    id: 'bar',
    x: 20,
    width: 15,
    height: 24,
    start: 10,
    duration: 110,
    opacity: 50,
    parentId: 'move',
    parentAnchor: { x: 20, y: 10 },
  };
  const source = {
    timeline: { ...timeline, clips: [], graphics: [controllerLayer, title] },
    assets: {},
    subtitles: false,
    editing: {},
  };
  for (const [index, mode] of ['grid', 'matte', undefined, 'matte'].entries()) {
    const controller = new AbortController();
    const { promise, resolve } = Promise.withResolvers();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    const running = runTimeline(
      { ...source, previewSettings: { proxy: true, maxSide: 360, alphaView: mode } },
      {
        preview: true,
        workDir: root,
        signal,
        emit(type, data) {
          if (type === 'preview') resolve(data.url);
        },
      }
    );
    try {
      const url = await Promise.race([running, promise]);
      const cache = await (await fetch(url + 'cache-status', { signal })).json();
      assert.equal(cache.supported, true);
      const warmed = await (
        await fetch(url + 'prerender?frame=95&endFrame=120', { method: 'POST', signal })
      ).json();
      assert.equal(warmed.reused, index === 3);
      const stream = await fetch(url + 'stream?frame=102', { signal });
      assert.equal(stream.status, 200);
      const file = path.join(root, 'mode-' + index + '.ts');
      fs.writeFileSync(file, Buffer.from(await stream.arrayBuffer()));
      const read = pixels(file);
      const center = read(0, 96, 64),
        corner = read(0, 3, 3);
      if (mode === 'grid') assert.ok(corner[1] > 42 && center[1] > 20);
      else if (mode === 'matte')
        assert.ok(center.every((item) => Math.abs(item - 128) < 12) && corner[0] < 10);
      else assert.ok(center[0] > 110 && center[1] < 12 && corner[1] < 10);
    } finally {
      controller.abort();
      await running;
    }
  }
});

test('嵌套预览跨会话命中预热窗口，子素材变化后停止复用并回收中间文件', async (context) => {
  const { root, asset, pixels } = nestedRender(context);
  const red = asset('red', 450);
  const source = {
    timeline: parent([{ ...instance, duration: 30 }], { child: sequence(timeline) }),
    assets: { red },
    editing: {},
    subtitles: false,
    previewSettings: { proxy: true, maxSide: 360 },
  };
  async function preview(check) {
    const controller = new AbortController();
    const { promise, resolve } = Promise.withResolvers();
    const running = runTimeline(source, {
      preview: true,
      workDir: root,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      emit(type, data) {
        if (type === 'preview') resolve(data.url);
      },
    });
    try {
      const url = await Promise.race([promise, running]);
      const local = new URL(url);
      assert.equal(local.hostname, '127.0.0.1');
      const request = (suffix, method = 'GET') =>
        fetch(url + suffix, { method, signal: AbortSignal.timeout(5000) });
      await check(request);
    } finally {
      controller.abort();
      await running;
    }
    assert.ok(!fs.readdirSync(root).some((name) => name.startsWith('sequences-')));
  }
  await preview(async (request) => {
    const first = await (await request('prerender?frame=0&endFrame=30', 'POST')).json();
    assert.equal(first.reused, false);
    const file = path.join(root, 'preview.mp4');
    fs.writeFileSync(file, Buffer.from(await (await request('stream?frame=8')).arrayBuffer()));
    assert.ok(pixels(file)(0)[0] > 210);
  });
  await preview(async (request) => {
    const ranges = async () => (await (await request('cache-status')).json()).ranges;
    assert.deepEqual(await ranges(), [{ start: 0, end: 30 }]);
    fs.appendFileSync(red.path, 'changed');
    assert.deepEqual(await ranges(), []);
    assert.equal((await request('prerender?frame=0&endFrame=30', 'POST')).status, 409);
  });
  await assert.rejects(
    preview(() => assert.fail('变更素材不得开始播放')),
    /素材.*变化/
  );
});

test('嵌套按原生入口拒绝保留标识、隐藏任务字段、伪造运动路径和工程外时码', () => {
  const assets = { red: { kind: 'video', duration: 1 } };
  for (const key of [
    'mediaURL',
    'tempPaths',
    'asset_id',
    'work',
    'targetDirectory',
    'assetId',
    'motionPath',
  ]) {
    const child = sequence({ ...timeline, clips: [{ ...clip, effects: { [key]: 'forbidden' } }] });
    assert.throws(() => timelineProjection(parent([instance], { child }), assets), /子序列/, key);
  }
  for (const id of ['constructor', 'prototype', '__proto__']) {
    assert.throws(() => timelineProjection(parent([{ ...instance, id }], { child: plateSequence }), {}));
    assert.throws(() =>
      timelineProjection(parent([{ ...instance, sourceId: id }], { [id]: plateSequence }), {})
    );
  }
  const slow = sequence(
    { ...timeline, clips: [], graphics: [{ ...redPlate, start: 0, duration: 60000 }] },
    { automation: { version: 1, points: [{ at: 0, speed: 0.25, gain: 1 }] } }
  );
  assert.throws(() => timelineProjection(parent([{ ...instance, in: 215991 }], { child: slow }), {}));
});

test('嵌套叠放链按数组顺序占用轨道，直切复用轨道，实例计入总片段限制', () => {
  const tracks = Array.from({ length: 22 }, (_, index) => ({ ...track, id: 'v' + index }));
  const nested = [0, 9, 18].map((start, index) => ({ ...instance, id: 'part' + index, start }));
  const canvas = { ...parent(nested, { child: plateSequence }), tracks };
  assert.throws(() => timelineProjection(canvas, {}), /24/);
  nested[2].start = 19;
  assert.equal(timelineProjection(canvas, {}).total, 29);
  const clips = Array.from({ length: 998 }, (_, index) => ({
    ...clip,
    track: 'v0',
    id: 'clip' + index,
    start: index * 30,
  }));
  assert.throws(
    () => timelineProjection({ ...canvas, clips }, { red: { kind: 'video', duration: 1 } }),
    /1000/
  );
  assert.equal(
    timelineProjection({ ...canvas, clips: clips.slice(0, 997) }, { red: { kind: 'video', duration: 1 } })
      .total,
    29910
  );
});

test('嵌套只能使用已声明的本地普通文件，拒绝相对路径、链接、错误摘要和多余槽位', async (context) => {
  const { render, asset, root } = nestedRender(context);
  const red = asset('red', 450);
  const link = path.join(root, 'link.mp4');
  fs.symlinkSync(red.path, link);
  const canvas = parent([instance], { child: sequence(timeline) });
  for (const assets of [
    { red: { ...red, path: path.relative(process.cwd(), red.path) } },
    { red: { ...red, path: link } },
    { red: { ...red, sha256: '' } },
    { red, unused: red },
  ])
    await assert.rejects(render({ timeline: canvas, assets, editing: {}, subtitles: false }), /素材/);
  assert.deepEqual(fs.readdirSync(root).sort(), ['link.mp4', 'red.mp4']);
});

test('嵌套前后台 CLI 选区一致，复用同一份成片缓存且不遗留导出锁', (context) => {
  const { env, root, asset, pixels } = nestedRender(context);
  const red = asset('red', 450);
  const job = {
    schema_version: 1,
    kind: 'timeline',
    timeline: parent([{ ...instance, duration: 30 }], { child: sequence(timeline) }),
    assets: { red: { kind: red.kind, path: red.path, sha256: red.sha256 } },
    editing: {},
    subtitles: false,
    delivery: { ...selection, start: 7, end: 23 },
  };
  const input = path.join(root, 'task.json');
  const hashes = [];
  for (const background of [false, true]) {
    const output = path.join(root, background ? 'background.mp4' : 'foreground.mp4');
    fs.writeFileSync(input, JSON.stringify({ ...job, output: { path: output } }));
    const result = execFileSync(
      process.execPath,
      [path.join(__dirname, 'cli.cjs'), '--job', input, ...(background ? ['--background-export'] : [])],
      {
        cwd: root,
        env: { ...env, LIKEAI_WORK_DIR: root, LIKEAI_EXPORT_QUEUE_SLOT: '1' },
        input: '',
        encoding: 'utf8',
        timeout: 20000,
      }
    );
    const events = result
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(events.filter((e) => e.type === 'result').length, 1);
    assert.equal(events.at(-1).verifiedFrames, 16);
    assert.equal(events.at(-1).verifiedSha256, digest(output));
    assert.equal(
      events.some((e) => e.stage === 'cache-hit'),
      background
    );
    assert.ok(pixels(output)(15)[0] > 220);
    hashes.push(digest(output));
    assert.ok(fs.readdirSync(env.LIKEAI_MEDIA_CACHE_DIR).every((name) => name.startsWith('entry-')));
  }
  assert.equal(hashes[0], hashes[1]);
});

test('嵌套编码取消和子序列合成失败均不发布文件，不清理已有工作', async (context) => {
  const { root } = nestedRender(context);
  const sentinel = path.join(root, 'keep');
  fs.writeFileSync(sentinel, 'original');
  const controller = new AbortController();
  const events = [];
  const job = {
    timeline: parent([instance], { child: plateSequence }),
    assets: {},
    editing: {},
    subtitles: false,
    output: { path: path.join(root, 'cancel.mp4') },
  };
  await assert.rejects(
    runTimeline(job, {
      workDir: root,
      preview: false,
      signal: controller.signal,
      emit(type, value) {
        events.push(type);
        if (type === 'progress' && value.stage === 'prepare' && Number.isFinite(value.percent))
          controller.abort();
      },
    })
  );
  assert.ok(controller.signal.aborted && !events.includes('result'));
  const bad = {
    ...job,
    timeline: parent([instance], {
      child: sequence({ ...timeline, clips: [], graphics: [{ ...title, text: '😀' }] }),
    }),
  };
  await assert.rejects(
    runTimeline(bad, { workDir: root, preview: false, signal: AbortSignal.timeout(5000), emit() {} }),
    /图文/
  );
  assert.deepEqual(fs.readdirSync(root), ['keep']);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'original');
});

test('嵌套引用一小时以后的子画面，选区切片不套用原素材时长上限', async (context) => {
  const { render, pixels } = nestedRender(context);
  const child = sequence({
    ...timeline,
    width: 16,
    height: 16,
    fps: 24,
    clips: [],
    graphics: [{ ...redPlate, start: 86400, duration: 12 }],
  });
  const source = {
    timeline: { ...parent([{ ...instance, duration: 12, in: 86400 }], { child }), fps: 24 },
    editing: {},
    subtitles: false,
    assets: {},
  };
  const { receipt, file } = await render(source, { ...selection, start: 1, end: 11 });
  assert.equal(receipt.verifiedFrames, 10);
  assert.ok(pixels(file)(9)[0] > 220);
});

test('嵌套私有目录磁盘不足时终止，不能留下子文件或成片', async (context) => {
  const { root, render } = nestedRender(context);
  const statfs = fs.statfsSync;
  context.mock.method(fs, 'statfsSync', (file, options) =>
    String(file).includes('sequences-') ? { bavail: 1n, bsize: 4096n } : statfs(file, options)
  );
  const source = {
    timeline: parent([instance], { child: plateSequence }),
    assets: {},
    editing: {},
    subtitles: false,
  };
  await assert.rejects(render(source), /磁盘/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('嵌套禁用仅保留时长，父级独立字幕导出不依赖子视频编码', async (context) => {
  const { render, pixels } = nestedRender(context);
  const child = sequence({
    ...timeline,
    clips: [],
    graphics: [{ ...title, text: '😀', start: 0, duration: 30 }],
  });
  const source = {
    timeline: parent([{ ...instance, disabled: true }], { child }),
    assets: {},
    subtitles: false,
    editing: { captions: [{ id: 'one', start: 0, end: 0.2, text: '父字幕' }] },
  };
  for (const duration of [10, 11]) {
    source.timeline.nested[0].duration = duration;
    const { file, receipt } = await render(source);
    assert.equal(receipt.verifiedFrames, duration);
    const pixel = pixels(file);
    assert.ok(pixel(duration - 1).every((channel) => channel < 10));
  }
  source.timeline.nested[0].disabled = false;
  for (const format of ['srt', 'ass']) {
    const { file } = await render(
      source,
      { ...selection, end: 10, profile: { kind: 'subtitles', format } },
      format
    );
    assert.match(fs.readFileSync(file, 'utf8'), /父字幕/);
  }
});

test('嵌套子画面或混音开关类型错误时拒绝，不能静默隐藏片段或关闭原声', () => {
  for (const patch of [
    { tracks: [{ ...track, hidden: 'false' }] },
    { tracks: [{ ...track, solo: 1 }] },
    { clips: [{ ...clip, effects: 7 }] },
    { clips: [{ ...clip, effects: { disabled: 'false' } }] },
    { clips: [{ ...clip, effects: { reverse: 'no' } }] },
    { adjustments: {} },
  ]) {
    const child = sequence({ ...timeline, ...patch });
    assert.throws(() =>
      timelineProjection(parent([instance], { child }), { red: { kind: 'video', duration: 1 } })
    );
  }
});

test('嵌套四层共享来源保留首尾单帧，内部编号避开工程槽位、轨道和片段', async (context) => {
  const { render, asset, pixels } = nestedRender(context);
  const reference = (sourceId) => ({ ...instance, sourceId, duration: 10 });
  const branch = (sourceId) => sequence(parent([reference(sourceId)]));
  const child = sequence({
    ...timeline,
    clips: [],
    graphics: [
      { ...redPlate, start: 0, duration: 1 },
      { ...redPlate, id: 'end', start: 9, duration: 1 },
    ],
  });
  const source = {
    assets: { sequence_0: asset('blue', 450) },
    editing: {},
    subtitles: false,
    timeline: {
      ...timeline,
      tracks: [{ ...track, id: 'sequence_track_0' }],
      clips: [{ ...clip, id: 'sequence_clip_0', track: 'sequence_track_0', asset: 'sequence_0' }],
      nested: [reference('child'), { ...reference('d'), id: 'deep', start: 11 }],
      sequenceSources: { child, b: branch('child'), c: branch('b'), d: branch('c') },
    },
  };
  const { file, intermediates } = await render(source);
  assert.equal(intermediates, 4);
  const pixel = pixels(file);
  assert.deepEqual(
    [0, 1, 8, 9, 11, 12, 19, 20].map((i) => pixel(i)[0] > 210),
    [true, false, false, true, true, false, false, true]
  );
  assert.ok(pixel(10)[2] > 210 && pixel(21)[2] > 210);
});

const title = {
  ...graphicBox,
  kind: 'text',
  text: '荔剪',
  align: 'center',
  color: '#ffffff',
  fontSize: 15,
};

// 直接解码共享画面分支，避免有损编码的色度偏差掩盖透明度和单帧切点。
function graphicPixels(context, canvas, assets = {}, editing = {}, analysis = false, alphaView) {
  const { root, run } = setup(context);
  const { total, map, fps } = timelineProjection(canvas, assets, editing, { analysis });
  const { inputs, graph } = compositionGraph({ timeline: canvas, assets }, new Map(), map, total, {
    work: root,
    videoOnly: true,
    video: { width: canvas.width, height: canvas.height, fps, alphaView, losslessRgb: true },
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

test('父子图文跨全局速度曲线时按源时钟采样，每帧不超过一个像素漂移', (context) => {
  const layer = {
    ...redPlate,
    id: 'marker',
    start: 0,
    duration: 32,
    x: 20,
    y: 50,
    height: 12,
    width: 8,
    motionPath: [
      { frame: 0, x: 0, y: 0 },
      { frame: 31, x: 60, y: 0 },
    ],
  };
  const canvas = { ...timeline, clips: [], graphics: [layer] };
  const editing = {
    automation: {
      version: 1,
      points: [
        { at: 0, gain: 1, speed: 0.5 },
        { at: 1, gain: 1, speed: 3 },
      ],
    },
  };
  const { map } = timelineProjection(canvas, {}, editing);
  const { pixel, total } = graphicPixels(context, canvas, {}, editing);
  for (let i = 0; i < total; i++) {
    const left = Array.from({ length: 192 }, (_, x) => pixel(i, x, 64)[0]).findIndex((value) => value > 180);
    const expected = Math.round(
      192 * (0.2 + (0.6 * Math.min(31, map.toSource(i / 30) * 30)) / 31) - Math.round(192 * 0.08) / 2
    );
    assert.ok(Math.abs(left - expected) <= 1, JSON.stringify({ i, left, expected }));
  }
});

test('透明网格和黑白遮罩只在预览生效，空画布、半透明与实色能按帧分辨', (context) => {
  const canvas = { ...timeline, clips: [], graphics: [{ ...redPlate, start: 1, duration: 6, opacity: 50 }] };
  const { previewSettings } = require('./previewProxy.cjs');
  assert.throws(() => previewSettings({ proxy: true, maxSide: 360, alphaView: 'bogus' }));
  for (const alphaView of ['grid', 'matte'])
    assert.equal(previewSettings({ proxy: true, maxSide: 360, alphaView }).alphaView, alphaView);
  const matte = graphicPixels(context, canvas, {}, {}, false, 'matte').pixel;
  const grid = graphicPixels(context, canvas, {}, {}, false, 'grid').pixel;
  const base = graphicPixels(context, canvas).pixel;
  assert.ok(matte(4, 96, 64).every((value) => value >= 123 && value <= 132));
  assert.ok(matte(0, 96, 64).every((value) => value < 4));
  assert.ok(Math.abs(grid(3, 3, 2)[0] - grid(3, 15, 2)[0]) > 10);
  assert.ok(grid(3, 96, 64)[0] > 140 && grid(3, 96, 64)[1] > 10);
  assert.ok(base(3, 3, 2).every((value) => value < 5));
});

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

test('透明素材和色键片段不经过有损预览代理，保留原始采样相位', async (context) => {
  const { encodeSubjectFrame } = require('./runtime/subjectMask.js');
  const subjectMask = {
    version: 1,
    width: 16,
    height: 16,
    mode: 'cutout',
    inverted: false,
    feather: 0,
    start: 0,
    frames: Array(30).fill(encodeSubjectFrame(new Uint8Array(256).fill(200))),
  };
  const { root, asset } = nestedRender(context);
  const movie = asset('green', 300);
  const signal = AbortSignal.timeout(12000);
  for (const [pix_fmt, effects] of [
    ['yuva444p12le', undefined],
    ['rgba', undefined],
    ['gbrap10le', undefined],
    ['yuv420p', { chroma: '#00ff00' }],
    ['yuv420p', { alphaMode: 'premultiplied' }],
    ['yuv420p', { subjectMask }],
  ]) {
    const source = {
      timeline: { ...timeline, clips: [{ ...clip, effects }] },
      assets: { red: movie },
      editing: normalizeEditing(),
    };
    const probes = new Map([
      [
        'red',
        [
          {
            codec_type: 'video',
            pix_fmt,
            width: 192,
            height: 128,
            start_time: '0',
            r_frame_rate: '24/1',
            avg_frame_rate: '24/1',
          },
          { codec_type: 'audio', channels: 1 },
        ],
      ],
    ]);
    const session = createPreviewSession(source, probes, {
      settings: { proxy: true, maxSide: 360 },
      total: 30,
      work: root,
      signal,
      report() {},
      originals: snapshotPreviewSources(source),
    });
    try {
      const prepared = await session.prepare();
      assert.equal(prepared.job.timeline.clips[0].asset, 'red');
      assert.equal(prepared.job.assets.red.path, movie.path);
    } finally {
      await session.stop();
      session.cleanup();
    }
  }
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
