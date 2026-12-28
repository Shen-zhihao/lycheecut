// 使用真实合成素材核对时间线特效、帧数、响度与输出文件。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, realpathSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyTimeline, splitClip } from '../../packages/editor-core/src/timeline.ts';
const require = createRequire(import.meta.url);
const { runTimeline } = require('../../packages/renderer/timeline-run.cjs');
const { requiresEffects } = require('../../packages/renderer/clipRender.cjs');
const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
const probe = process.env.LIKEAI_FFPROBE || 'ffprobe';
const mediaOptions = {
  skip: !!spawnSync(ffmpeg, ['-version']).error || !!spawnSync(probe, ['-version']).error,
};
const clip = {
  id: 'c',
  asset: 'asset_v',
  track: 'v1',
  in: 0,
  start: 0,
  duration: 45,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
test('没有效果时保留原合成路径，独奏和开启特效时使用新路径', () => {
  const timeline = { ...emptyTimeline(), clips: [clip] };
  assert.equal(requiresEffects(timeline), false);
  assert.equal(
    requiresEffects({ ...timeline, clips: [{ ...clip, effects: { disabled: true, grain: 2 } }] }),
    false
  );
  assert.equal(
    requiresEffects({ ...timeline, clips: [{ ...clip, effects: { motion: 'in', scale: 130 } }] }),
    true
  );
  assert.equal(
    requiresEffects({ ...timeline, tracks: timeline.tracks.map((t) => ({ ...t, solo: true })) }),
    true
  );
});
test('分割运镜时沿用同一运动时间基准', () => {
  const t = splitClip(
    { ...emptyTimeline(), clips: [{ ...clip, effects: { motion: 'pulse', scale: 120 } }] },
    'c',
    15
  );
  assert.equal(t.clips[0].effects.motionLength, 45);
  assert.equal(t.clips[1].effects.motionOffset, 15);
});
function fixture(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'cc-render-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const video = join(dir, 'sample.mp4');
  execFileSync(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=30:duration=2',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330:sample_rate=48000:duration=2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    video,
  ]);
  const assets = { asset_v: { kind: 'video', path: video }, asset_a: { kind: 'audio', path: video } };
  const render = async (timeline, output, editing = {}, delivery) => {
    const movie = join(dir, output + '.mp4');
    const events = [];
    const job = {
      kind: 'timeline',
      assets: structuredClone(assets),
      timeline: { ...emptyTimeline(), width: 320, height: 180, ...timeline },
      editing,
      delivery,
      subtitles: false,
      output: { path: movie },
    };
    await runTimeline(job, {
      preview: false,
      signal: new AbortController().signal,
      workDir: dir,
      cacheBase: false,
      emit: (...args) => events.push(args),
    });
    assert.equal(events.at(-1)[0], 'result');
    const info = JSON.parse(execFileSync(probe, ['-v', 'error', '-show_streams', '-of', 'json', movie]));
    const frames = execFileSync(ffmpeg, [
      '-v',
      'error',
      '-i',
      movie,
      '-map',
      '0:v',
      '-vf',
      'scale=16:16,format=gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    return { movie, info, frames };
  };
  return { dir, video, render };
}
test('真实 FFmpeg 预设、转场、独奏混音与变速合成', mediaOptions, async (t) => {
  const { render } = fixture(t);
  const base = {
    ...clip,
    effects: {
      motion: 'pulse',
      scale: 132,
      x: -25,
      y: 8,
      voice: true,
      denoise: 15,
      bass: 2,
      treble: -1,
      mid: 3,
      ramp: 'slowMiddle',
    },
  };
  const audio = {
    ...clip,
    id: 'music',
    track: 'a1',
    asset: 'asset_a',
    duration: 60,
    effects: { duck: 9, audioIn: 6, audioOut: 5, audioCurve: 'smooth' },
  };
  for (const transition of ['wipe', 'black', 'dissolve']) {
    const end = {
      ...clip,
      id: 'next',
      start: 33,
      fade_in: 12,
      fade_out: 5,
      effects: { transition, reverse: true, curve: 'out' },
    };
    const result = await render({ clips: [base, end, audio] }, transition);
    assert.equal(result.frames.length, 78 * 256);
    assert.ok(result.info.streams.some((row) => row.codec_type === 'audio'));
    const atCut = result.frames.subarray(39 * 256, 40 * 256);
    assert.equal(Math.max(...atCut) < 20, transition === 'black');
  }
});
test('静帧、上层叠图、全局变速和裁切输出尺寸正确', mediaOptions, async (t) => {
  const { render } = fixture(t);
  const freeze = { ...clip, effects: { freeze: 10, scale: 110 } };
  const still = await render({ clips: [freeze] }, 'still');
  const delta = still.frames
    .subarray(0, 256)
    .reduce((sum, b, x) => sum + Math.abs(b - still.frames[256 * 30 + x]), 0);
  assert.ok(delta / 256 < 3);
  const overlay = {
    ...clip,
    id: 'pip',
    track: 'v2',
    effects: { scale: 44, opacity: 72, shadow: 25, blend: 'screen', x: 40 },
  };
  const t2 = {
    tracks: [
      ...emptyTimeline().tracks,
      { id: 'v2', kind: 'video', name: '画中画', muted: false, hidden: false },
    ],
    clips: [freeze, overlay],
  };
  const fast = await render(t2, 'fast', {
    automation: { version: 1, points: [{ at: 0, speed: 1.5, gain: 0.7 }] },
  });
  assert.equal(fast.frames.length, 30 * 256);
  const result = await render(
    t2,
    'crop',
    {},
    { width: 180, height: 320, x: 0.5, y: 0.5, start: 6, end: 36, loudness: -16 }
  );
  assert.equal(result.frames.length, 30 * 256);
  assert.deepEqual([result.info.streams[0].width, result.info.streams[0].height], [180, 320]);
});

test('带效果的本机预览能定位、停止并与最终全解码帧数一致', mediaOptions, async (t) => {
  const { dir, video } = fixture(t);
  const makeJob = () => ({
    schema_version: 1,
    kind: 'timeline',
    assets: { asset_v: { path: video, kind: 'video' } },
    timeline: {
      ...emptyTimeline(),
      width: 320,
      height: 180,
      clips: [{ ...clip, effects: { motion: 'in', scale: 119, look: 'warm', contrast: 10 } }],
    },
    editing: {},
    subtitles: false,
    output: { path: join(dir, 'final.mp4') },
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let announce;
  const url = new Promise((resolve) => {
    announce = resolve;
  });
  const pending = runTimeline(makeJob(), {
    preview: true,
    workDir: dir,
    signal: controller.signal,
    emit: (event, data) => {
      if (event === 'preview') announce(data.url);
    },
  });
  try {
    const address = await Promise.race([url, pending]);
    const response = await fetch(new URL('stream?frame=15', address), { signal: controller.signal });
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    const frames = execFileSync(
      ffmpeg,
      [
        '-v',
        'error',
        '-i',
        'pipe:0',
        '-map',
        '0:v',
        '-vf',
        'scale=16:16,format=gray',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { input: bytes }
    );
    assert.equal(frames.length, 30 * 256);
    assert.ok(Math.max(...frames.subarray(0, 256)) > 120);
  } finally {
    clearTimeout(timeout);
    controller.abort();
    await pending;
  }
  const events = [];
  const job = makeJob();
  await runTimeline(
    { ...job, verifyMovie: true },
    {
      preview: false,
      workDir: dir,
      signal: AbortSignal.timeout(30000),
      emit: (name, data) => events.push({ name, data }),
    }
  );
  const receipt = events.find((item) => item.name === 'result')?.data;
  assert.equal(receipt?.verifiedFrames, 45);
  assert.ok(receipt?.audioSamples > 70000);
  assert.match(receipt.verifiedSha256, /^[a-f0-9]{64}$/);
});
test('高分辨率倒放分块保持边界和总帧数', mediaOptions, async (t) => {
  const { dir, video } = fixture(t);
  const { reverseMedia } = require('../../packages/renderer/reverseMedia.cjs');
  const parts = await reverseMedia(
    {
      timeline: { clips: [{ ...clip, effects: { reverse: true } }] },
      assets: { asset_v: { kind: 'video', path: video } },
    },
    new Map([['asset_v', [{ codec_type: 'video', width: 3840, height: 2160 }, { codec_type: 'audio' }]]]),
    dir,
    AbortSignal.timeout(30000)
  );
  const list = parts.get('c');
  assert.ok(readFileSync(list, 'utf8').split('file rev-').length > 2);
  const out = execFileSync(ffmpeg, [
    '-v',
    'error',
    '-f',
    'concat',
    '-safe',
    '1',
    '-i',
    list,
    '-map',
    '0:v:0',
    '-vf',
    'fps=30,scale=16:16,format=gray',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
  assert.equal(out.length, 45 * 256);
});
