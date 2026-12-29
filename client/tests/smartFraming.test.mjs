// 使用离线画面和实际取景分析器核对时间范围、画幅与主体保护。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { emptyTimeline } from '../src/domain/timeline/index.ts';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@/native')
      return {
        url: 'data:text/javascript,export function invoke(name,args){return window.__TAURI__.core.invoke(name,args)}',
        shortCircuit: true,
      };
    if (name.startsWith('@/')) {
      const url = new URL('../src/' + name.slice(2) + '.ts', import.meta.url);
      return next(
        existsSync(url) ? url.href : new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href,
        context
      );
    }
    return next(name, context);
  },
});
const { framingSuggestion, suggestFraming } = await import('@/pages/smartEdit/lib/smartFraming').finally(() =>
  hooks.deregister()
);
const { detailFocus, sampleFrames } = await import('../../packages/renderer/framing.cjs');
const delivery = { width: 360, height: 640, start: 30, end: 180, x: 0.5, y: 0.5 };
const source = { width: 640, height: 360 };
const face = (x, y = 0.2, width = 0.16, height = 0.22) => ({ x, y, width, height });
const inputs = (groups, focus = 0.14, confidence = 0.9) => ({
  frames: 200,
  framing: {
    width: 240,
    height: 136,
    samples: groups.map((faces, i) => ({ frame: 40 + i * 25, focus, confidence, faces })),
  },
});
const propose = (payload) => framingSuggestion(payload, source, delivery, 200);
test('人物出现在右侧，优先看脸而非背景纹理，容忍单次误检', () => {
  const result = propose(inputs([[face(0.68)], [face(0.03)], [face(0.7)], [face(0.69)], [face(0.705)]]));
  assert.equal(result.method, 'face');
  assert.ok(result.offset > 0.82 && result.offset < 1);
  assert.ok(result.confidence > 0.5);
  assert.equal(result.samples, 5);
});
test('上下取景留出头顶，脸部贴底时将取景框限制在画布内', () => {
  const result = framingSuggestion(
    inputs([[face(0.4, 0.76, 0.12, 0.15)], [face(0.4, 0.78, 0.12, 0.15)], [face(0.4, 0.76, 0.12, 0.15)]]),
    delivery,
    { ...delivery, ...source },
    200
  );
  assert.equal(result.method, 'face');
  assert.ok(result.offset > 0.9 && result.offset <= 1);
});
test('多人同框兼顾完整边界，无法同时保留时提示，绝不把中心选在两人间的空白', () => {
  const both = propose(inputs(Array(4).fill([face(0.51, 0.2, 0.09), face(0.65, 0.26, 0.1)])));
  assert.equal(both.clipped, false);
  const far = propose(inputs(Array(4).fill([face(0.01), face(0.82)])));
  assert.equal(far.clipped, true);
  assert.ok(far.method === 'uncertain' || far.offset < 0.22 || far.offset > 0.78);
});
test('无脸时按稳定细节取景，纯色或左右跳动时保留原位置', () => {
  const plain = inputs([[], [], []], 0.5, 0);
  assert.equal(propose(plain).method, 'uncertain');
  assert.equal(propose(inputs([[], [], []], 0.8)).method, 'detail');
  const jump = inputs([[], [], [], []]);
  jump.framing.samples[1].focus = 0.9;
  jump.framing.samples[3].focus = 0.9;
  assert.equal(propose(jump).method, 'uncertain');
  assert.equal(framingSuggestion(plain, source, { ...delivery, x: 0.29 }, 200).offset, 0.29);
});
test('帧数、范围、时间顺序、非有限值与未脱敏的分析结果必须被拒绝', () => {
  for (const mutate of [
    (p) => p.frames++,
    (p) => (p.framing.samples[0].frame = 29),
    (p) => (p.framing.samples[1].frame = 180),
    (p) => p.framing.samples.reverse(),
    (p) => (p.framing.samples[0].image = 'sensitive'),
    (p) => (p.framing.samples[0].focus = NaN),
    (p) => (p.framing.samples[0].confidence = 1.01),
    (p) => (p.framing.samples[0].faces = [face(0.9)]),
    (p) => (p.framing.samples = []),
  ]) {
    const p = inputs([[], []]);
    mutate(p);
    assert.throws(() => propose(p));
  }
});
test('采样点在半开区间内且数量有界，单帧可用', () => {
  assert.deepEqual(sampleFrames(14, 15), [14]);
  const points = sampleFrames(380, 300000);
  assert.equal(points.length, 30);
  assert.ok(points.every((v, i) => v >= 380 && v < 300000 && (!i || v > points[i - 1])));
});
test('灰度边缘和局部运动能聚焦右侧主体，纯色、贯穿整幅的平行边不误判', () => {
  const w = 160,
    h = 90,
    raw = Buffer.alloc(w * h, 32);
  assert.equal(detailFocus(raw, w, h, 'x', 0.32).confidence, 0);
  for (let y = 20; y < 70; y++) for (let x = 110; x < 138; x++) raw[y * w + x] = (x + y) % 6 < 3 ? 230 : 20;
  const detail = detailFocus(raw, w, h, 'x', 0.32);
  assert.ok(detail.focus > 0.68);
  assert.ok(detail.confidence > 0.4);
  for (let y = 0; y < h; y++) raw.fill(y < 50 ? 0 : 255, y * w, (y + 1) * w);
  assert.equal(detailFocus(raw, w, h, 'x', 0.32).confidence, 0);
});
test('导出画幅未变或操作已取消时不启动媒体任务', async () => {
  const app = { timeMap: { duration: 10 }, timeline: source };
  await assert.rejects(
    suggestFraming(app, { ...delivery, ...source }, new AbortController().signal, () => {}),
    /画幅/
  );
  await assert.rejects(
    suggestFraming(app, delivery, AbortSignal.abort(), () => {}),
    { name: 'AbortError' }
  );
});
test('真实渲染只取入出点之间的帧，普通审片带规则摘要且没有图像载荷', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'framing-case-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const input = join(work, 'sample.mp4');
  const command = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  try {
    execFileSync(command, ['-version']);
  } catch (e) {
    if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1') throw e;
    return t.skip('缺少本机媒体组件');
  }
  execFileSync(command, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    "color=black:s=320x180:d=4:r=30,drawbox=x=20:y=40:w=50:h=90:color=white:t=fill:enable='lt(n,60)',drawbox=x=245:y=40:w=50:h=90:color=white:t=fill:enable='gte(n,60)'",
    '-c:v',
    'libx264',
    input,
  ]);
  const timeline = {
    ...emptyTimeline(),
    width: 320,
    height: 180,
    clips: [
      {
        id: 'talk',
        track: 'v1',
        asset: 'main',
        in: 0,
        start: 0,
        duration: 120,
        volume_db: 0,
        fade_in: 0,
        fade_out: 0,
      },
    ],
  };
  const job = {
    schema_version: 1,
    kind: 'review-timeline',
    reviewKey: crypto.randomUUID(),
    timeline,
    assets: { main: { path: input, kind: 'video', has_audio: false, duration: 4 } },
    coverage: [{ startFrame: 0, endFrame: 120 }],
  };
  function run(options = {}) {
    const file = join(work, 'job.json');
    writeFileSync(file, JSON.stringify({ ...job, ...options }));
    const output = execFileSync(process.execPath, ['packages/renderer/cli.cjs', '--job', file], {
      env: {
        ...process.env,
        LIKEAI_WORK_DIR: join(work, 'scratch'),
        LIKEAI_MEDIA_CACHE_DIR: join(work, 'cache'),
      },
      input: '',
      encoding: 'utf8',
      maxBuffer: 6000000,
      timeout: 60000,
    });
    return JSON.parse(output.trim().split('\n').at(-1));
  }
  const opts = { framing: true, axis: 'x', visible: 0.32, coverage: [{ startFrame: 60, endFrame: 120 }] };
  const result = run(opts);
  assert.equal(result.frames, 120);
  assert.ok(
    result.framing.samples.every(
      (p) =>
        p.frame >= 60 &&
        p.focus > 0.7 &&
        Buffer.from(p.image, 'base64').length === result.framing.width * result.framing.height
    )
  );
  const normal = run();
  assert.equal(normal.framing, undefined);
  assert.equal(normal.quality.frames, 120);
  assert.ok(normal.quality.checks.includes('picture'));
  assert.equal(run({ coverage: opts.coverage }).quality, undefined);
  assert.throws(() => run({ ...opts, visible: 0 }));
  assert.deepEqual(readdirSync(join(work, 'scratch')), []);
});

test('连续单人移动生成相对选区的轨迹，稳定镜头、跳切、多人不能触发跟随', () => {
  const moving = propose(inputs([0.1, 0.18, 0.26, 0.34, 0.42, 0.5].map((x) => [face(x)])));
  assert.equal(moving.method, 'face');
  assert.ok(moving.follow);
  assert.equal(moving.follow.axis, 'x');
  assert.equal(moving.follow.points[0].frame, 10);
  assert.ok(moving.follow.points.at(-1).offset > 0.5);
  for (const xs of [
    [0.11, 0.112, 0.108, 0.119],
    [0.1, 0.1, 0.66, 0.66],
  ])
    assert.equal(propose(inputs(xs.map((x) => [face(x)]))).follow, undefined);
  assert.equal(propose(inputs(Array(5).fill([face(0.3), face(0.52)]))).follow, undefined);
});

test('实时跟随与导出采用同一帧插值，拒绝无效轨迹、错误轴或选区外关键帧', async () => {
  const { planDelivery, followOffset } = await import('../src/domain/delivery/index.ts');
  const follow = {
    axis: 'x',
    points: [
      { frame: 1, offset: 0.2 },
      { frame: 21, offset: 0.8 },
    ],
  };
  const plan = (value) =>
    planDelivery(
      { ...source, fps: 30 },
      5,
      { start: 30, end: 60 },
      { rangeOnly: true, size: delivery, offset: 0.2, follow: value }
    );
  const result = plan(follow);
  assert.deepEqual(result.value.follow, follow);
  assert.equal(followOffset(follow, 11), 0.5);
  assert.equal(followOffset(follow, -1), 0.2);
  assert.equal(followOffset(follow, 30), 0.8);
  for (const value of [
    { ...follow, axis: 'y' },
    { ...follow, points: [] },
    { ...follow, points: follow.points.slice().reverse() },
    { ...follow, points: [...follow.points, { frame: 30, offset: 0.5 }] },
    { ...follow, points: [...follow.points, { frame: 29, offset: Infinity }] },
  ])
    assert.ok(plan(value).problem);
});
