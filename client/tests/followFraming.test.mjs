// 在合成的亮度渐变画面上解码取景中心，核对选区时钟、缓存及成片风险。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/packages/')) return next(name, context);
    return next(new URL('../../' + name.slice(2), import.meta.url).href, context);
  },
});
const { deliveryFilters } = await import('@/packages/renderer/delivery.cjs');
const { contextSignals } = await import('@/packages/renderer/qualityContext.cjs');
const { planRange } = await import('@/packages/renderer/timelineExport.cjs');
const { runTimeline } = await import('@/packages/renderer/timeline-run.cjs').finally(() =>
  hooks.deregister()
);

const points = [
  { frame: 6, offset: 0 },
  { frame: 30, offset: 1 },
  { frame: 54, offset: 0 },
];
const delivery = { width: 64, height: 64, x: 0.5, y: 0.5, start: 15, end: 75, follow: { axis: 'x', points } };
const clip = {
  id: 'shot',
  track: 'v',
  asset: 'source',
  start: 0,
  in: 0,
  duration: 180,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const timeline = {
  version: 1,
  width: 192,
  height: 64,
  fps: 30,
  tracks: [{ id: 'v', kind: 'video' }],
  clips: [clip],
};
const doubleSpeed = { automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } };

test('跟随仅允许视频、指定轴和 2 至 30 个选区内有序数值点，拒绝多余字段和滤镜文本', () => {
  const check = (follow, profile) => deliveryFilters({ ...delivery, follow, profile }, 90);
  const start = { frame: 0, offset: 0 };
  const last = { frame: 59, offset: 1 };
  const valid = { axis: 'y', points: [start, last] };
  assert.doesNotThrow(() => check(valid));
  for (const kind of ['audio', 'subtitles']) assert.throws(() => check(valid, { kind }));
  for (const invalid of [
    null,
    [],
    {},
    { ...valid, axis: 'x:0,scale=2:2' },
    { ...valid, extra: 0 },
    { ...valid, points: '0,1' },
    { ...valid, points: [start] },
    { ...valid, points: Array.from({ length: 31 }, (_, frame) => ({ frame, offset: 0 })) },
  ])
    assert.throws(() => check(invalid));
  for (const point of [
    null,
    { ...last, extra: 1 },
    { ...last, frame: '1,scale=1:1' },
    { ...last, frame: 0 },
    { ...last, frame: -1 },
    { ...last, frame: 1.5 },
    { ...last, frame: 60 },
    { ...last, offset: -0.01 },
    { ...last, offset: 1.01 },
    { ...last, offset: NaN },
    { ...last, offset: Infinity },
    { ...last, offset: "0',hflip" },
  ])
    assert.throws(() => check({ ...valid, points: [start, point] }));
  assert.throws(() => check({ ...valid, points: [last, start] }));
});

test('分段帧号只接受 0 到工程总帧数之间的整数，默认从零开始', () => {
  assert.deepEqual(deliveryFilters(delivery, 90), deliveryFilters(delivery, 90, 0));
  assert.doesNotThrow(() => deliveryFilters(delivery, 90, 90));
  for (const start of [-1, 91, 0.5, NaN, Infinity, null, '1,scale=2:2']) {
    assert.throws(() => deliveryFilters(delivery, 90, start));
  }
});

test('选区归零只平移入出点，保留交付缓存中的跟随参数并保持原工程不变', () => {
  const job = {
    timeline,
    subtitles: false,
    assets: { source: { kind: 'video', duration: 6 } },
    editing: { automation: { version: 1, points: [] } },
    delivery,
  };
  const original = structuredClone(job);
  const probes = new Map([
    ['source', [{ codec_type: 'video', avg_frame_rate: '30/1', r_frame_rate: '30/1' }]],
  ]);
  const selected = planRange(job, probes, 180, () => {});
  assert.deepEqual(selected.delivery, { ...job.delivery, start: 0, end: 60 });
  assert.deepEqual(job, original);
});

test('动态取景移至两端时，未指定主体位置的片段不因画面中心移出而误报', () => {
  const job = { timeline, editing: { ...doubleSpeed, captions: [] }, delivery };
  for (const effects of [
    undefined,
    { fit: 'cover', x: 0 },
    { scale: 200 },
    { keyframes: { x: [{ frame: 0, value: 0 }] } },
    { disabled: true, x: 60 },
  ]) {
    const current = { ...job, timeline: { ...timeline, clips: [{ ...clip, effects }] } };
    const { issues } = contextSignals({ job: current, fps: 30, offset: 15, frames: 60, sourceTotal: 180 });
    assert.deepEqual(issues, []);
  }
});

test('明确的片段焦点按选区内 30 fps 取景位置复核，风险返回成片帧号', () => {
  const focused = { ...timeline, clips: [{ ...clip, effects: { fit: 'cover', x: -50 } }] };
  const job = { timeline: focused, editing: { ...doubleSpeed, captions: [] }, delivery };
  for (const [fps, startFrame, endFrame] of [
    [24, 12, 38],
    [30, 15, 48],
    [60, 30, 96],
  ]) {
    const { issues } = contextSignals({ job, fps, offset: 15, frames: fps * 2, sourceTotal: 180 });
    assert.deepEqual(issues, [{ kind: 'crop_risk', startFrame, endFrame, severity: 'review' }], String(fps));
  }
});

function renderGradient(t, vertical = false) {
  const workDir = mkdtempSync(join(realpathSync(tmpdir()), 'lycheecut-follow-'));
  const previous = process.env.LIKEAI_MEDIA_CACHE_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.LIKEAI_MEDIA_CACHE_DIR;
    else process.env.LIKEAI_MEDIA_CACHE_DIR = previous;
    rmSync(workDir, { recursive: true, force: true });
  });
  process.env.LIKEAI_MEDIA_CACHE_DIR = join(workDir, 'cache');
  const source = join(workDir, 'gradient.mp4');
  const ffmpeg = (...args) =>
    execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args], {
      cwd: workDir,
      timeout: 30000,
    });
  const picture = vertical
    ? { ...timeline, width: 64, height: 192, clips: [{ ...clip, duration: 600 }] }
    : timeline;
  const seconds = picture.clips[0].duration / 30;
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    `nullsrc=s=${picture.width}x${picture.height}:r=30:d=${seconds},geq=lum=16+${vertical ? 'Y' : 'X'}:cb=128:cr=128`,
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=48000:cl=stereo:d=${seconds}`,
    '-c:v',
    'libx264',
    '-crf',
    '0',
    '-c:a',
    'aac',
    source
  );
  const render = async (name, settings, editing = {}) => {
    const path = join(workDir, name + '.mp4');
    const stages = new Set();
    let result;
    const job = {
      kind: 'timeline',
      timeline: picture,
      editing,
      subtitles: false,
      preferFfmpeg: true,
      assets: { source: { kind: 'video', path: source } },
      delivery: settings,
      output: { path },
    };
    await runTimeline(structuredClone(job), {
      workDir,
      preview: false,
      signal: AbortSignal.timeout(30000),
      emit(type, value) {
        if (type === 'result') result = value;
        else stages.add(value.stage);
      },
    });
    const pixels = ffmpeg('-i', path, '-vf', 'crop=2:2:32:32,format=gray', '-f', 'rawvideo', 'pipe:1');
    assert.equal(pixels.length, result.verifiedFrames * 4);
    // 取景中心从第 32 像素移到第 160 像素。解码灰度从电视范围映射到 0..255。
    const check = (frame, offset) => {
      const actual = pixels[frame * 4];
      const expected = ((32 + 128 * offset) * 255) / 219;
      assert.ok(Math.abs(actual - expected) < 7, `${name} 帧 ${frame} 亮度 ${actual}，期望 ${expected}`);
    };
    return { check, stages, result };
  };
  return { render, ffmpeg, source };
}

test('普通交付与自定义编码在选区归零和整片先裁后截两条路径上保持同一运动', async (t) => {
  const { render } = renderGradient(t);
  for (const fps of [30, 24, 25, 50, 60]) {
    const profile = { kind: 'video', codec: 'h264', container: 'mp4', fps, audio: 'none', encoder: 'cpu' };
    const settings = fps === 30 ? delivery : { ...delivery, profile };
    const sliced = fps === 30 || fps === 25 || fps === 60;
    const { check, stages, result } = await render(String(fps), settings, sliced ? {} : doubleSpeed);
    assert.equal(stages.has('range-render'), sliced);
    assert.equal(result.verifiedFrames, fps * 2);
    assert.equal(result.quality.offset, 15);
    assert.ok(!result.quality.issues.some((issue) => issue.kind === 'crop_risk'));
    check(0, 0);
    check(Math.round(fps * 0.6), 0.5);
    check(fps, 1);
    check(Math.round(fps * 1.4), 0.5);
    check(2 * fps - 1, 0);
  }
  await render('master', undefined, doubleSpeed);
  const beforeTrim = await render('before-trim', delivery, doubleSpeed);
  assert.equal(beforeTrim.stages.has('range-render'), false);
  assert.ok(beforeTrim.stages.has('cache-hit'));
  beforeTrim.check(0, 0);
  beforeTrim.check(30, 1);
  const reversed = points.map(({ frame, offset }) => ({ frame, offset: 1 - offset }));
  const changed = await render('changed', { ...delivery, follow: { axis: 'x', points: reversed } });
  changed.check(0, 1);
  changed.check(30, 0);
  const repeated = await render('repeated', delivery);
  assert.ok(repeated.stages.has('cache-hit'));
  repeated.check(30, 1);
});

test('纵向 30 个点分两次裁切，拼接后与整片逐帧一致，选区和分段偏移可叠加', async (t) => {
  const { ffmpeg, source, render } = renderGradient(t, true);
  const points = Array.from({ length: 30 }, (_, index) => ({ frame: 10 + 20 * index, offset: index / 29 }));
  const vertical = { ...delivery, start: 0, end: 600, follow: { axis: 'y', points } };
  const crop = (length, segmentStart, start = 0) => {
    const settings = { ...vertical, start, end: start + 600 };
    const { video } = deliveryFilters(settings, settings.end, segmentStart);
    return ffmpeg(
      '-i',
      source,
      '-vf',
      [...video, 'crop=2:2:32:32', 'format=gray'].join(','),
      '-frames:v',
      String(length),
      '-f',
      'rawvideo',
      'pipe:1'
    );
  };
  const full = crop(600, 0);
  assert.equal(full.length, 600 * 4);
  assert.ok(full[0] < 45 && full.at(-1) > 180);
  const next = crop(300, 300);
  assert.ok(Buffer.concat([crop(300, 0), next]).equals(full));
  assert.ok(crop(300, 315, 15).equals(next));
  const { check, result } = await render('vertical', vertical);
  assert.equal(result.path, 'ffmpeg-segments');
  assert.equal(result.total_chunks, 2);
  check(299, 0.5);
  check(300, 0.5);
  check(599, 1);
});
