// 使用内存时间线和合成波峰验证本地分析、候选与一次性编辑。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return { shortCircuit: true, url: new URL(name.slice(2) + '/index.ts', source).href };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');

function clip(id, track, start, duration, asset, offset = 0) {
  return { id, track, asset, start, duration, in: offset, volume_db: 0, fade_in: 0, fade_out: 0 };
}
function project() {
  const timeline = emptyTimeline();
  timeline.clips = [
    clip('song', 'a1', 30, 150, 'music', 60),
    clip('left', 'v1', 0, 90, 'shot', 12),
    clip('right', 'v1', 90, 120, 'other', 30),
  ];
  const assets = {
    music: { name: '配乐', kind: 'audio', asset_id: 'music.wav', path: '/music.wav', duration: 900 },
    shot: {
      name: '前镜头',
      kind: 'video',
      asset_id: 'shot.mov',
      path: '/shot.mov',
      duration: 6,
      has_audio: false,
    },
    other: {
      name: '后镜头',
      kind: 'video',
      asset_id: 'other.mov',
      path: '/other.mov',
      duration: 10,
      has_audio: false,
    },
  };
  return { timeline, assets, editing: { captions: [], automation: { version: 1, points: [] } } };
}

const { analyzeBeats, detectBeats } = await import('@/pages/smartEdit/components/BeatCuts/lib/beatAnalysis');
const { planBeats } = await import('@/pages/smartEdit/components/BeatCuts/lib/beatEdits');
const { transcriptSource } = await import('@/domain/multitrack');

test('波形仅按所选音频的素材入点串行分段，跨 512 及 600 秒边界不漏拍、不重复', async () => {
  const { timeline, assets } = project();
  timeline.clips[0].duration = 18015;
  const pulses = new Map([
    [75, 0.8],
    [570, 0.7],
    [571, 0.6],
    [572, 0.5],
    [1092, 0.9],
    [18060, 0.8],
  ]);
  let nextFrame = 60;
  let busy = false;
  const load = async (request, signal, priority) => {
    assert.equal(busy, false);
    busy = true;
    await Promise.resolve();
    assert.equal(request.mode, 'waveform');
    assert.equal(request.kind, 'audio');
    assert.equal(request.asset_id, 'music.wav');
    assert.equal('path' in request, false);
    assert.equal(request.start, nextFrame / 30);
    assert.ok(request.count > 0 && request.count <= 512 && request.end - request.start <= 600);
    assert.equal(signal.aborted, false);
    assert.equal(priority, false);
    const peaks = Array.from({ length: request.count }, () => pulses.get(nextFrame++) ?? 0.01);
    assert.equal(request.end, nextFrame / 30);
    busy = false;
    return { mode: 'waveform', peaks };
  };
  const result = await analyzeBeats(timeline, assets, 'song', load, new AbortController().signal);
  assert.equal(nextFrame, 18075);
  assert.deepEqual(
    result.map((beat) => beat.frame),
    [45, 540, 1062, 18030]
  );
});

test('静音、平坦响度和渐变不生成虚构节拍，密集回响只取强起音', () => {
  for (const peaks of [
    Array(150).fill(0),
    Array(150).fill(0.8),
    Array.from({ length: 150 }, (_, i) => i / 150),
    Array.from({ length: 150 }, (_, i) => 1 - i / 150),
  ]) {
    assert.deepEqual(detectBeats(peaks, 0, 30), []);
  }
  const opening = [1, ...Array(30).fill(0.04)];
  assert.deepEqual(
    detectBeats(opening, 70, 30).map((beat) => beat.frame),
    [70]
  );
  const pulses = Array.from({ length: 150 }, (_, i) => (i % 15 === 4 ? 0.72 : i % 15 === 7 ? 0.31 : 0.06));
  const result = detectBeats(pulses, 30, 30);
  assert.deepEqual(
    result.map((beat) => beat.frame),
    [34, 49, 64, 79, 94, 109, 124, 139, 154, 169]
  );
});

test('未选、视频原声、锁定、离线、未授权、越界或局部变速的音频不发起请求', async () => {
  let calls = 0;
  for (const change of [
    () => '',
    () => 'left',
    ({ timeline }) => {
      timeline.tracks[0].locked = true;
    },
    ({ assets }) => {
      assets.music.missing = true;
    },
    ({ assets }) => {
      delete assets.music.asset_id;
    },
    ({ assets }) => {
      assets.music.duration = 6.9;
    },
    ({ timeline }) => {
      timeline.clips[0].effects = { ramp: 'fastMiddle' };
    },
    ({ timeline }) => {
      timeline.clips[0].effects = { reverse: true };
    },
  ]) {
    const app = project();
    const id = change(app) ?? 'song';
    await assert.rejects(
      analyzeBeats(
        app.timeline,
        app.assets,
        id,
        async () => {
          calls++;
        },
        new AbortController().signal
      )
    );
  }
  assert.equal(calls, 0);
});

test('拒绝缺段、越界和非波形响应，取消后晚到的结果不会启动下一段', async () => {
  const { timeline, assets } = project();
  const signal = new AbortController().signal;
  for (const result of [
    null,
    { mode: 'thumbnails', peaks: Array(150).fill(0) },
    { mode: 'waveform', peaks: [] },
    { mode: 'waveform', peaks: new Array(150) },
    ...[NaN, -0.1, 1.1, '0'].map((value) => ({ mode: 'waveform', peaks: Array(150).fill(value) })),
  ]) {
    await assert.rejects(
      analyzeBeats(timeline, assets, 'song', async () => result, signal),
      /波形/
    );
  }
  timeline.clips[0].duration = 1000;
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    analyzeBeats(
      timeline,
      assets,
      'song',
      async ({ count }) => {
        calls++;
        controller.abort();
        return { mode: 'waveform', peaks: Array(count).fill(0.3) };
      },
      controller.signal
    ),
    { name: 'AbortError' }
  );
  assert.equal(calls, 1);
});

test('共享队列拒绝时结束整次分析，不自行重试或开始下一段', async () => {
  const { timeline, assets } = project();
  timeline.clips[0].duration = 1025;
  let calls = 0;
  const load = async () => {
    calls++;
    throw Error('队列繁忙');
  };
  await assert.rejects(
    analyzeBeats(timeline, assets, 'song', load, new AbortController().signal),
    /队列繁忙/
  );
  assert.equal(calls, 1);
});

const beats = (...frames) => frames.map((frame) => ({ frame, strength: 0.7 }));

test('标记保留同帧已有名称、颜色、区间和时间线扩展，仅加入选区内勾选的唯一源帧', () => {
  const app = project();
  const manual = { id: 'custom', frame: 76, label: '对白', color: '#123456' };
  Object.assign(app.timeline, { markers: [manual], inFrame: 15, outFrame: 202, originals: [] });
  app.editing.automation.points.push({ at: 0, speed: 2, gain: 1 });
  const before = structuredClone(app);
  const plan = planBeats(app, 'song', beats(29, 30, 62, 62, 76, 123, 179, 180), 'mark');
  assert.equal(plan.problem, '');
  assert.ok(plan.rows.find((row) => row.frame === 76).reason);
  const next = plan.apply(new Set([29, 30, 62, 76, 179, 180]));
  assert.deepEqual(
    next.markers.map((marker) => marker.frame),
    [30, 62, 76, 179]
  );
  assert.equal(next.markers[2], manual);
  assert.equal(new Set(next.markers.map((marker) => marker.id)).size, 4);
  assert.deepEqual({ ...next, markers: [manual] }, before.timeline);
  assert.deepEqual(app, before);
});

test('一次按拍分割多个位置和片段，源入点连续，原切点、动效、音量、字幕与其他轨不变', () => {
  const app = project();
  const { timeline, assets } = app;
  timeline.tracks.push({ ...timeline.tracks[1], id: 'v2' });
  timeline.clips.push(clip('overlay', 'v2', 0, 120, 'shot'));
  Object.assign(timeline.clips[1], { volume_db: -3, effects: { motion: 'in', scale: 120, look: 'warm' } });
  assets.shot.has_audio = true;
  timeline.transcriptSource = transcriptSource(timeline, assets);
  app.editing.captions.push({ id: 'one', start: 1, end: 2, text: '跨过切点' });
  const before = structuredClone(app);
  const plan = planBeats(app, 'song', beats(45, 62, 90, 117, 172), 'split', 'v1');
  assert.equal(plan.problem, '');
  assert.ok(plan.rows.find((row) => row.frame === 90).reason);
  const next = plan.apply(new Set([45, 62, 90, 117]));
  const video = next.clips.filter((item) => item.track === 'v1');
  assert.deepEqual(
    video.map((item) => [item.start, item.duration, item.in, item.volume_db]),
    [
      [0, 45, 12, -3],
      [45, 17, 57, -3],
      [62, 28, 74, -3],
      [90, 27, 30, 0],
      [117, 93, 57, 0],
    ]
  );
  assert.deepEqual(
    video
      .slice(0, 3)
      .map((item) => [item.effects.look, item.effects.motionOffset, item.effects.motionLength]),
    [
      ['warm', 0, 90],
      ['warm', 45, 90],
      ['warm', 62, 90],
    ]
  );
  assert.equal(transcriptSource(next, assets), timeline.transcriptSource);
  assert.equal(next.clips[0], timeline.clips[0]);
  assert.equal(next.clips.at(-1), timeline.clips.at(-1));
  assert.equal(new Set(next.clips.map((item) => item.id)).size, next.clips.length);
  assert.deepEqual(app, before);
});

test('锁定、目标不是视频轨、已有变速或离线均不可分割，转场内、音量淡变和时域特效跳过', () => {
  for (const change of [
    () => 'a1',
    () => '',
    ({ timeline }) => {
      timeline.tracks[0].locked = true;
    },
    ({ timeline }) => {
      timeline.tracks[1].locked = true;
    },
    ({ timeline }) => {
      timeline.tracks[1].hidden = true;
    },
    ({ assets }) => {
      assets.shot.missing = true;
    },
    ({ assets }) => {
      assets.shot.duration = 2;
    },
    ({ editing }) => {
      editing.automation.points = [{ at: 0, speed: 2, gain: 1 }];
    },
    ({ timeline }) => {
      timeline.clips[1].fade_in = 55;
    },
    ({ timeline }) => {
      timeline.clips[1].effects = { audioOut: 50 };
    },
    ...[{ freeze: 8 }, { reverse: true }, { ramp: 'slowMiddle' }, { denoise: 50 }].map(
      (effects) =>
        ({ timeline }) => {
          timeline.clips[1].effects = effects;
        }
    ),
    ({ timeline }) => {
      timeline.clips[2].start = 40;
      timeline.clips[2].fade_in = 50;
    },
  ]) {
    const app = project();
    const track = change(app) ?? 'v1';
    const plan = planBeats(app, 'song', beats(45), 'split', track);
    assert.ok(plan.problem || plan.rows[0]?.reason);
    assert.throws(() => plan.apply(new Set([45])));
  }
});

test('超过 1000 片段不部分写入，减少选择后仍可到达 1000', () => {
  const app = project();
  for (let i = 0; i < 996; i++) app.timeline.clips.push(clip('next' + i, 'v1', 210 + 30 * i, 30, 'shot'));
  const before = structuredClone(app);
  const plan = planBeats(app, 'song', beats(45, 62), 'split', 'v1');
  assert.throws(() => plan.apply(new Set([45, 62])), /100/);
  assert.deepEqual(app, before);
  assert.equal(plan.apply(new Set([62])).clips.length, 1000);
});

test('明确选择微调时只移动选定的相邻剪点到最近拍，前后取材位置连续且总时长不变', () => {
  for (const [target, leftDuration, rightIn, rightDuration] of [
    [87, 87, 27, 123],
    [94, 94, 34, 116],
  ]) {
    const app = project();
    const before = structuredClone(app);
    const plan = planBeats(app, 'song', beats(85, target, 105), 'roll', 'v1');
    assert.equal(plan.problem, '');
    assert.deepEqual(
      plan.rows.map((row) => [row.from, row.frame]),
      [[90, target]]
    );
    const next = plan.apply(new Set([90]));
    assert.deepEqual(next.clips, [
      before.timeline.clips[0],
      { ...before.timeline.clips[1], duration: leftDuration },
      { ...before.timeline.clips[2], start: target, in: rightIn, duration: rightDuration },
    ]);
    assert.deepEqual(app, before);
  }
});

test('微调拒绝有声或声道未知、字幕、特效、越界、锁定、间隙、已对齐和过远剪点', () => {
  for (const change of [
    ({ assets }) => {
      assets.shot.has_audio = true;
    },
    ({ assets }) => {
      delete assets.other.has_audio;
    },
    ({ editing }) => {
      editing.captions.push({ id: 'caption', start: 2.9, end: 4, text: '解说' });
    },
    ({ timeline }) => {
      timeline.transcriptSource = 'old';
    },
    ({ timeline }) => {
      timeline.clips[2].effects = { scale: 120 };
    },
    ({ timeline }) => {
      timeline.clips[1].fade_out = 1;
    },
    ({ assets }) => {
      assets.shot.duration = 3.4;
      return [94];
    },
    ({ timeline }) => {
      timeline.clips[2].in = 1;
    },
    ({ timeline }) => {
      timeline.tracks[1].locked = true;
    },
    ({ timeline }) => {
      timeline.clips[2].start = 91;
    },
    () => [86, 90],
    () => [84, 96],
  ]) {
    const app = project();
    const frames = change(app) ?? [87];
    const plan = planBeats(app, 'song', beats(...frames), 'roll', 'v1');
    assert.equal(plan.rows.length, 0);
    assert.throws(() => plan.apply(new Set([90])));
  }
});
