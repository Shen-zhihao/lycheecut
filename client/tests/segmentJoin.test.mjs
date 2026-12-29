// 用合成素材核对分段画面、输出滤镜和整片只编码一次的混音。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { makeRender } from '../../packages/renderer/clipRender.cjs';
import { joinSegments } from '../../packages/renderer/segmentJoin.cjs';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';

const total = 17;
const map = createTimeMap(undefined, total / 30);
const probes = new Map([
  ['movie', [{ codec_type: 'video' }, { codec_type: 'audio' }]],
  ['music', [{ codec_type: 'audio' }]],
]);

async function fixture(run) {
  const work = mkdtempSync(join(realpathSync(tmpdir()), "lychee-join-片段 ' "));
  try {
    const ffmpeg = (args) =>
      execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', args, { cwd: work, timeout: 15000, stdio: 'pipe' });
    const probe = (file) =>
      JSON.parse(
        execFileSync(
          process.env.LIKEAI_FFPROBE || 'ffprobe',
          ['-v', 'error', '-show_streams', '-show_packets', '-of', 'json', file],
          { cwd: work, timeout: 5000 }
        )
      );
    const clip = {
      id: 'movie',
      track: 'v',
      asset: 'movie',
      start: 0,
      in: 0,
      duration: total,
      fade_in: 0,
      fade_out: 0,
      volume_db: 0,
    };
    const job = {
      timeline: {
        width: 96,
        height: 64,
        fps: 30,
        tracks: [
          { id: 'a', kind: 'audio', pan: -80 },
          { id: 'v', kind: 'video' },
        ],
        clips: [
          clip,
          { ...clip, id: 'music', asset: 'music', track: 'a', start: 2, duration: 15, fade_in: 9 },
        ],
      },
      assets: {
        movie: { kind: 'video', path: join(work, 'movie.mkv') },
        music: { kind: 'audio', path: join(work, 'music.wav') },
      },
    };
    await run({ job, work, ffmpeg, probe });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test('输出滤镜接在合成画面后，按目标尺寸分配硬编码率并保留默认混音', () =>
  fixture(({ job, work }) => {
    const filters = ['scale=1920:1080', 'setsar=1', 'ass=captions.ass:fontsdir=fonts'];
    const outputVideo = { filters, width: 1920, height: 1080 };
    const render = makeRender(job, probes, map, total, { work, outputVideo });
    const args = render(0, join(work, 'out.mp4'), { backend: 'videotoolbox', threads: 2 });
    const graph = args[args.indexOf('-filter_complex') + 1];
    assert.ok(graph.includes('[video]' + filters.join(',')));
    assert.equal(args[args.indexOf('-b:v') + 1], '9953k');
    assert.ok(args.includes('[audio]') && args.includes('aac'));
  }));

test('纯视频分段跳过纯音轨及所有混音，独立解码且无 B 帧', () =>
  fixture(({ job, work, ffmpeg, probe }) => {
    ffmpeg([
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=96x64:r=30:d=1',
      '-c:v',
      'ffv1',
      job.assets.movie.path,
    ]);
    const outputVideo = { filters: ['scale=80:48', 'setsar=1'], width: 80, height: 48 };
    const render = makeRender(job, probes, map, total, { work, outputVideo, videoOnly: true });
    const file = join(work, 'part.mp4');
    const args = render(0, file);
    assert.ok(!args.includes(job.assets.music.path));
    assert.ok(!args.includes('-c:a') && !args.includes('[audio]'));
    assert.doesNotMatch(args[args.indexOf('-filter_complex') + 1], /:a:0|anullsrc|amix|\[audio\]/);
    ffmpeg(args);
    const { streams, packets } = probe(file);
    assert.equal(streams.length, 1);
    const [video] = streams;
    assert.equal(video.codec_name, 'h264');
    assert.deepEqual([video.width, video.height], [80, 48]);
    assert.equal(video.time_base, '1/30000');
    assert.equal(video.has_b_frames, 0);
    assert.equal(packets.length, total);
    assert.match(packets[0].flags, /K/);
    assert.ok(packets.every(({ pts, dts }, index) => pts === index * 1000 && pts === dts));
    ffmpeg(['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-']);
  }));

test('拼接保留两段 H.264 码流和逐帧时间戳，跨切点的双轨 AAC 与整片直出一致', () =>
  fixture(async ({ job, work, ffmpeg, probe }) => {
    ffmpeg([
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=96x64:r=30:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=f=440:r=48000:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=f=730:r=48000:d=1',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-c:v',
      'ffv1',
      '-c:a',
      'pcm_s16le',
      job.assets.movie.path,
      '-map',
      '2:a',
      job.assets.music.path,
    ]);
    const reference = join(work, 'reference.mp4');
    ffmpeg(makeRender(job, probes, map, total, { work })(0, reference));
    const files = [
      [0, 7],
      [7, 17],
    ].map(([start, end]) => {
      const file = join(work, '分段 ' + start + '.mp4');
      const filters = ['trim=start_frame=' + start + ':end_frame=' + end, 'setpts=PTS-STARTPTS'];
      const outputVideo = { filters, width: 96, height: 64 };
      ffmpeg(makeRender(job, probes, map, total, { work, videoOnly: true, outputVideo })(0, file));
      return file;
    });
    const events = [];
    const target = join(work, 'joined.mp4');
    const before = readdirSync(work);
    await joinSegments({
      job,
      probes,
      map,
      total,
      work,
      files,
      target,
      signal: AbortSignal.timeout(15000),
      report: (event) => events.push(event),
    });
    assert.deepEqual(readdirSync(work).sort(), [...before, 'joined.mp4'].sort());
    assert.equal(events[0].stage, 'segment-join');
    assert.ok(events.some(({ stage, percent }) => stage === 'segment-join' && percent > 0));
    const { streams, packets } = probe(target);
    assert.deepEqual(
      streams.map((stream) => stream.codec_name),
      ['h264', 'aac']
    );
    assert.equal(streams[0].time_base, '1/30000');
    assert.equal(streams[1].time_base, '1/48000');
    assert.equal(streams[1].duration_ts, 27200);
    const video = packets.filter((packet) => packet.codec_type === 'video');
    assert.equal(video.length, total);
    assert.match(video[7].flags, /K/);
    assert.ok(
      video.every(({ pts, dts, duration }, index) => pts === index * 1000 && dts === pts && duration === 1000)
    );
    const stream = (file, type, format) =>
      ffmpeg(['-v', 'error', '-i', file, '-map', type, '-c', 'copy', '-f', format, 'pipe:1']);
    const h264 = (file) => stream(file, '0:v', 'h264');
    assert.ok(h264(target).equals(Buffer.concat(files.map(h264))));
    assert.ok(stream(target, '0:a', 'adts').equals(stream(reference, '0:a', 'adts')));
  }));

test('拒绝相对路径、协议和清单注入，已取消时不启动合并', () =>
  fixture(async ({ job, work }) => {
    const file = join(work, 'missing.mp4');
    const options = { job, work, probes, map, total, target: join(work, 'joined.mp4'), files: [file] };
    for (const files of [
      [],
      ['relative.mp4'],
      ['pipe:0'],
      [file + "'\nfile 'other.mp4"],
      [file + '\r'],
      [file + '\0'],
    ]) {
      await assert.rejects(
        joinSegments({ ...options, files }),
        (error) => !error.code && /分段/.test(error.message)
      );
    }
    await assert.rejects(joinSegments({ ...options, signal: AbortSignal.abort() }), {
      code: 'MEDIA_ABORTED',
    });
    assert.deepEqual(readdirSync(work), []);
  }));

test('全静音工程无需原素材输入，后段读取失败不发布残片、不删除分段', () =>
  fixture(async ({ job, work, ffmpeg, probe }) => {
    for (const track of job.timeline.tracks) track.muted = true;
    const file = join(work, 'first.mp4');
    const target = join(work, 'output.mp4');
    ffmpeg([
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=s=96x64:r=30',
      '-frames:v',
      '17',
      '-c:v',
      'libx264',
      '-bf',
      '0',
      '-video_track_timescale',
      '30000',
      file,
    ]);
    const options = { job, work, probes, map, total, target, signal: AbortSignal.timeout(15000) };
    await assert.rejects(joinSegments({ ...options, files: [file, join(work, 'missing.mp4')] }), {
      code: 'MEDIA_TOOL_FAILED',
    });
    assert.deepEqual(readdirSync(work), ['first.mp4']);
    await joinSegments({ ...options, files: [file] });
    assert.equal(probe(target).streams[1].duration_ts, 27200);
  }));
