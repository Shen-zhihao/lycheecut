// 两条成片校验路径仅使用本机生成的音画样本。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { measureMovie, mergeVisual } from '../../packages/renderer/wholeReview.cjs';
import { verifyEncodedFile } from '../../packages/renderer/exportVerify.cjs';
import { qualitySignals } from '../../packages/renderer/qualitySignals.cjs';
import { movieQuality } from '../../packages/renderer/movieQuality.cjs';
const size = { width: 96, height: 64 };
const timeline = { ...size, fps: 30 };
const ranges = (signals, kind) =>
  signals.issues
    .filter((issue) => issue.kind === kind)
    .map(({ startFrame, endFrame }) => [startFrame, endFrame]);
async function fixture(run) {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'lychee-signal-质检 '));
  try {
    let id = 0;
    function movie({ fps = 30, values, audio, pcm = false, delay = 0 }) {
      const file = join(work, ++id + (pcm ? '.mov' : '.mp4'));
      const bytes = Buffer.concat(
        values.map((value) => (Buffer.isBuffer(value) ? value : Buffer.alloc(96 * 64, value)))
      );
      execFileSync(
        process.env.LIKEAI_FFMPEG || 'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-f',
          'rawvideo',
          '-pixel_format',
          'gray',
          '-video_size',
          '96x64',
          '-framerate',
          String(fps),
          '-i',
          'pipe:0',
          ...(audio
            ? [
                '-itsoffset',
                String(delay),
                '-f',
                'lavfi',
                '-i',
                audio,
                '-ac',
                '2',
                '-c:a',
                pcm ? 'pcm_s24le' : 'aac',
              ]
            : []),
          '-c:v',
          'libx264',
          '-crf',
          '0',
          '-pix_fmt',
          'yuv420p',
          '-movie_timescale',
          '48000',
          file,
        ],
        { cwd: work, timeout: 15000, input: bytes }
      );
      return file;
    }
    await run(movie);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
}
function options(fps, sourceFrames, audio = 'none') {
  return {
    ...size,
    profile: {
      kind: 'video',
      codec: 'h264',
      container: audio === 'pcm' ? 'mov' : 'mp4',
      fps,
      audio,
      encoder: 'cpu',
    },
    sourceFrames,
    frames: Math.max(1, Math.round((sourceFrames * fps) / 30)),
    collectQuality: true,
  };
}
const measure = (file, frames, audio = true) =>
  measureMovie(file, timeline, frames, AbortSignal.timeout(15000), undefined, {
    audio,
    collectQuality: true,
  });

test('默认和自定义解码信号一致，兼容旧审片结果和半开区间', () =>
  fixture(async (movie) => {
    const values = [
      ...Array(15).fill(160),
      0,
      ...Array(8).fill(160),
      ...Array(6).fill(0),
      ...Array(60).fill(200),
    ];
    const file = movie({ values, audio: 'anullsrc=r=48000:cl=stereo:d=3' });
    const legacy = await measureMovie(file, timeline, 90, AbortSignal.timeout(15000));
    assert.ok(!Object.hasOwn(legacy, 'signals'));
    const { signals, ...original } = await measure(file, 90);
    assert.deepEqual(original, legacy);
    assert.deepEqual(signals?.checks, ['picture', 'repeat', 'audio', 'sync']);
    assert.deepEqual(ranges(signals, 'short_frame'), [[15, 16]]);
    assert.deepEqual(ranges(signals, 'black_frames'), [[24, 30]]);
    assert.deepEqual(ranges(signals, 'static_picture'), [[30, 90]]);
    assert.deepEqual(ranges(signals, 'long_silence'), [[0, 90]]);
    assert.deepEqual(ranges(signals, 'repeat_picture'), []);
    assert.deepEqual(signals.levels, Array(90).fill(0));
    const custom = await verifyEncodedFile(file, options(30, 90, 'aac'));
    assert.deepEqual(custom.signals, signals);
    assert.equal(custom.verifiedFrames, 90);
    assert.equal(custom.audioSamples, 144000);
  }));

test('50 fps 逐声道 RMS、窄脉冲削顶和两侧有声的短断音，片头片尾留白不报断音', () =>
  fixture(async (movie) => {
    const audio =
      "aevalsrc='0|if(between(n,24000,24007),1.1,if(between(t,0.2,1.8)*not(between(t,0.8,0.919999)),0.25*sin(2*PI*500*t),0))':s=48000:d=2";
    const file = movie({ values: Array(100).fill(100), fps: 50, audio, pcm: true });
    const { signals, audioSamples } = await verifyEncodedFile(file, options(50, 60, 'pcm'));
    assert.equal(audioSamples, 96000);
    assert.equal(signals?.levels.length, 100);
    assert.ok(Math.abs(signals.levels[20] - Math.sqrt(0.03125)) < 0.0001);
    assert.ok(signals.levels[25] < 0.3);
    assert.deepEqual(ranges(signals, 'audio_peak'), [[25, 26]]);
    assert.deepEqual(ranges(signals, 'audio_drop'), [[40, 46]]);
    assert.deepEqual(ranges(signals, 'av_offset'), []);
  }));

test('短循环需运动证据，正常静止、60 fps 成对帧和单次切换不报循环', () =>
  fixture(async (movie) => {
    const cycle = Array.from({ length: 15 }, (_, i) => 40 + i * 9);
    const repeat = movie({ values: [...cycle, ...cycle, ...cycle, ...cycle] });
    const { signals } = await measure(repeat, 60, false);
    assert.deepEqual(signals?.checks, ['picture', 'repeat']);
    assert.deepEqual(signals.levels, []);
    assert.equal(ranges(signals, 'repeat_picture').length, 1);
    const values = Array.from({ length: 120 }, (_, i) => 30 + Math.floor(i / 2) * 3);
    const normal = await verifyEncodedFile(movie({ values, fps: 60 }), options(60, 60));
    assert.deepEqual(normal.signals.issues, []);
    assert.equal(normal.audioSamples, null);
  }));

test('真实轨道延迟提示偏移，24 fps 极短选区的正常舍入不误报，取消仍失败', () =>
  fixture(async (movie) => {
    const delayed = movie({ values: Array(60).fill(80), audio: 'sine=r=48000:d=1.98', delay: 0.09 });
    const { signals } = await measure(delayed, 60);
    assert.ok(signals?.issues.some((issue) => issue.kind === 'av_offset'));
    const file = movie({ values: [120], fps: 24, audio: 'sine=r=48000,atrim=end_sample=1600' });
    const spec = options(24, 1, 'aac');
    const result = await verifyEncodedFile(file, spec);
    assert.equal(result.signals.levels.length, 1);
    assert.deepEqual(result.signals.issues, []);
    const controller = new AbortController();
    await assert.rejects(
      verifyEncodedFile(file, {
        ...spec,
        signal: controller.signal,
        report: ({ stage }) => {
          if (stage === 'verify-decode') controller.abort();
        },
      }),
      { code: 'MEDIA_ABORTED' }
    );
    await assert.rejects(verifyEncodedFile(file, { ...spec, width: 98 }));
  }));

test('高频闪切仅返回有界疑点，不携带原始画面或文件信息', () =>
  fixture(async (movie) => {
    const file = movie({ values: Array.from({ length: 220 }, (_, index) => (index % 4 === 1 ? 255 : 70)) });
    const { signals } = await measure(file, 220, false);
    assert.equal(signals.issues.length, 40);
    for (const issue of signals.issues) {
      assert.deepEqual(Object.keys(issue).sort(), ['endFrame', 'kind', 'severity', 'startFrame']);
      assert.ok(issue.startFrame >= 0 && issue.endFrame <= 220 && issue.endFrame > issue.startFrame);
    }
  }));

// 亮底、边栏和多行长短不一的内容。每页都使用独立的布局，不用整屏亮度变化冒充换页。
function slide(page, width = 16, height = 16) {
  const frame = Buffer.alloc(width * height, 232);
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y * 16) / height);
    const start = y * width;
    frame.fill(150, start, start + width / 8);
    if (row % 2 || row === 0) continue;
    const length = 4 + ((page * (row + 1) + row) % 9);
    frame.fill(145, start + (3 * width) / 16, start + ((3 + length) * width) / 16);
  }
  return frame;
}

function screenRecording(pages, fps = 30) {
  const frames = pages.reduce((sum, page) => sum + page.seconds * fps, 0);
  const stream = { start_time: 0, duration: frames / fps };
  const signals = qualitySignals({
    frames,
    fps,
    picture: stream,
    sound: stream,
    samples: (frames * 48000) / fps,
  });
  const active = Buffer.alloc((48000 * 4) / fps, 12);
  const quiet = Buffer.alloc(active.length);
  // 音画管道的完成顺序不确定，先交完所有画面再送音频。
  for (const { frame, seconds } of pages) {
    for (let i = 0; i < seconds * fps - 1; i++) signals.video(frame);
    const cursor = Buffer.from(frame);
    cursor[0] = 32;
    signals.video(cursor);
  }
  for (const { seconds, silent } of pages) {
    // 句间留白长于短断音窗口，不能让周期性的 0.2 秒断音混进静态画面的对照。
    for (let i = 0; i < seconds * fps; i++) signals.audio(silent || i % fps < fps * 0.4 ? quiet : active);
  }
  return signals.finish();
}

test('六分钟讲解录屏保留一个可定位的静态样本，不逐页扣分或提前耗尽报告', () => {
  const pages = Array.from({ length: 60 }, (_, page) => ({ frame: slide(page), seconds: 6 }));
  const signals = screenRecording(pages);
  const report = movieQuality({}, 10800, signals, 10800, 30, 0);
  assert.equal(report.score, 97);
  assert.equal(report.truncated, false);
  assert.equal(report.issues.length, 1);
  const [sample] = report.issues;
  assert.equal(sample.kind, 'static_picture');
  assert.equal(sample.severity, 'review');
  assert.equal(sample.startFrame % 180, 0);
  assert.equal(sample.endFrame - sample.startFrame, 179);
  assert.deepEqual(Object.keys(sample).sort(), ['endFrame', 'kind', 'severity', 'startFrame']);
  assert.deepEqual(Object.keys(report).sort(), [
    'checks',
    'fps',
    'frames',
    'issues',
    'offset',
    'score',
    'truncated',
    'version',
  ]);
});

test('持续有声也不豁免整片同一帧、指针抖动、纯色切换或只有两幅画面反复交替', () => {
  const frozen = screenRecording([{ frame: slide(0), seconds: 30 }]);
  assert.deepEqual(ranges(frozen, 'static_picture'), [[0, 899]]);
  for (const picture of [
    () => slide(0),
    (page) => Buffer.alloc(256, 110 + page * 4),
    (page) => slide(page % 2),
  ]) {
    const pages = Array.from({ length: 10 }, (_, page) => ({ frame: picture(page), seconds: 3 }));
    assert.equal(ranges(screenRecording(pages), 'static_picture').length, 10);
  }
});

test('不同帧率的课件内，静音页、异常长停留和无细节的冻结都单独保留', () => {
  for (const fps of [24, 60]) {
    const pages = Array.from({ length: 12 }, (_, page) => ({ frame: slide(page), seconds: 3 }));
    pages[3].silent = true;
    pages[5].frame = Buffer.alloc(256, 180);
    pages[7].seconds = 36;
    const signals = screenRecording(pages, fps);
    const stills = ranges(signals, 'static_picture');
    assert.equal(stills.length, 4);
    for (const [start, end] of [
      [9, 12],
      [15, 18],
      [21, 57],
    ])
      assert.ok(stills.some(([from, to]) => from === start * fps && to === end * fps - 1));
    assert.equal(ranges(signals, 'long_silence').length, 1);
    assert.equal(
      ranges(
        screenRecording(
          pages.map((page) => ({ ...page, silent: true })),
          fps
        ),
        'static_picture'
      ).length,
      pages.length
    );
  }
});

test('四十段静止后仍能记录黑场、单帧闪切和音频削顶，静态项让出名额', () => {
  const frames = 60 * 45 + 30;
  const stream = { start_time: 0, duration: frames / 30 };
  const signals = qualitySignals({ frames, fps: 30, picture: stream, sound: stream, samples: frames * 1600 });
  for (let i = 0; i < frames; i++) {
    const shade = i < 2700 ? 100 + Math.floor(i / 60) : i < 2706 || i === 2720 ? 0 : 160;
    signals.video(Buffer.alloc(256, shade));
  }
  const samples = Buffer.alloc(6400, 8);
  for (let i = 0; i < frames - 1; i++) signals.audio(samples);
  samples.writeInt16LE(32767);
  signals.audio(samples);
  const result = signals.finish();
  assert.equal(result.truncated, true);
  assert.equal(result.issues.length, 40);
  assert.deepEqual(ranges(result, 'black_frames'), [[2700, 2706]]);
  assert.deepEqual(ranges(result, 'short_frame'), [[2720, 2721]]);
  assert.deepEqual(ranges(result, 'audio_peak'), [[2729, 2730]]);
});

test('无音轨的片尾长冻结优先于前段短静止', () => {
  const signals = qualitySignals({ frames: 3900, fps: 30 });
  for (let i = 0; i < 3900; i++) signals.video(Buffer.alloc(256, 80 + Math.min(45, Math.floor(i / 60))));
  const result = signals.finish();
  assert.equal(result.truncated, true);
  assert.deepEqual(ranges(result, 'static_picture').at(-1), [2700, 3900]);
});

test('合入剪点后前段静止也不能挤掉单帧异常', () => {
  const visual = Array.from({ length: 200 }, (_, index) => ({
    kind: 'static_picture',
    startFrame: index * 90,
    endFrame: index * 90 + 60,
  }));
  const flash = { kind: 'short_frame', startFrame: 18300, endFrame: 18301 };
  const merged = mergeVisual(visual, [flash], false);
  assert.equal(merged.visualTruncated, true);
  assert.equal(merged.visual.length, 200);
  assert.deepEqual(merged.visual.at(-1), flash);
});

test('实解码的默认导出、自定义导出与按需开启的审片判断一致，旧调用和选区保持独立', () =>
  fixture(async (movie) => {
    const values = Array.from({ length: 9 }, (_, page) => Array(90).fill(slide(page, 96, 64))).flat();
    const file = movie({ values, audio: 'sine=r=48000:d=27' });
    const legacy = await measureMovie(file, timeline, 810, AbortSignal.timeout(15000));
    assert.equal(ranges({ issues: legacy.visual }, 'static_picture').length, 9);
    const standard = await measure(file, 810);
    const custom = await verifyEncodedFile(file, options(30, 810, 'aac'));
    assert.deepEqual(custom.signals, standard.signals);
    const expected = ranges(standard.signals, 'static_picture');
    assert.equal(expected.length, 1);
    assert.deepEqual(ranges({ issues: standard.visual }, 'static_picture'), expected);
    const review = (coverage) =>
      measureMovie(file, timeline, 810, AbortSignal.timeout(15000), undefined, {
        contentAwareStatic: true,
        coverage,
      });
    const full = await review();
    assert.deepEqual(ranges({ issues: full.visual }, 'static_picture'), expected);
    assert.equal(full.visualTruncated, false);
    assert.equal(Object.hasOwn(full, 'signals'), false);
    assert.deepEqual(full.levels, legacy.levels);
    assert.deepEqual(full.deltas, legacy.deltas);
    const selected = await review([{ startFrame: 270, endFrame: 360 }]);
    assert.deepEqual(selected.visual, [{ kind: 'static_picture', startFrame: 270, endFrame: 360 }]);
  }));
