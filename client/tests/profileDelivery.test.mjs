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
const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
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
    ['zero.mp4', { ...video, bitrateKbps: 0 }],
    ['disabled.mp4', { ...video, extra: true }],
  ]) {
    await assert.rejects(render(name, profile));
    assert.ok(!existsSync(join(workDir, name)));
  }
  for (const [name, profile] of [
    ['cancel.mp4', video],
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
