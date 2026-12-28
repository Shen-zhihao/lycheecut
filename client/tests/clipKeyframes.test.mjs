// 用合成色块与正弦波逐帧核对 FFmpeg 合成结果，所有媒体仅存在于本条测试的临时目录。
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRender, requiresEffects } from '../../packages/renderer/clipRender.cjs';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { sampleKeyframes } from '../../packages/renderer/runtime/clipKeyframes.js';

const width = 96,
  height = 64;
const clip = {
  id: 'first',
  track: 'v1',
  asset: 'media',
  start: 0,
  duration: 30,
  in: 0,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const track = { id: 'v1', kind: 'video', muted: false, hidden: false };
const base = { version: 1, width, height, fps: 30, tracks: [track], clips: [clip] };
const pair = (first, last, curve = 'linear', frame = 20) => [
  { frame: 0, value: first, curve },
  { frame, value: last },
];
const effect = (changes) => ({ ...base, clips: [{ ...clip, effects: changes }] });
const adjustment = (start, duration, effects) => ({
  id: 'layer_' + start,
  name: '调色',
  start,
  duration,
  effects,
});

test('局部采样的首末保持、左点插值、贝塞尔横轴求逆和空通道默认值', () => {
  assert.equal(sampleKeyframes(undefined, 0, -7), -7);
  assert.equal(sampleKeyframes([], 4, 19), 19);
  const points = [
    { frame: -6, value: -4 },
    { frame: 6, value: 20, curve: 'hold' },
    { frame: 11, value: 80 },
  ];
  assert.deepEqual(
    [-8, 0, 6, 10.99, 11, 28].map((frame) => sampleKeyframes(points, frame, 0)),
    [-4, 8, 20, 20, 80, 80]
  );
  const bezier = pair(0, 100, 'bezier');
  assert.ok(Math.abs(sampleKeyframes(bezier, 10, 100) - 80.24) < 0.01);
  bezier[0].ease = [0, 0, 0, 1];
  assert.ok(Math.abs(sampleKeyframes(bezier, 2.5, 0) - 50) < 0.001);
  assert.equal(sampleKeyframes(bezier, 0, 100), 0);
  assert.equal(sampleKeyframes(bezier, 20, 0), 100);
});

test('新时钟和开启的调整层强制进入逐段合成，禁用配置保持旧路径', () => {
  assert.equal(requiresEffects(base), false);
  assert.equal(requiresEffects({ ...base, clips: [{ ...clip, sourceDuration: 45 }] }), true);
  assert.equal(requiresEffects(effect({ keyframes: { volume: pair(0, -6) } })), true);
  assert.equal(requiresEffects(effect({ disabled: true, keyframes: { x: pair(0, 100) } })), false);
  const layer = adjustment(0, 20, { grain: 20 });
  assert.equal(requiresEffects({ ...base, adjustments: [layer] }), true);
  assert.equal(requiresEffects({ ...base, adjustments: [{ ...layer, disabled: true }] }), false);
  assert.equal(
    requiresEffects({ ...base, adjustments: [adjustment(0, 10, { disabled: true, grain: 20 })] }),
    false
  );
});

function fixture(context, picture = 'color=white:s=96x64:r=30:d=3') {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'cc-keyframes-'));
  context.after(() => rmSync(work, { force: true, recursive: true }));
  function ffmpeg(args) {
    const result = spawnSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', args, {
      cwd: work,
      timeout: 20000,
      maxBuffer: 12 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr.toString().slice(-1024));
    return result.stdout;
  }
  const path = join(work, 'source.mkv');
  ffmpeg([
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    picture,
    '-f',
    'lavfi',
    '-i',
    'sine=f=600:r=48000:d=3',
    '-c:v',
    'ffv1',
    '-c:a',
    'pcm_s16le',
    path,
  ]);
  const assets = { media: { path, kind: 'video', duration: 3 } };
  const probes = new Map([['media', [{ codec_type: 'video' }, { codec_type: 'audio' }]]]);
  let serial = 0;
  return (timeline, { speed = 1, analysis = false, preview = false, encode = false } = {}) => {
    const duration = Math.max(...timeline.clips.map((item) => item.start + item.duration)) / 30;
    const map = createTimeMap({ version: 1, points: [{ at: 0, speed, gain: 1 }] }, duration);
    const frames = Math.max(1, Math.round(map.duration * (analysis ? 15 : 30)));
    const builder = makeRender({ timeline, assets }, probes, map, frames, { work, preview, analysis });
    const name = join(work, 'result-' + ++serial);
    const args = builder(0, name + '.mp4');
    if (encode) ffmpeg(args);
    // 直接读同一滤镜图的无损输出，隔离有损编码及相邻帧参考对边缘像素的影响。
    const input = encode ? ['-v', 'error', '-i', name + '.mp4'] : args.slice(0, args.indexOf('-map'));
    const pixels = ffmpeg([
      ...input,
      '-map',
      encode ? '0:v:0' : '[video]',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
      '-map',
      encode ? '0:a:0' : '[audio]',
      '-ac',
      '1',
      '-ar',
      '48000',
      '-f',
      'f32le',
      name + '.pcm',
    ]);
    const bytes = width * height * 3;
    assert.equal(pixels.length, frames * bytes);
    const pcm = readFileSync(name + '.pcm');
    const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
    return {
      samples,
      frames,
      graphFile: args.includes('-/filter_complex'),
      frame: (index) => pixels.subarray(index * bytes, (index + 1) * bytes),
      pixel(index, x = width / 2, y = height / 2) {
        const offset = index * bytes + (width * y + x) * 3;
        return [...pixels.subarray(offset, offset + 3)];
      },
      level(index) {
        const row = samples.subarray(index * 1600, (index + 1) * 1600);
        return 10 * Math.log10(row.reduce((sum, sample) => sum + sample * sample, 0) / row.length);
      },
    };
  };
}

test('关键帧和调整层拒绝越界、乱序、无效缓动和非数值参数', (context) => {
  const render = fixture(context);
  for (const keyframes of [
    { bad: pair(0, 1) },
    { rotation: pair(-361, 0) },
    { opacity: pair(0, 101) },
    { scale: pair(9, 100) },
    { x: pair(0, 101) },
    { y: pair(NaN, 30) },
    { volume: pair(0, 13) },
    { x: pair('1,split', 20) },
    { y: pair(0, 1, 'linear', 0) },
    { volume: pair(0, 1, 'linear', -2) },
    { x: pair(0, 1, 'linear', 1.5) },
    { x: pair(0, 3, 'other') },
    { y: Array.from({ length: 33 }, (_, frame) => ({ frame, value: frame })) },
    ...[
      [0.7, 0.3, 0.5, 1],
      [0, 1, 1],
      [0, 1, 1, -1],
      [0, 1, NaN, 1],
    ].map((ease) => ({ x: [{ frame: 0, value: 1, ease }] })),
  ])
    assert.throws(() => render(effect({ keyframes })), /关键帧/);
  assert.throws(() => render(effect({ keyframeOffset: Infinity, keyframes: { x: pair(0, 10) } })), /关键帧/);
  for (const layer of [
    adjustment(0, 0, {}),
    adjustment(-1, 2, {}),
    adjustment(0, 8, { exposure: 3 }),
    adjustment(1, 4, { look: 'x' }),
  ])
    assert.throws(() => render({ ...base, adjustments: [layer] }), /调整图层|超出范围/);
});

test('六通道在同一滤镜图中运动和调音，位置、缩放、透明度与旋转逐帧可测', (context) => {
  const render = fixture(context);
  const output = render(
    effect({
      keyframes: {
        x: pair(-40, 40),
        y: pair(40, -40),
        scale: pair(25, 50),
        rotation: pair(0, 90),
        opacity: pair(100, 50),
        volume: pair(-30, -10),
      },
    })
  );
  // 首帧 24×16 的白块从左下移动到右上，末段旋转 90 度后为 32×48。
  for (const [index, expected] of [
    [0, [28.3, 44.3, 24, 16, 255]],
    [20, [66.7, 18.7, 32, 43, 128]],
  ]) {
    const data = output.frame(index);
    const xs = [],
      ys = [];
    for (let i = 0; i < width * height; i++) {
      if (data[i * 3] < expected[4] / 2) continue;
      xs.push(i % width);
      ys.push(Math.floor(i / width));
    }
    const box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    assert.ok(Math.abs((box[0] + box[1]) / 2 - expected[0]) < 1);
    assert.ok(Math.abs(box[2] - Math.max(0, expected[1] - expected[3] / 2)) < 1);
    assert.ok(Math.abs(box[1] - box[0] + 1 - expected[2]) <= 1);
    assert.ok(Math.abs(box[3] - box[2] + 1 - expected[3]) <= 1);
    assert.ok(Math.abs(Math.max(...data) - expected[4]) < 4);
  }
  assert.ok(Math.abs(output.pixel(10)[0] - 191) < 4);
  assert.ok(Math.abs(output.level(15) - output.level(5) - 10) < 0.1);
  assert.deepEqual(output.frame(20), output.frame(29));
  assert.ok(Math.abs(output.level(20) - output.level(26)) < 0.05);
});

test('剪切偏移、保持段和贝塞尔按片内时钟生效，预览与成片走同一组参数', (context) => {
  const render = fixture(context);
  const opacity = pair(0, 100, 'bezier', 40);
  const video = {
    ...clip,
    start: 6,
    effects: {
      keyframeOffset: 10,
      keyframes: {
        opacity,
        volume: pair(-30, 0, 'hold', 20),
      },
    },
  };
  const timeline = { ...base, clips: [video] };
  const raw = render(timeline);
  assert.deepEqual(raw.pixel(5), [0, 0, 0]);
  for (const local of [0, 4, 10, 18, 29]) {
    assert.ok(Math.abs(raw.pixel(6 + local)[0] - 2.55 * sampleKeyframes(opacity, 10 + local, 0)) < 4);
  }
  assert.ok(Math.abs(raw.level(16) - raw.level(15) - 30) < 0.1);
  const preview = render(timeline, { preview: true, encode: true });
  const output = render(timeline, { encode: true });
  assert.ok(Math.abs(output.pixel(16)[0] - 205) < 5);
  assert.ok(Math.abs(output.pixel(16)[0] - preview.pixel(16)[0]) < 5);
  const earlier = render(
    effect({
      keyframeOffset: -10,
      keyframes: {
        opacity: [
          { frame: -10, value: 100, curve: 'hold' },
          { frame: 0, value: 0 },
        ],
      },
    })
  );
  assert.equal(earlier.pixel(9)[0], 255);
  assert.equal(earlier.pixel(10)[0], 0);
});

test('调整层在顶层画面上依次叠加，半开区间外无像素差，禁用和过期图层不生效，音频完全一致', (context) => {
  const render = fixture(context, 'color=0x7f4020:s=96x64:r=30:d=3');
  const timeline = {
    ...base,
    tracks: [track, { ...track, id: 'top' }],
    clips: [clip, { ...clip, id: 'over', track: 'top', audioMuted: true, effects: { look: 'cool' } }],
  };
  const plain = render(timeline);
  const first = adjustment(5, 14, {
    look: 'warm',
    intensity: 60,
    exposure: 1,
    contrast: 10,
    saturation: 10,
    temperature: 15,
    tint: -5,
  });
  const second = adjustment(10, 12, { look: 'mono' });
  const grain = adjustment(22, 4, { grain: 95 });
  const output = render({
    ...timeline,
    adjustments: [
      first,
      second,
      grain,
      { ...adjustment(0, 30, { exposure: -2 }), disabled: true },
      adjustment(0, 30, { disabled: true, exposure: 2 }),
      adjustment(40, 10, { look: 'mono' }),
    ],
  });
  assert.deepEqual(output.samples, plain.samples);
  for (const index of [0, 4, 26, 29]) assert.deepEqual(output.frame(index), plain.frame(index));
  assert.ok(output.pixel(5)[0] > plain.pixel(5)[0] + 60);
  assert.ok(Math.max(...output.pixel(10)) - Math.min(...output.pixel(10)) <= 2);
  assert.notDeepEqual(output.pixel(18), output.pixel(19));
  assert.notDeepEqual(output.pixel(21), plain.pixel(21));
  const reversed = render({ ...timeline, adjustments: [second, first] });
  assert.notDeepEqual(reversed.pixel(10), output.pixel(10));
  assert.notDeepEqual(output.frame(22), plain.frame(22));
  assert.notDeepEqual(output.frame(22), output.frame(23));
});

test('工程变速与分析降帧后，调整层、关键帧仍对应 30 fps 时间线源帧', (context) => {
  const render = fixture(context);
  const timeline = {
    ...base,
    clips: [{ ...clip, duration: 60, effects: { keyframes: { opacity: pair(100, 50, 'hold', 40) } } }],
    adjustments: [adjustment(8, 16, { exposure: -1 })],
  };
  for (const analysis of [false, true]) {
    const out = render(timeline, { speed: 2, analysis });
    const step = analysis ? 4 : 2;
    for (const frame of [0, 4, 8, 20, 24, 36, 40, 52]) {
      const expected = (frame >= 8 && frame < 24) || frame >= 40 ? 128 : 255;
      assert.ok(Math.abs(out.pixel(frame / step)[0] - expected) < 4);
    }
  }
});

test('局部曲线和倒放只改变素材进度，不移动按轨道播放头添加的关键帧', (context) => {
  const render = fixture(context);
  for (const ramp of ['fastMiddle', 'slowMiddle']) {
    const video = {
      ...clip,
      start: 5,
      duration: 60,
      sourceDuration: 75,
      effects: {
        ramp,
        reverse: true,
        keyframes: {
          opacity: pair(100, 0, 'hold', 15),
          volume: pair(-20, 0, 'hold', 15),
        },
      },
    };
    const out = render({ ...base, clips: [video] });
    assert.equal(out.pixel(19)[0], 255);
    assert.equal(out.pixel(20)[0], 0);
    assert.ok(Math.abs(out.level(20) - out.level(19) - 20) < 0.3);
  }
});

test('32 点密集贝塞尔曲线在实际输出帧上与共享采样一致，长命令使用隔离的滤镜文件', (context) => {
  const render = fixture(context);
  const points = Array.from({ length: 32 }, (_, index) => ({
    frame: index * 2,
    value: index % 2 ? 100 : 0,
    curve: 'bezier',
    ease: [0.12, 0.9, 0.55, 0.1],
  }));
  const position = points.map((point) => ({ ...point, value: point.value * 0.2 - 10 }));
  const keyframes = {
    opacity: points,
    rotation: points,
    x: position,
    y: position,
    volume: position,
    scale: points.map((point) => ({ ...point, value: point.value * 0.5 + 50 })),
  };
  const out = render({ ...base, clips: [{ ...clip, duration: 66, effects: { keyframes } }] });
  assert.equal(out.graphFile, true);
  for (let frame = 0; frame < 66; frame++) {
    assert.ok(Math.abs(out.pixel(frame)[0] - sampleKeyframes(points, frame, 100) * 2.55) < 4);
  }
});

test('正向旋转围绕中心顺时针移动标记，关键帧和效果关闭时不会改变底图', (context) => {
  const render = fixture(context, 'color=black:s=96x64:r=30:d=3,drawbox=x=20:y=28:w=8:h=8:c=white:t=fill');
  const rotated = render(effect({ rotation: 90 }));
  assert.ok(rotated.pixel(0, 48, 8)[0] > 240);
  assert.equal(rotated.pixel(0, 24, 32)[0], 0);
  const bypass = render(
    effect({ disabled: true, rotation: 90, keyframes: { opacity: pair(0, 5), volume: pair(-60, -30) } })
  );
  const plain = render(base);
  assert.deepEqual(bypass.frame(7), plain.frame(7));
  assert.deepEqual(bypass.samples, plain.samples);
});

test('单帧素材可慢放，短到仅余一帧的调整层仍改变画面', (context) => {
  const render = fixture(context);
  const slow = render({
    ...base,
    clips: [{ ...clip, sourceDuration: 1, duration: 10, effects: { freeze: 9 } }],
  });
  assert.equal(slow.pixel(9)[0], 255);
  const fast = render(
    {
      ...base,
      clips: [{ ...clip, duration: 1, sourceDuration: 10 }],
      adjustments: [adjustment(0, 1, { exposure: -1 })],
    },
    { speed: 4 }
  );
  assert.ok(Math.abs(fast.pixel(0)[0] - 128) < 3, String(fast.pixel(0)));
});

test('变速片段按素材时长读取音画，定格帧从轨道位置映射到真实入点后的帧', (context) => {
  const render = fixture(
    context,
    "color=black:s=96x64:r=30:d=3,drawbox=w=iw:h=ih:c=white:t=fill:enable='gte(n,46)'"
  );
  const changed = { ...clip, in: 6, sourceDuration: 60, keepPitch: false };
  const normal = render({ ...base, clips: [changed] });
  assert.equal(normal.frames, 30);
  assert.equal(normal.samples.length, 48000);
  assert.ok(normal.level(25) > -30);
  assert.equal(normal.pixel(4)[0], 0);
  assert.ok(normal.pixel(25)[0] > 240);
  for (const freeze of [19, 20]) {
    const result = render({ ...base, clips: [{ ...changed, effects: { freeze } }] });
    assert.equal(result.pixel(0)[0] > 240, freeze === 20);
    assert.deepEqual(result.frame(0), result.frame(29));
  }
});
