// 从正式多轨入口生成并解码小样，不触碰工作区中的真实工程。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  readdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runTimeline } from '../../packages/renderer/timeline-run.cjs';
const video = { kind: 'video', codec: 'h264', container: 'mp4', fps: 30, audio: 'aac', encoder: 'cpu' };
const transparent = { ...video, codec: 'prores4444', container: 'mov', audio: 'pcm' };
const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';

function firstFrame(file) {
  return execFileSync(ffmpeg, [
    '-v',
    'error',
    '-nostdin',
    '-i',
    file,
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgba',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
}

function fixture(t) {
  const workDir = mkdtempSync(join(realpathSync(tmpdir()), 'delivery-format-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const source = join(workDir, 'source.mp4');
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x180:r=30:d=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=550:sample_rate=48000:duration=3',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    source,
  ]);
  const job = {
    kind: 'timeline',
    timeline: {
      version: 1,
      fps: 30,
      width: 320,
      height: 180,
      tracks: [{ id: 'video', kind: 'video' }],
      clips: [
        {
          id: 'part',
          asset: 'main',
          track: 'video',
          in: 0,
          start: 0,
          duration: 90,
          volume_db: 0,
          fade_in: 0,
          fade_out: 0,
        },
      ],
    },
    editing: {
      captions: [
        { start: 0.2, end: 1, text: '第一句' },
        { start: 1.8, end: 2.9, text: '第二句' },
      ],
    },
    assets: { main: { path: source, kind: 'video' } },
    subtitles: true,
  };
  const render = async (name, profile, changes = {}, cancelAt, props = {}) => {
    const stages = [];
    let result;
    const controller = new AbortController();
    const path = join(workDir, name);
    await runTimeline(
      {
        ...structuredClone(job),
        delivery: { width: 180, height: 320, start: 15, end: 75, x: 0.5, y: 0.5, profile, ...changes },
        output: { path },
        ...props,
      },
      {
        workDir,
        signal: controller.signal,
        preview: false,
        emit(type, data) {
          if (type === 'result') result = data;
          else if (data.stage) {
            stages.push(data.stage);
            if (data.stage === cancelAt) controller.abort();
          }
        },
      }
    );
    assert.ok(stages.includes('publishing'));
    assert.equal(result.output_path, path);
    const bytes = readFileSync(path);
    assert.equal(result.verifiedSha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(result.bytes, bytes.length);
    const streams =
      profile.kind === 'subtitles'
        ? []
        : JSON.parse(
            execFileSync(process.env.LIKEAI_FFPROBE || 'ffprobe', [
              '-v',
              'error',
              '-show_streams',
              '-of',
              'json',
              path,
            ])
          ).streams;
    return { result, stages, bytes, streams };
  };
  return { workDir, job, render };
}
test('指定 H.264、HEVC、ProRes、帧率、容器和音轨后核验真实导出文件', async (t) => {
  const { render } = fixture(t);
  for (const [name, profile, expected] of [
    ['a.mp4', { ...video, bitrateKbps: 1200, fps: 24, audioKbps: 128 }, 'h264'],
    ['b.mov', { ...video, container: 'mov', codec: 'hevc', fps: 25, audio: 'none' }, 'hevc'],
    ['c.mov', { ...video, container: 'mov', codec: 'prores', audio: 'pcm' }, 'prores'],
    ['d.mp4', { ...video, codec: 'hevc', fps: 60, encoder: 'auto' }, 'hevc'],
    ['e.mov', { ...video, container: 'mov', fps: 50 }, 'h264'],
  ]) {
    const { result, streams, stages } = await render(name, profile);
    const [picture, sound] = streams;
    assert.equal(picture.codec_name, expected);
    assert.equal(picture.width, 180);
    assert.equal(picture.height, 320);
    assert.equal(Number(picture.nb_frames), 2 * profile.fps);
    assert.equal(result.verifiedFrames, 2 * profile.fps);
    assert.equal(result.subtitle_pass, true);
    assert.ok(stages.includes('verify-decode'));
    if (expected === 'hevc') assert.equal(picture.codec_tag_string, 'hvc1');
    if (expected === 'prores') assert.equal(picture.pix_fmt, 'yuv422p10le');
    if (profile.audio === 'none') assert.equal(sound, undefined);
    else assert.equal(sound.codec_name, profile.audio === 'pcm' ? 'pcm_s24le' : 'aac');
  }
});
test('透明 PNG 经选区、缩放和换帧后保留直通颜色、全透明、半透明和不透明区域', async (t) => {
  const { job, workDir, render } = fixture(t);
  const path = join(workDir, 'alpha.png');
  const pixels = Buffer.alloc(320 * 180 * 4);
  for (let pixel = 0; pixel < 320 * 180; pixel++) {
    const x = pixel % 320;
    pixels.set(x < 101 ? [0, 0, 0, 0] : [240, 60, 30, x < 220 ? 128 : 255], pixel * 4);
  }
  execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      '320x180',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      path,
    ],
    { input: pixels }
  );
  job.assets.main = { path, kind: 'image' };
  job.subtitles = false;
  const { result, streams, stages } = await render(
    'alpha.mov',
    { ...transparent, fps: 25, audio: 'none' },
    { width: 160, height: 90 }
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].codec_name, 'prores');
  assert.equal(streams[0].codec_tag_string, 'ap4h');
  assert.equal(streams[0].profile, '4444');
  assert.match(streams[0].pix_fmt, /^yuva444p(10|12)le$/);
  assert.equal(result.verifiedFrames, 50);
  assert.equal(result.audioSamples, null);
  assert.equal(result.backend, 'cpu');
  assert.equal(result.format, 'mov');
  assert.equal(result.quality.offset, 15);
  assert.ok(stages.includes('verify-decode'));
  const frame = firstFrame(result.output_path);
  const center = (45 * 160 + 80) * 4;
  assert.ok(frame[center - 60 * 4 + 3] <= 1);
  const edge = center - 30 * 4;
  assert.ok(frame[edge + 3] > 32 && frame[edge + 3] < 96);
  assert.ok(frame[edge] > 210, '缩放后的红色边缘不应被透明像素的黑色污染');
  assert.ok(Math.abs(frame[center + 3] - 128) <= 2);
  assert.ok(Math.abs(frame[center] - 240) <= 8);
  assert.ok(frame[center + 60 * 4 + 3] >= 254);

  // 将上一次的透明母版作为唯一视频源，换回 30 fps，避免只对静态图片有效。
  job.assets.main = { path: result.output_path, kind: 'video' };
  Object.assign(job.timeline, { width: 160, height: 90, fps: 25 });
  job.timeline.clips[0].duration = 50;
  const again = await render(
    'roundtrip.mov',
    { ...transparent, audio: 'aac', audioKbps: 192 },
    { width: 160, height: 90, start: 0, end: 50 }
  );
  assert.equal(again.result.verifiedFrames, 60);
  assert.equal(again.result.audioSamples, 96000);
  assert.equal(again.streams[1].codec_name, 'aac');
  const decoded = firstFrame(again.result.output_path);
  assert.ok(decoded[center - 60 * 4 + 3] <= 1);
  assert.ok(Math.abs(decoded[center + 3] - 128) <= 3);
  assert.ok(Math.abs(decoded[center] - 240) <= 10);
  assert.ok(decoded[center + 60 * 4 + 3] >= 254);
});

test('空白画布保持透明，烧录字幕只改变字形区域的 Alpha 并保留 PCM 音轨', async (t) => {
  const { job, render } = fixture(t);
  job.timeline.tracks[0].hidden = true;
  job.editing.caption_style = { outline_width: 0, background: false, color: '#ffffff', font_size: 34 };
  for (const subtitles of [false, true]) {
    const { result, streams } = await render(
      'blank-' + subtitles + '.mov',
      transparent,
      { width: 320, height: 180, start: 12, end: 18 },
      undefined,
      { subtitles }
    );
    assert.equal(result.verifiedFrames, 6);
    assert.equal(result.audioSamples, 9600);
    assert.equal(result.subtitle_pass, subtitles);
    assert.equal(streams[1].codec_name, 'pcm_s24le');
    const alpha = execFileSync(ffmpeg, [
      '-v',
      'error',
      '-nostdin',
      '-i',
      result.output_path,
      '-vf',
      'alphaextract,format=gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    assert.equal(alpha.length, 320 * 180 * 6);
    assert.equal(
      alpha.some((value) => value >= 200),
      subtitles
    );
    assert.ok(alpha.subarray(0, 320 * 20).every((value) => value <= 1));
    if (!subtitles) {
      assert.ok(alpha.every((value) => value <= 1));
      assert.ok(!result.quality.issues.some((issue) => issue.kind === 'black_frames'));
    } else {
      const rgba = firstFrame(result.output_path);
      const edge = alpha.subarray(0, 320 * 180).findIndex((value) => value >= 96 && value <= 160);
      assert.ok(edge >= 0 && rgba[edge * 4] >= 245, '半透明白字边缘仍应为白色，避免二次叠加时出现黑边');
    }
  }
});

test('嵌套子序列烧录字幕，父时间线关闭字幕时仍保留子字幕和前后的全透明帧', async (t) => {
  const { job, render } = fixture(t);
  const child = { timeline: job.timeline, editing: job.editing, subtitles: true };
  child.timeline.tracks[0].hidden = true;
  job.timeline = {
    ...child.timeline,
    clips: [],
    tracks: [],
    nested: [{ id: 'title', sourceId: 'child', start: 0, in: 0, duration: 45 }],
    sequenceSources: { child },
  };
  job.editing = { captions: [] };
  job.subtitles = false;
  const { result } = await render(
    'nested.mov',
    { ...transparent, audio: 'none' },
    { width: 320, height: 180, start: 0, end: 45 }
  );
  const alpha = execFileSync(ffmpeg, [
    '-v',
    'error',
    '-nostdin',
    '-i',
    result.output_path,
    '-vf',
    "select='not(mod(n,15))',alphaextract,format=gray",
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
  const size = 320 * 180;
  assert.equal(alpha.length, 3 * size);
  assert.ok(alpha.subarray(0, size).every((value) => value <= 1));
  assert.ok(alpha.subarray(size, 2 * size).some((value) => value >= 200));
  assert.ok(alpha.subarray(2 * size).every((value) => value <= 1));
});

test('音频文件以原始工程采样点为界，独立字幕在不开启烧录时也可导出', async (t) => {
  const { render } = fixture(t);
  for (const [codec, ext, expected] of [
    ['mp3', 'mp3', 'mp3'],
    ['aac', 'm4a', 'aac'],
    ['wav', 'wav', 'pcm_s24le'],
  ]) {
    const { streams, result } = await render('sound.' + ext, { kind: 'audio', codec }, { loudness: -16 });
    assert.equal(streams.length, 1);
    assert.equal(streams[0].codec_name, expected);
    assert.ok(Math.abs(result.audioSamples - 96000) <= 1920);
    assert.equal(result.subtitle_pass, false);
  }
  for (const format of ['ass', 'srt']) {
    const { bytes, result } = await render('words.' + format, { kind: 'subtitles', format }, {}, undefined, {
      subtitles: false,
    });
    assert.match(bytes.toString(), /第一句/);
    assert.match(bytes.toString(), /第二句/);
    assert.equal(result.subtitle_pass, false);
    if (format === 'srt') assert.match(bytes.toString(), /00:00:00,000 --> 00:00:00,500/);
  }
});
test('导出失败、取消核验和目标重名都不覆盖文件，不泄漏半成品', async (t) => {
  const { render, workDir } = fixture(t);
  const existing = join(workDir, 'keep.mov');
  writeFileSync(existing, 'original');
  await assert.rejects(render('keep.mov', { ...video, container: 'mov' }));
  assert.equal(readFileSync(existing, 'utf8'), 'original');
  for (const [name, profile] of [
    ['no.mp4', { ...video, codec: 'bogus' }],
    ['wrong.mp4', { ...video, container: 'mov' }],
    ['alpha.mp4', transparent],
    ['zero.mp4', { ...video, bitrateKbps: 0 }],
    ['disabled.mp4', { ...video, extra: true }],
  ]) {
    await assert.rejects(render(name, profile));
    assert.ok(!existsSync(join(workDir, name)));
  }
  for (const [name, profile] of [
    ['cancel.mp4', video],
    ['cancel.mov', transparent],
    ['cancel.wav', { kind: 'audio', codec: 'wav' }],
    ['cancel.srt', { kind: 'subtitles', format: 'srt' }],
  ]) {
    await assert.rejects(render(name, profile, {}, 'verify-hash'));
    assert.ok(!existsSync(join(workDir, name)));
  }
  await assert.rejects(render('special.mp4', video, {}, undefined, { verifyMovie: true }));
  assert.deepEqual(readdirSync(workDir).sort(), ['keep.mov', 'source.mp4']);
});

test('跨帧率导出以整数源帧换算，69 帧转 25 fps 半帧向上取整，保留原声样本数', async (t) => {
  const { render } = fixture(t);
  const { streams, result } = await render('half.mp4', { ...video, fps: 25 }, { start: 3, end: 72 });
  assert.equal(result.verifiedFrames, 58);
  assert.equal(Number(streams[0].nb_frames), 58);
  assert.equal(result.audioSamples, 110400);
});
