// 真实编解码回归，工作目录中的所有素材和媒体缓存随测试销毁。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  realpathSync,
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { PassThrough } from 'node:stream';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/packages/')) return next(name, context);
    return next(new URL('../../' + name.slice(2), import.meta.url).href, context);
  },
});
const { runTimeline, inspectAssets } = await import('@/packages/renderer/timeline-run.cjs');
const { normalizeEditing } = await import('@/packages/renderer/runtime/editing.js');
const { segmentPlan } = await import('@/packages/renderer/timelineSegments.cjs');
const { createPreviewSession, snapshotPreviewSources } =
  await import('@/packages/renderer/previewProxy.cjs').finally(() => hooks.deregister());
const ff = (...args) =>
  execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', ...args], {
    timeout: 35000,
  });
function media(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'lychee-timeline-'));
  const cache = join(root, 'cache');
  const before = process.env.LIKEAI_MEDIA_CACHE_DIR;
  process.env.LIKEAI_MEDIA_CACHE_DIR = cache;
  t.after(() => {
    if (before === undefined) delete process.env.LIKEAI_MEDIA_CACHE_DIR;
    else process.env.LIKEAI_MEDIA_CACHE_DIR = before;
    rmSync(root, { recursive: true, force: true });
  });
  const file = join(root, 'source.mp4');
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=192x108:r=30:d=24',
    '-f',
    'lavfi',
    '-i',
    'sine=sample_rate=48000:frequency=770:duration=24',
    '-c:v',
    'libx264',
    '-x264-params',
    'colorprim=bt709:transfer=bt709:colormatrix=bt709',
    '-ac',
    '2',
    '-c:a',
    'aac',
    file
  );
  const job = {
    kind: 'timeline',
    timeline: {
      version: 1,
      width: 192,
      height: 108,
      fps: 30,
      tracks: [{ id: 'v', kind: 'video' }],
      clips: [0, 1, 2].map((i) => ({
        id: 'clip' + i,
        asset: 'cam',
        track: 'v',
        start: i * 240,
        in: i * 240,
        duration: 240,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      })),
    },
    editing: {
      captions: [
        { start: 1, end: 4, text: 'Hello' },
        { start: 9, end: 11, text: 'Hello B' },
      ],
    },
    assets: { cam: { kind: 'video', path: file } },
    verifyMovie: true,
    subtitles: true,
  };
  async function render(name, overrides = {}, after = () => {}) {
    const output = { path: join(root, name + '.mp4') };
    const stages = [];
    const controller = new AbortController();
    let result;
    try {
      await runTimeline(
        { ...structuredClone(job), ...overrides, output },
        {
          workDir: root,
          preview: false,
          signal: controller.signal,
          emit(type, value) {
            if (type === 'result') result = value;
            if (type === 'progress') {
              stages.push(value.stage);
              after(value, controller);
            }
          },
        }
      );
    } catch (error) {
      assert.equal(existsSync(output.path), false);
      throw error;
    }
    return { ...result, stages };
  }
  return { root, cache, job, file, render };
}
const videoHash = (file) => ff('-i', file, '-map', '0:v:0', '-c:v', 'copy', '-f', 'hash', '-').toString();
test('选区仅渲染需要的帧，字幕与最终交付一次合成，校验发布前可取消', async (t) => {
  const { render } = media(t);
  const delivery = { width: 108, height: 192, x: 0.5, y: 0.5, start: 270, end: 330 };
  const opts = { verifyMovie: false, delivery };
  const part = await render('part', opts);
  assert.equal(part.verifiedFrames, 60);
  assert.ok(part.stages.includes('range-render'));
  assert.ok(part.stages.includes('verify-decode'));
  assert.ok(!part.stages.includes('caption-encode'));
  assert.equal(part.subtitle_pass, true);
  await assert.rejects(
    render('aborted', opts, (event, controller) => {
      if (event.stage === 'verify-hash') controller.abort();
    })
  );
  const resized = await render('resized', { ...opts, delivery: { ...delivery, width: 192, height: 108 } });
  assert.notEqual(resized.verifiedSha256, part.verifiedSha256);
});
test('取消时保留完整分段，续渲自动校验，局部字幕和素材变动只重做相关区段', async (t) => {
  const { render, job, cache } = media(t);
  await assert.rejects(
    render('pause', {}, (event, controller) => {
      if (event.completed_chunks === 1) controller.abort();
    })
  );
  const done = await render('resume');
  assert.equal(done.verifiedFrames, 720);
  assert.equal(done.reused_chunks, 1);
  assert.ok(done.total_chunks >= 2);
  assert.ok(done.stages.includes('segment-join'));
  const copy = await render('again');
  assert.equal(done.verifiedSha256, copy.verifiedSha256);
  assert.ok(copy.stages.includes('cache-hit'));
  assert.ok(!copy.stages.includes('segment-join'));
  const editing = structuredClone(job.editing);
  editing.captions[0].text = 'Welcome';
  const changed = await render('sub', { editing });
  assert.equal(changed.reused_chunks, done.total_chunks - 1);
  assert.notEqual(done.verifiedSha256, changed.verifiedSha256);
  const timeline = structuredClone(job.timeline);
  timeline.clips[0].in = 12;
  const recut = await render('cut', { timeline });
  assert.ok(recut.reused_chunks >= 1);
  assert.notEqual(recut.verifiedSha256, done.verifiedSha256);
  const chunks = readdirSync(cache)
    .filter((name) => name.startsWith('entry-'))
    .map((name) => join(cache, name))
    .filter((dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'))).diagnostics?.segment === true);
  assert.ok(chunks.length >= done.total_chunks);
  for (const dir of chunks) writeFileSync(join(dir, 'output.mp4'), 'invalid');
  timeline.clips[0].in = 20;
  const repaired = await render('repair', { timeline });
  assert.equal(repaired.reused_chunks, 0);
  assert.equal(repaired.verifiedFrames, 720);
});
test('只改响度复制缓存画面，静音和原画幅均核验，整段直出不重编码', async (t) => {
  const { job, render, file } = media(t);
  const timeline = { ...job.timeline, clips: [{ ...job.timeline.clips[0], duration: 720 }] };
  const base = await render('identity', { timeline, subtitles: false });
  assert.equal(videoHash(base.output_path), videoHash(file));
  const delivery = { width: 192, height: 108, start: 0, end: 720, x: 0.5, y: 0.5, loudness: -16 };
  const loud = await render('loud', { timeline, subtitles: false, verifyMovie: false, delivery });
  assert.equal(loud.verifiedFrames, 720);
  assert.equal(videoHash(loud.output_path), videoHash(file));
  const silent = await render('silent', {
    timeline: { ...timeline, master: { muted: true } },
    subtitles: false,
    verifyMovie: false,
  });
  assert.equal(silent.verifiedFrames, 720);
  assert.ok(silent.stages.includes('verify-hash'));
});

test('只做混音或换配乐时直接复用完整视频流，画面变化时不可套用', async (t) => {
  const { job, root, render, file } = media(t);
  const audio = join(root, 'voice.wav');
  ff('-f', 'lavfi', '-i', 'sine=frequency=391:duration=24:sample_rate=48000', audio);
  const original = { ...job.timeline.clips[0], duration: 720, audioMuted: true };
  const timeline = {
    ...job.timeline,
    tracks: [...job.timeline.tracks, { kind: 'audio', id: 'a' }],
    clips: [original, { ...original, id: 'music', asset: 'music', track: 'a', audioMuted: false }],
  };
  const options = {
    subtitles: false,
    timeline,
    assets: { ...job.assets, music: { kind: 'audio', path: audio } },
  };
  const mix = await render('mix', options);
  assert.equal(mix.backend, 'copy');
  assert.equal(videoHash(mix.output_path), videoHash(file));
  const hashAudio = (movie) => ff('-i', movie, '-map', '0:a:0', '-c:a', 'copy', '-f', 'hash', '-').toString();
  assert.notEqual(hashAudio(mix.output_path), hashAudio(file));
  original.effects = { opacity: 50 };
  const changed = await render('newPicture', options);
  assert.notEqual(videoHash(changed.output_path), videoHash(file));
});
test('多段复用保留跨界字幕，覆盖实拍轨和叠画的切点，画面流逐帧连续', async (t) => {
  const { job, render } = media(t);
  const timeline = {
    ...job.timeline,
    tracks: [...job.timeline.tracks, { kind: 'video', id: 'pip' }],
    clips: [
      ...job.timeline.clips,
      {
        ...job.timeline.clips[0],
        track: 'pip',
        id: 'inset',
        start: 270,
        duration: 60,
        effects: { scale: 35, x: 10, y: 30 },
      },
    ],
  };
  const result = await render('multi', { timeline });
  const second = await render('multiBare', { timeline, subtitles: false });
  assert.equal(result.verifiedFrames, 720);
  assert.equal(result.total_chunks, 3);
  const decode = (f) =>
    ff(
      '-i',
      f,
      '-vf',
      'trim=start_frame=260:end_frame=341,setpts=PTS-STARTPTS,scale=96:54',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-'
    );
  const withText = decode(result.output_path),
    without = decode(second.output_path);
  const size = 96 * 54;
  assert.equal(withText.length, 81 * size);
  const delta = (frame) => {
    const start = (frame - 260) * size;
    let total = 0;
    for (let off = start; off < start + size; off++) total += Math.abs(withText[off] - without[off]);
    return total / size;
  };
  assert.ok(
    Math.min(...[273, 299, 300, 301, 326].map(delta)) > Math.max(...[261, 266, 332, 337].map(delta)),
    '字幕应连续跨过分段边界'
  );
});

test('原片新增图文禁用直出和只混音路径，分段改色只重做覆盖区间', async (t) => {
  const { job, render, file } = media(t);
  const plate = {
    id: 'plate',
    kind: 'shape',
    shape: 'rectangle',
    color: '#ff0000',
    x: 50,
    y: 50,
    width: 100,
    height: 100,
    opacity: 100,
    start: 310,
    duration: 60,
  };
  const timeline = {
    ...job.timeline,
    clips: [{ ...job.timeline.clips[0], duration: 720 }],
    graphics: [plate],
  };
  const before = await render('graphic', { timeline, subtitles: false });
  assert.notEqual(videoHash(before.output_path), videoHash(file));
  assert.equal(before.total_chunks, 3);
  const frame = (output, index) => [
    ...ff(
      '-i',
      output,
      '-vf',
      'trim=start_frame=' + index + ',scale=1:1',
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-'
    ),
  ];
  const [red, green, blue] = frame(before.output_path, 310);
  assert.ok(red > 220 && green < 20 && blue < 20);
  const changed = await render('graphicChanged', {
    timeline: { ...timeline, graphics: [{ ...plate, color: '#00ff00' }] },
    subtitles: false,
  });
  assert.equal(changed.reused_chunks, 2);
  assert.ok(frame(changed.output_path, 310)[1] > 220);
  assert.notEqual(before.verifiedSha256, changed.verifiedSha256);
});

test('纯图文长片保留黑底静音和末帧，选区切入动画时按整片时钟交付', async (t) => {
  const { job, render } = media(t);
  const plate = {
    id: 'plate',
    kind: 'shape',
    shape: 'rectangle',
    color: '#ff0000',
    x: 50,
    y: 50,
    width: 100,
    height: 100,
    opacity: 100,
    start: 0,
    duration: 610,
    entrance: 'fade',
    exit: 'fade',
    motionFrames: 10,
  };
  const timeline = { ...job.timeline, clips: [], graphics: [plate] };
  const options = { assets: {}, timeline, subtitles: false, verifyMovie: false };
  const result = await render('graphicOnly', options);
  assert.equal(result.verifiedFrames, 610);
  assert.equal(result.total_chunks, 3);
  const delivery = { width: 192, height: 108, x: 0.5, y: 0.5, start: 602, end: 607 };
  const part = await render('graphicRange', { ...options, delivery });
  assert.equal(part.verifiedFrames, 5);
  const gray = (output) =>
    ff('-i', output, '-an', '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-');
  const samples = gray(part.output_path);
  assert.ok(samples[0] > samples[4] + 20);
  const all = gray(result.output_path);
  assert.equal(all.length, 610);
  assert.ok(all[0] < 8 && all[609] < 8 && all[300] > 65);
  assert.ok(samples.every((value, index) => Math.abs(value - all[602 + index]) < 6));
});

test('附加字幕覆盖图文，跨段保持全片时码，修改文字只使对应缓存失效', async (t) => {
  const { job, render } = media(t);
  const plate = {
    id: 'plate',
    kind: 'shape',
    shape: 'rectangle',
    color: '#0000ff',
    x: 50,
    y: 50,
    width: 100,
    height: 100,
    opacity: 100,
    start: 0,
    duration: 630,
  };
  const timeline = { ...job.timeline, clips: [], graphics: [plate] };
  const editing = {
    captions: [],
    caption_primary_enabled: false,
    caption_style: { x: 50, y: 50, font_size: 32, outline_width: 1 },
    caption_tracks: [
      {
        id: 'en',
        language: 'en',
        label: 'English',
        enabled: true,
        captions: [{ start: 11, end: 12, text: 'NINTH' }],
      },
    ],
  };
  const options = { timeline, assets: {}, editing, subtitles: true, verifyMovie: false };
  const first = await render('graphicSubtitle', options);
  const rows = (output) =>
    ff(
      '-i',
      output,
      '-an',
      '-vf',
      'trim=start_frame=329:end_frame=361,setpts=PTS-STARTPTS,scale=96:54',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-'
    );
  const pixels = rows(first.output_path);
  const hasText = (offset) =>
    pixels.subarray(offset * 96 * 54, (offset + 1) * 96 * 54).some((value) => value > 130);
  assert.deepEqual([0, 1, 30, 31].map(hasText), [false, true, true, false]);
  editing.caption_tracks[0].captions[0].text = 'NEW';
  const changed = await render('graphicSubtitleChanged', options);
  assert.equal(changed.reused_chunks, 2);
  assert.notDeepEqual(rows(changed.output_path), pixels);
});

test('原视频生成代理后保留独立 PNG，跨十秒切点的图片只进入前两个分段', async (t) => {
  const { job, root, file, render } = media(t);
  const logo = join(root, 'logo.png');
  ff('-f', 'lavfi', '-i', 'color=white:s=96x54,format=rgba', '-frames:v', '1', logo);
  job.assets.proxy_0 = { kind: 'image', path: logo };
  job.editing = normalizeEditing();
  job.subtitles = false;
  job.timeline.graphics = [
    {
      id: 'sticker',
      kind: 'image',
      asset: 'proxy_0',
      start: 298,
      duration: 5,
      x: 50,
      y: 50,
      width: 60,
      height: 60,
      opacity: 100,
    },
  ];
  const signal = AbortSignal.timeout(30000);
  const originals = snapshotPreviewSources(job);
  assert.deepEqual([...originals.keys()].sort(), [file, logo].sort());
  const probes = await inspectAssets(job.assets, signal, true);
  const parts = segmentPlan(job, 720, probes);
  assert.deepEqual(
    parts.map((part) => Object.keys(part.job.assets).sort()),
    [['cam', 'proxy_0'], ['cam', 'proxy_0'], ['cam']]
  );
  assert.deepEqual(
    parts.map((part) => part.job.timeline.graphics?.map(({ start, duration }) => [start, duration]) ?? []),
    [[[298, 2]], [[0, 3]], []]
  );
  const session = createPreviewSession(job, probes, {
    settings: { proxy: true, maxSide: 360 },
    total: 720,
    work: root,
    signal,
    originals,
    report() {},
  });
  const checkSticker = (movie, start) => {
    const values = ff(
      '-i',
      movie,
      '-an',
      '-vf',
      `trim=start_frame=${start}:end_frame=${start + 7},setpts=PTS-STARTPTS,crop=18:18:(iw-18)/2:(ih-18)/2,scale=1:1`,
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-'
    );
    assert.deepEqual(
      [...values].map((value) => value > 225),
      [false, true, true, true, true, true, false]
    );
  };
  try {
    assert.ok(session.windowed);
    const prepared = await session.prepare(parts[1].job);
    assert.equal(prepared.job.assets.proxy_0.path, logo);
    for (const clip of prepared.job.timeline.clips) {
      assert.notEqual(clip.asset, 'proxy_0');
      assert.notEqual(prepared.job.assets[clip.asset].path, file);
      assert.equal(prepared.job.assets[clip.asset].kind, 'video');
    }
    const window = await session.prerender(300, root, signal);
    assert.equal(window.start, 270);
    assert.equal(window.end, 360);
    const response = new PassThrough();
    const chunks = [];
    session.stream(297, response, root);
    for await (const chunk of response) chunks.push(chunk);
    const preview = join(root, 'preview.mp4');
    writeFileSync(preview, Buffer.concat(chunks));
    checkSticker(preview, 0);
  } finally {
    await session.stop();
    session.cleanup();
  }
  const output = await render('sticker');
  checkSticker(output.output_path, 297);
});
