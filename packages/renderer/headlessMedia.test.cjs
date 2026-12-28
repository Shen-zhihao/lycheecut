// 仅用隔离生成的色块、正弦和字幕运行无界面媒体工作进程，不连接桌面或 MCP 服务。
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { transcriptSource } = require('../editor-core/src/multitrack.ts');
const { runTimeline } = require('./timeline-run.cjs');
const { timelineBackend } = require('./clipRender.cjs');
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
  assert.equal(timelineBackend({ ...timeline, master: { gainDb: -3 } }).tool, 'ffmpeg');
  const selected = (await timelineCacheSpec(job, { duration: 1 }, root, signal, undefined, ff)).identity;
  const normal = (await timelineCacheSpec(job, { duration: 1 }, root, signal)).identity;
  assert.equal(selected.tool, toolIdentity(ff.exe));
  assert.notEqual(selected.purpose, normal.purpose);
});
