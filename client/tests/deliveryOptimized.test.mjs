// 用本地合成母版核对交付时的逐包复制、字幕时基、音画选区及取消。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
const { deliveryVideoFilters, renderDelivery } = await import('@/packages/renderer/delivery.cjs').finally(
  () => hooks.deregister()
);

const timeline = { width: 160, height: 96, fps: 30 };
const delivery = { width: 160, height: 96, x: 0.5, y: 0.5, start: 0, end: 60 };
const editing = { captions: [{ start: 1, end: 1.5, text: '测试' }] };
const burn = ['settb=1/1000', 'ass=captions.ass:fontsdir=fonts', 'settb=1/30'];

test('一次合成只提供画面滤镜，字幕按源时长变速并使用最终画幅', () => {
  const work = mkdtempSync(join(tmpdir(), 'lycheecut-delivery-opt-'));
  try {
    const options = { work, total: 60, sourceTotal: 120 };
    const job = {
      timeline,
      subtitles: true,
      editing: {
        automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] },
        captions: [{ start: 3, end: 4, text: '字幕' }],
      },
    };
    assert.equal(typeof deliveryVideoFilters, 'function');
    assert.deepEqual(deliveryVideoFilters(job, options), burn);
    const ass = () => readFileSync(join(work, 'captions.ass'), 'utf8');
    assert.match(ass(), /PlayResX: 160\nPlayResY: 96/);
    assert.match(ass(), /Dialogue: 0,0:00:01\.50,0:00:02\.00,.*字幕/);
    assert.ok(existsSync(join(work, 'fonts', 'NotoSansSC.ttf')));
    const resized = { ...delivery, width: 128, height: 128, x: 0.25 };
    assert.deepEqual(deliveryVideoFilters({ ...job, delivery: resized }, options), [
      'scale=128:128:force_original_aspect_ratio=increase:force_divisible_by=2',
      'crop=128:128:(iw-ow)*0.25:(ih-oh)*0.5:exact=1',
      'setsar=1',
      ...burn,
    ]);
    assert.match(ass(), /PlayResX: 128\nPlayResY: 128/);
    assert.deepEqual(deliveryVideoFilters({ ...job, subtitles: false }, options), []);
    assert.throws(
      () => deliveryVideoFilters({ ...job, delivery: { ...resized, end: 61 } }, options),
      /入出点/
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('FFmpeg 交付只编码需要变更的流', async (context) => {
  const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const ffprobe = process.env.LIKEAI_FFPROBE || 'ffprobe';
  const previousHardware = process.env.LIKEAI_MEDIA_HARDWARE;
  const work = mkdtempSync(join(tmpdir(), 'lycheecut-delivery-opt-'));
  try {
    process.env.LIKEAI_MEDIA_HARDWARE = 'off';
    const options = { cwd: work, timeout: 15000 };
    if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS !== '1') {
      const filters = spawnSync(ffmpeg, ['-v', 'error', '-filters'], { ...options, encoding: 'utf8' });
      if (!/\bass\s+V->V/.test(filters.stdout) || spawnSync(ffprobe, ['-version'], options).error)
        return context.skip('需要支持 libass 的 FFmpeg 和 FFprobe');
    }
    const input = join(work, 'source.mp4');
    const run = (...args) => execFileSync(ffmpeg, ['-v', 'error', '-nostdin', ...args], options);
    run(
      '-f',
      'lavfi',
      '-i',
      'color=black:s=160x96:r=30:d=2',
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0.1*sin(2*PI*440*t)*between(t\\,1\\,1.5):s=48000:d=2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-ac',
      '2',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      input
    );
    const packets = (file, stream) =>
      execFileSync(
        ffprobe,
        [
          '-v',
          'error',
          '-select_streams',
          stream,
          '-show_packets',
          '-show_data_hash',
          'sha256',
          '-show_entries',
          'packet=pts,dts,duration,data_hash',
          '-of',
          'compact',
          file,
        ],
        options
      );
    const sourceVideo = packets(input, 'v');
    const sourceAudio = packets(input, 'a');
    assert.ok(sourceVideo.length && sourceAudio.length);
    const videoInfo = (file) =>
      execFileSync(
        ffprobe,
        [
          '-v',
          'error',
          '-select_streams',
          'v',
          '-show_entries',
          'stream=width,height,nb_frames',
          '-of',
          'csv=p=0',
          file,
        ],
        { ...options, encoding: 'utf8' }
      ).trim();
    const render = async (name, changes, subtitles = false, overrides = {}) => {
      const target = join(work, name + '.mp4');
      const stages = new Set();
      const result = await renderDelivery(
        { timeline, editing, subtitles, delivery: { ...delivery, ...changes } },
        {
          work,
          input,
          target,
          total: 60,
          sourceTotal: 60,
          signal: AbortSignal.timeout(15000),
          report: ({ stage }) => stages.add(stage),
          ...overrides,
        }
      );
      return { target, stages: [...stages], backend: result.plan.backend };
    };

    await context.test('关闭字幕后仅调响度，视频包和时间戳不变', async () => {
      const output = await render('normalize', { loudness: -14 });
      assert.ok(sourceVideo.equals(packets(output.target, 'v')), '视频包被改写');
      assert.ok(!sourceAudio.equals(packets(output.target, 'a')));
      assert.equal(output.backend, 'copy');
      assert.deepEqual(output.stages, ['audio-normalize']);
    });

    await context.test('全长取景、烧录字幕均保留音频包和时间戳', async () => {
      const cropped = await render('crop', { width: 128, height: 128 });
      const captioned = await render('caption', { loudness: null }, true);
      for (const output of [cropped, captioned]) {
        assert.ok(sourceAudio.equals(packets(output.target, 'a')), '音频包被改写');
        assert.ok(!sourceVideo.equals(packets(output.target, 'v')));
        assert.deepEqual(output.stages, ['delivery-encode']);
        assert.equal(output.backend, 'cpu');
      }
      assert.equal(videoInfo(cropped.target), '128,128,60');
      assert.equal(videoInfo(captioned.target), '160,96,60');
    });

    await context.test('同时调响度和烧字幕时两条流都要编码', async () => {
      const output = await render('both', { loudness: -16 }, true);
      assert.equal(output.backend, 'cpu');
      assert.ok(!sourceAudio.equals(packets(output.target, 'a')));
      assert.deepEqual(output.stages, ['delivery-encode']);
    });

    await context.test('调响度叠加改尺寸或只裁一端时仍按目标画幅和帧数编码', async () => {
      for (const [name, changes, expected] of [
        ['width', { width: 128 }, '128,96,60'],
        ['height', { height: 128 }, '160,128,60'],
        ['head', { start: 7 }, '160,96,53'],
        ['tail', { end: 51 }, '160,96,51'],
      ]) {
        const output = await render(name, { ...changes, loudness: -16 });
        assert.equal(videoInfo(output.target), expected);
        assert.deepEqual(output.stages, ['delivery-encode']);
      }
    });

    await context.test('非零入点按半开区间裁剪，字幕和音频从同一帧开始及结束', async () => {
      const { target } = await render('range', { start: 24, end: 48 }, true);
      const gray = run('-i', target, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1');
      const pcm = run('-i', target, '-ac', '1', '-f', 's16le', 'pipe:1');
      const frameSize = 160 * 96;
      assert.equal(gray.length, 24 * frameSize);
      assert.ok(pcm.length >= 24 * 3200 && pcm.length < 24 * 3200 + 2048);
      for (let frame = 0; frame < 24; frame++) {
        const active = frame >= 6 && frame < 21;
        const pixels = gray.subarray(frame * frameSize, (frame + 1) * frameSize);
        const samples = new Int16Array(pcm.buffer, pcm.byteOffset + frame * 3200 + 800, 800);
        assert.equal(
          pixels.some((value) => value > 150),
          active,
          '字幕帧 ' + frame
        );
        assert.equal(
          samples.some((value) => Math.abs(value) > 500),
          active,
          '音频帧 ' + frame
        );
      }
    });

    await context.test('直接复制视频时取消和输入失败均传回调用方', async () => {
      const controller = new AbortController();
      await assert.rejects(
        render('cancel', { loudness: -16 }, false, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
          report: ({ stage }) => {
            if (stage === 'audio-normalize') controller.abort();
          },
        }),
        { code: 'MEDIA_ABORTED' }
      );
      await assert.rejects(
        render('missing', { loudness: -16 }, false, { input: join(work, 'missing.mp4') }),
        { code: 'MEDIA_TOOL_FAILED' }
      );
    });
  } finally {
    if (previousHardware === undefined) delete process.env.LIKEAI_MEDIA_HARDWARE;
    else process.env.LIKEAI_MEDIA_HARDWARE = previousHardware;
    rmSync(work, { recursive: true, force: true });
  }
});
