// 合成 5 分钟口播，覆盖同一轮的干净停顿、修复、保留、配乐和合并复查。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
  realpathSync,
  readFileSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import {
  alignedSegments,
  chooseGaps,
  chooseGapsInScope,
  mergeCuts,
  wholeSource,
  pauseList,
  reviewedCuts,
} from '../../packages/renderer/runtime/wholeEdit.js';
import { stereoLevel, bytesPerFrame, quietThreshold } from '../../packages/renderer/stereoLevels.cjs';
import {
  compareWholeEdit,
  comparisonPlans,
  freezeComparisonAssets,
} from '../../scripts/compareWholeEdit.mjs';
import {
  cutEdgeFindings,
  measureMovie,
  mergeVisual,
  reviewMixWindow,
} from '../../packages/renderer/wholeReview.cjs';
import { mltRuntime } from '../../packages/renderer/media-encoding.cjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const captions = normalizeEditing({
  captions: [
    [0, 1],
    [2.2, 3.2],
    [4.4, 5.4],
    [6.6, 7.6],
    [8.8, 300],
  ].map(([start, end], index) => ({ start, end, text: '台词' + index })),
}).captions;
const clip = {
  id: 'main',
  asset: 'main',
  track: 'v1',
  in: 0,
  start: 0,
  duration: 9000,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const timeline = {
  ...emptyTimeline(),
  width: 160,
  height: 90,
  clips: [clip, { ...clip, track: 'a1', id: 'music', asset: 'music', volume_db: -15 }],
};
const editing = normalizeEditing({ captions });
test('多机位压缩停顿时跨切镜同步收拢主声，后续试剪仍可识别连续主声', async () => {
  const { requireLinearSource } = await import('../../packages/renderer/headlessCandidates.cjs');
  const { multicamMasterId, mainAudioClips } = await import('../src/domain/multitrack/index.ts');
  const master = { ...clip, id: 'voice', track: 'a1', in: 32, detachedFrom: multicamMasterId() };
  const original = {
    ...timeline,
    clips: [
      { ...clip, duration: 46, audioMuted: true },
      { ...clip, id: 'side', asset: 'side', start: 46, in: 46, duration: 8954, audioMuted: true },
      master,
    ],
  };
  const assets = { main: { kind: 'video', has_audio: true }, side: { kind: 'video', has_audio: false } };
  const source = wholeSource(original, editing, assets);
  assert.equal(source.music.length, 0);
  assert.equal(requireLinearSource({ timeline: original, assets }, editing).frames, 9000);
  const result = mergeCuts(original, editing, [
    { index: 0, start: 36, end: 60 },
    { index: 1, start: 108, end: 126 },
  ]);
  assert.deepEqual(
    mainAudioClips(result.timeline).map((item) => [item.start, item.in, item.duration]),
    [
      [0, 32, 36],
      [36, 92, 48],
      [84, 158, 8874],
    ]
  );
  assert.equal(requireLinearSource({ timeline: result.timeline, assets }, result.editing).frames, 8958);
  assert.equal(master.duration, 9000);
  for (const patch of [
    { detachedFrom: 'unknown' },
    { disabled: true },
    { duration: 8999 },
    { audioMuted: true },
    { splitLinked: true },
    { start: 2 },
    { detachedFrom: 'main' },
  ]) {
    assert.throws(
      () =>
        requireLinearSource(
          {
            timeline: { ...original, clips: [...original.clips.slice(0, 2), { ...master, ...patch }] },
            assets,
          },
          editing
        ),
      /not_ready/
    );
  }
});
const options = pauseList(captions, 12);
test('整片精剪按完整帧计算净删减，避免为一帧切出碎片', () => {
  const lines = (from, to) => [
    { start: 0, end: from / 30 },
    { start: to / 30, end: 100 },
  ];
  for (const pair of [
    [2295, 2308.5],
    [6461.4, 6475.4],
    [30, 43],
  ]) {
    const captions = lines(...pair);
    assert.deepEqual(pauseList(captions, 12), []);
    assert.deepEqual(chooseGaps(captions, 12, undefined, 99).chosen, []);
    assert.throws(() => chooseGaps(captions, 12, undefined, 99, [0]));
  }
  const [candidate] = pauseList(lines(30, 44), 12);
  assert.equal(candidate.rightStart - candidate.leftEnd - 12, 2);
});
test('三版对照拒绝错误切口和缺失的初剪证据，保留项只从复核版撤回', () => {
  const job = { timeline, editing, scope: { keepFrames: 12, indices: [0] } };
  const row = {
    index: 0,
    status: 'preserved',
    attempts: [{ start: 36, end: 60, tail: 'unknown', head: 'clear' }],
  };
  const report = {
    type: 'pause-trial',
    mode: 'whole',
    sourceFrames: 9000,
    frames: 9000,
    reviewed: false,
    rows: [row],
  };
  const versions = comparisonPlans(job, report);
  assert.deepEqual(
    versions.map((v) => v.frames),
    [9000, 8976, 9000]
  );
  assert.throws(() => comparisonPlans(job, { ...report, rows: [] }));
  assert.throws(() => comparisonPlans(job, { ...report, rows: [{ ...row, attempts: [] }] }));
  assert.throws(() => comparisonPlans(job, { ...report, rows: [{ ...row, status: 'passed' }] }));
  assert.throws(() =>
    comparisonPlans(job, { ...report, rows: [{ ...row, attempts: [{ ...row.attempts[0], start: 37 }] }] })
  );
});
test('验收渲染只读取隔离副本，源文件中途替换后恢复也不改变副本', async () => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'freeze-test-'));
  try {
    const file = path.join(dir, 'voice.mp4');
    writeFileSync(file, 'original');
    const source = { main: { path: file, kind: 'video' } };
    const frozen = await freezeComparisonAssets(source, dir);
    assert.notEqual(frozen.main.path, file);
    writeFileSync(file, 'changed');
    assert.equal(readFileSync(frozen.main.path, 'utf8'), 'original');
    await assert.rejects(
      freezeComparisonAssets({ main: { ...source.main, sha256: frozen.main.sha256 } }, dir),
      /素材与确认版本不一致/
    );
    writeFileSync(file, 'original');
    assert.equal(readFileSync(frozen.main.path, 'utf8'), 'original');
    assert.equal(source.main.path, file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('整片按原时码合并，保持配乐连续，片尾与字幕一起缩短，拒绝重复修改', () => {
  const before = JSON.stringify(timeline);
  const cuts = [
    { index: 0, start: 36, end: 60 },
    { index: 1, start: 108, end: 126 },
  ];
  const result = mergeCuts(timeline, editing, cuts);
  const music = result.timeline.clips.find((c) => c.track === 'a1');
  assert.deepEqual([music.in, music.start, music.duration], [0, 0, 8958]);
  assert.deepEqual(
    result.timeline.clips.filter((c) => c.track === 'v1').map((c) => [c.start, c.in]),
    [
      [0, 0],
      [36, 60],
      [84, 126],
    ]
  );
  assert.equal(result.editing.captions.at(-1).end, 298.6);
  assert.equal(JSON.stringify(timeline), before);
  assert.throws(() => mergeCuts(timeline, editing, [cuts[0], cuts[0]]));
  assert.throws(() => mergeCuts(timeline, editing, [{ index: 0, start: 20, end: 60 }]));
  assert.equal(options.length, 4);
});
test('共享选区先限范围再应用全片段容量，并统计范围内保护项', () => {
  const captions = [
    { id: 's1', start: 0, end: 1, text: '第一句' },
    { id: 's2', start: 2, end: 3, text: '第二句' },
    { id: 's3', start: 10, end: 11, text: '第三句' },
  ];
  assert.deepEqual(
    chooseGaps(captions, 12, undefined, 1).chosen.map((row) => row.index),
    [1]
  );
  const selected = chooseGapsInScope(captions, 12, undefined, 1, [0]);
  assert.deepEqual(
    selected.chosen.map((row) => row.index),
    [0]
  );
  assert.equal(selected.skipped, 0);
  const protectedGap = chooseGapsInScope(
    captions,
    12,
    { words: [{ start: 1.4, end: 1.6 }], unverified: [] },
    1,
    [0]
  );
  assert.equal(protectedGap.chosen.length, 0);
  assert.equal(protectedGap.skipped, 1);
  assert.equal(protectedGap.omitted.find((row) => row.index === 0)?.reason, 'speech');
});
test('混音窗口始终落在成片内，拒绝缺失的采样、越界切点和过载', () => {
  const levels = Array(8).fill(0.1);
  for (const [at, startFrame] of [
    [0, 0],
    [1, 0],
    [2, 0],
    [4, 2],
    [6, 4],
    [7, 4],
    [8, 4],
  ]) {
    assert.deepEqual(reviewMixWindow([...levels, 1], at, 8), { startFrame, endFrame: startFrame + 4 });
  }
  for (const at of [-1, 0.5, 9]) assert.throws(() => reviewMixWindow(levels, at, 8));
  assert.throws(() => reviewMixWindow(levels, 1, 3));
  assert.throws(() => reviewMixWindow(levels.slice(0, 7), 7, 8));
  for (const level of [NaN, 1, undefined]) {
    assert.throws(() => reviewMixWindow([level, ...levels], 1, 8));
    assert.throws(() => reviewMixWindow([...levels.slice(1), level], 7, 8));
  }
});

test('切点画面跳变和疑似短残帧只提示，不改动切点', () => {
  const deltas = Array.from({ length: 80 }, () => 0);
  deltas[30] = 256 * 60;
  deltas[31] = 256 * 60;
  const rows = [{ cut: { start: 30, end: 60 } }];
  assert.deepEqual(cutEdgeFindings(deltas, rows, 80), [
    { kind: 'cut_jump', startFrame: 29, endFrame: 31 },
    { kind: 'short_frame', startFrame: 30, endFrame: 31 },
  ]);
  assert.deepEqual(cutEdgeFindings(deltas, [{ cut: null }], 80), []);
  const merged = mergeVisual([], [{ kind: 'cut_jump', startFrame: 2, endFrame: 4 }], false);
  assert.deepEqual(merged, {
    visual: [{ kind: 'cut_jump', startFrame: 2, endFrame: 4 }],
    visualTruncated: false,
  });
  const capped = mergeVisual(
    [],
    Array.from({ length: 201 }, (_, index) => ({
      kind: 'short_frame',
      startFrame: index,
      endFrame: index + 1,
    })),
    false
  );
  assert.equal(capped.visual.length, 200);
  assert.equal(capped.visualTruncated, true);
});
test('双声道反相时仍保留人声能量', () => {
  const data = Buffer.alloc(bytesPerFrame);
  for (let i = 0; i < bytesPerFrame; i += 4) {
    data.writeInt16LE(8192, i);
    data.writeInt16LE(-8192, i + 2);
  }
  assert.equal(stereoLevel(data, 0), 0.25);
});
test('静音阈值按主轨底噪收窄，保持原有下限和上限', () => {
  assert.equal(quietThreshold(Array(10).fill(0)), 0.003);
  assert.equal(quietThreshold([...Array(20).fill(0.001), ...Array(80).fill(0.2)]), 0.003);
  assert.equal(quietThreshold([...Array(20).fill(0.00566), ...Array(80).fill(0.177)]), 0.008);
  assert.equal(quietThreshold([...Array(20).fill(0.004), ...Array(80).fill(0.06)]), 0.0048);
});
test('整片复核只接受向内收缩的修复，保留原因须与证据一致', () => {
  const base = { type: 'pause-trial', mode: 'whole', sourceFrames: 9000, frames: 9000, reviewed: false };
  const preserved = {
    index: 0,
    status: 'preserved',
    attempts: [{ start: 36, end: 60, tail: 'clipped', head: 'clipped' }],
  };
  const list = [options[0]];
  const parsed = reviewedCuts(list, 12, 9000, { ...base, rows: [{ ...preserved, reason: 'audio_content' }] });
  assert.equal(parsed.rows[0].reason, 'audio_content');
  assert.throws(() =>
    reviewedCuts(list, 12, 9000, { ...base, rows: [{ ...preserved, reason: 'unverified' }] })
  );
  assert.throws(() =>
    reviewedCuts(list, 12, 9000, {
      ...base,
      rows: [
        {
          index: 0,
          status: 'repaired',
          reason: 'audio_content',
          attempts: [
            { start: 36, end: 60, tail: 'clipped', head: 'clear' },
            { start: 40, end: 60, tail: 'clear', head: 'clear' },
          ],
        },
      ],
    })
  );
  const repaired = reviewedCuts(list, 12, 9000, {
    ...base,
    frames: 8980,
    reviewed: true,
    rows: [
      {
        index: 0,
        status: 'repaired',
        attempts: [
          { start: 36, end: 60, tail: 'clipped', head: 'clear' },
          { start: 40, end: 60, tail: 'clear', head: 'clear' },
        ],
      },
    ],
  });
  assert.deepEqual([repaired.rows[0].status, repaired.removed], ['repaired', 20]);
});
test('仅在粗分段正文完全匹配时收紧字幕，保留用户改写和声词保护区', () => {
  const original = [
    { id: 'segment_1', text: '你好！', start: 0, end: 2 },
    { id: 'segment_2', text: '价格 12', start: 2, end: 5 },
  ];
  const speech = {
    skipped: 0,
    captions: [
      { start: 0.2, end: 1, text: '你好' },
      { start: 2.5, end: 4, text: '价格 13' },
    ],
    words: [],
  };
  const source = {
    tracks: timeline.tracks,
    clips: [
      { ...clip, asset: 'asset_1', duration: 60 },
      { ...clip, asset: 'asset_2', start: 60, duration: 90 },
    ],
  };
  const aligned = alignedSegments(original, speech, source);
  const corrected = [{ ...original[0], start: 0.1, end: 1.8 }, original[1]];
  assert.equal(alignedSegments(corrected, speech, source), corrected);
  assert.equal(alignedSegments(original, { ...speech, captions: [] }, source), original);
  const skipped = chooseGaps(captions, 12, { words: [], unverified: [{ start: 30, end: 66 }] }, 99);
  assert.deepEqual(
    skipped.chosen.map((item) => item.index),
    [1, 2, 3]
  );
  assert.deepEqual(
    skipped.omitted.map((item) => [item.start, item.end, item.reason]),
    [[30, 66, 'unverified']]
  );
  assert.deepEqual(
    chooseGaps(captions, 12, undefined, 2).omitted.map((item) => item.reason),
    ['capacity', 'capacity']
  );
  assert.deepEqual(
    chooseGaps(captions, 12, undefined, 99, [1, 3]).omitted.map((item) => [item.index, item.reason]),
    [
      [0, 'excluded'],
      [2, 'excluded'],
    ]
  );
  assert.deepEqual(aligned, [{ ...original[0], start: 0.2, end: 1 }, original[1]]);
  assert.equal(original[0].end, 2);
  assert.equal(chooseGaps(aligned, 12, speech, 99).chosen.length, 1);
  speech.words.push({ start: 1.3, end: 1.6 });
  assert.equal(chooseGaps(aligned, 12, speech, 99).skipped, 1);
  assert.throws(() => chooseGaps(aligned, 12, speech, 99, [0]));
  assert.equal(chooseGaps(captions, 12, undefined, 2).skipped, 2);
});
let skip;
try {
  mltRuntime();
} catch (error) {
  if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1') throw error;
  skip = '需要本机 MLT';
}
const bin = (name) => {
  const file = path.join(
    root,
    'client/build/resources/bin',
    name + (process.platform === 'win32' ? '.exe' : '')
  );
  return existsSync(file) ? file : name;
};
const ffmpeg = process.env.LIKEAI_FFMPEG || bin('ffmpeg');
test('长片 30 fps 字幕在第 3702 和 6474 帧按时显示，结束帧不残留', { skip }, () => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'caption-edges-'));
  try {
    const input = path.join(dir, 'source.mp4'),
      output = path.join(dir, 'burned.mp4'),
      file = path.join(dir, 'job.json');
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=black:s=96x64:r=30:d=216',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      input,
    ]);
    const starts = [3, 3702, 6474],
      frames = 6480;
    const job = {
      schema_version: 1,
      kind: 'timeline',
      subtitles: true,
      output: { path: output },
      timeline: { ...timeline, width: 96, height: 64, clips: [{ ...clip, duration: frames }] },
      assets: { main: { path: input, kind: 'video', has_audio: false, duration: 216 } },
      editing: normalizeEditing({
        captions: starts.map((frame) => ({ start: frame / 30, end: (frame + 3) / 30, text: '字' })),
        caption_style: { y: 50, font_size: 24 },
      }),
    };
    writeFileSync(file, JSON.stringify(job));
    const env = {
      ...process.env,
      LIKEAI_WORK_DIR: path.join(dir, 'work'),
      LIKEAI_MEDIA_CACHE_DIR: path.join(dir, 'cache'),
      LIKEAI_FFMPEG: ffmpeg,
      LIKEAI_FFPROBE: process.env.LIKEAI_FFPROBE || bin('ffprobe'),
    };
    execFileSync(process.execPath, [path.join(root, 'packages/renderer/cli.cjs'), '--job', file], {
      env,
      input: '',
      timeout: 90000,
    });
    const levels = execFileSync(ffmpeg, [
      '-v',
      'error',
      '-i',
      output,
      '-vf',
      'scale=1:1:flags=area',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    assert.equal(levels.length, frames);
    assert.deepEqual(
      Array.from(levels.keys()).filter((i) => levels[i] > 1),
      starts.flatMap((i) => [i, i + 1, i + 2])
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('实际渲染最短留白的首尾两刀，混音证据只覆盖成片首尾各四帧', { skip }, () => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'whole-edges-'));
  try {
    const main = path.join(dir, 'voice.mp4'),
      music = path.join(dir, 'music.wav');
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:size=160x90:rate=30:duration=3.2',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='0.2*sin(440*2*PI*t)*(lt(t,1/30)+between(t,37/30,59/30)+gte(t,95/30))':s=48000:d=3.2",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      main,
    ]);
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=211:duration=3.2:sample_rate=48000',
      music,
    ]);
    const job = {
      schema_version: 1,
      kind: 'pause-trial',
      reviewed: true,
      scope: { mode: 'whole', keepFrames: 2, indices: [0, 1] },
      timeline: { ...timeline, clips: timeline.clips.map((item) => ({ ...item, duration: 96 })) },
      editing: normalizeEditing({
        captions: [
          [0, 1],
          [37, 59],
          [95, 96],
        ].map(([start, end], index) => ({ start: start / 30, end: end / 30, text: '台词' + index })),
      }),
      assets: {
        main: { path: main, kind: 'video', has_audio: true, duration: 3.2 },
        music: { path: music, kind: 'audio', has_audio: true, duration: 3.2 },
      },
    };
    const file = path.join(dir, 'job.json');
    writeFileSync(file, JSON.stringify(job));
    const env = {
      ...process.env,
      LIKEAI_WORK_DIR: path.join(dir, 'work'),
      LIKEAI_MEDIA_CACHE_DIR: path.join(dir, 'cache'),
      LIKEAI_FFMPEG: ffmpeg,
      LIKEAI_FFPROBE: process.env.LIKEAI_FFPROBE || bin('ffprobe'),
    };
    const report = JSON.parse(
      execFileSync(process.execPath, [path.join(root, 'packages/renderer/cli.cjs'), '--job', file], {
        env,
        encoding: 'utf8',
        input: '',
        timeout: 60000,
      })
        .trim()
        .split('\n')
        .at(-1)
    );
    assert.deepEqual(
      report.rows.map((row) => row.status),
      ['passed', 'passed']
    );
    assert.equal(report.frames, 28);
    assert.deepEqual(report.musicCheck.mixWindows, [
      { startFrame: 0, endFrame: 4 },
      { startFrame: 24, endFrame: 28 },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('缓慢变化不能累计成静帧，紧随其后的两秒定格仍需提示', { skip }, async () => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'whole-still-'));
  try {
    const file = path.join(dir, 'slow.mp4');
    const frames = Buffer.alloc(160 * 90 * 150, 200);
    for (let frame = 0; frame < 90; frame++) {
      const start = frame * 160 * 90;
      frames.fill(60, start, start + 160 * 90);
      for (let y = 0; y < 90; y++) {
        const offset = start + y * 160;
        frames.fill(60 + frame, offset, offset + 20);
      }
    }
    execFileSync(
      ffmpeg,
      [
        '-v',
        'error',
        '-f',
        'rawvideo',
        '-pixel_format',
        'gray',
        '-video_size',
        '160x90',
        '-framerate',
        '30',
        '-i',
        'pipe:0',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=stereo',
        '-t',
        '5',
        '-c:v',
        'libx264',
        '-crf',
        '0',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        file,
      ],
      { input: frames }
    );
    const result = await measureMovie(file, timeline, 150, new AbortController().signal);
    assert.deepEqual(result.visual, [
      { kind: 'scene_change', startFrame: 90, endFrame: 91 },
      { kind: 'static_picture', startFrame: 90, endFrame: 150 },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('实际渲染、审片、边界吸附、复核后仅应用通过项，原声与配乐独立核对', { skip }, async () => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'whole-edit-'));
  try {
    // 201 帧交替黑白恰好 200 个切换，多一个切换才算截断。
    for (const count of [201, 202]) {
      const flicker = path.join(dir, 'visual-' + count + '.mp4');
      execFileSync(ffmpeg, [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        "color=white:size=160x90:rate=30,negate=enable='mod(n,2)'",
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=stereo',
        '-t',
        String(count / 30),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        flicker,
      ]);
      const evidence = await measureMovie(flicker, timeline, count, new AbortController().signal);
      assert.equal(evidence.visual.length, 200);
      assert.equal(evidence.visualTruncated, count === 202);
    }
    const main = path.join(dir, 'voice.mp4'),
      music = path.join(dir, 'music.wav');
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:size=160x90:rate=30:duration=300',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='0.2*sin(440*2*PI*t)*(lt(t,1)+between(t,2.2,3.52)+between(t,4.4,5.97)+between(t,6.6,7.6)+gte(t,8.48))':s=48000:d=300",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      main,
    ]);
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=211:duration=300:sample_rate=48000',
      music,
    ]);
    const job = {
      schema_version: 1,
      kind: 'pause-trial',
      reviewed: true,
      scope: { mode: 'whole', keepFrames: 12, indices: options.map((item) => item.index) },
      timeline,
      editing,
      assets: {
        main: { path: main, kind: 'video', has_audio: true, duration: 300 },
        music: { path: music, kind: 'audio', has_audio: true, duration: 300 },
      },
    };
    const file = path.join(dir, 'job.json'),
      work = path.join(dir, 'work');
    const env = {
      ...process.env,
      LIKEAI_WORK_DIR: work,
      LIKEAI_MEDIA_CACHE_DIR: path.join(dir, 'cache'),
      LIKEAI_FFMPEG: ffmpeg,
      LIKEAI_FFPROBE: process.env.LIKEAI_FFPROBE || bin('ffprobe'),
    };
    const comparison = await compareWholeEdit({ ...job, subtitles: true }, dir, env);
    const { report, summary } = comparison;
    assert.deepEqual(
      summary.versions.map((item) => item.frames),
      [9000, 8904, 8942]
    );
    assert.deepEqual(
      summary.versions[2].cuts.map((item) => item.index),
      [0, 1, 2, 3]
    );
    assert.deepEqual(
      summary.versions[2].cuts.map((item) => item.outputFrame),
      [36, 88, 148, 190]
    );
    for (const item of summary.versions) {
      assert.equal(item.subtitles, true);
      assert.ok(Math.abs(item.audioSamples - item.frames * 1600) <= 1920);
      assert.match(item.sha256, /^[a-f0-9]{64}$/);
      assert.ok(existsSync(path.join(comparison.directory, item.version + '.mp4')));
    }
    assert.doesNotMatch(JSON.stringify(summary), new RegExp('台词|voice.mp4|music.wav|/private/'));
    assert.deepEqual(readdirSync(comparison.directory).sort(), [
      'A.mp4',
      'B.mp4',
      'C.mp4',
      'comparison.json',
    ]);
    assert.equal(report.type, 'pause-trial');
    assert.deepEqual(
      report.rows.map((item) => item.status),
      ['passed', 'repaired', 'repaired', 'repaired']
    );
    assert.equal(report.frames, 8942);
    assert.equal(report.music, 'continuous');
    const persisted = JSON.parse(readFileSync(path.join(comparison.directory, 'comparison.json'), 'utf8'));
    assert.deepEqual(persisted.visual, report.visual);
    assert.equal(persisted.visualTruncated, false);
    assert.equal(persisted.visualVersion, 'C');
    assert.deepEqual(persisted.musicCheck, {
      startFrame: 0,
      endFrame: 8942,
      quietFrames: 6,
      quietThreshold: 0.0015,
      mixWindows: [
        { startFrame: 34, endFrame: 38 },
        { startFrame: 86, endFrame: 90 },
        { startFrame: 146, endFrame: 150 },
        { startFrame: 188, endFrame: 192 },
      ],
    });
    assert.equal(report.reviewed, true);
    assert.deepEqual(report.visual, [{ kind: 'static_picture', startFrame: 0, endFrame: 8942 }]);
    assert.ok(!existsSync(work));
    assert.equal(summary.versions[1].ranges[1].sourceStartFrame, 60);
    assert.equal(summary.versions[1].ranges[1].outputStartFrame, 36);
    assert.equal(summary.versions[2].ranges.at(-1).outputEndFrame, 8942);
    assert.equal(summary.versions[2].ranges.at(-1).sourceEndFrame, 9000);
    assert.match(summary.scopeDigest, /^[a-f0-9]{64}$/);
    const filesBefore = readdirSync(dir);
    await assert.rejects(
      compareWholeEdit({ ...job, subtitles: true, scope: { ...job.scope, indices: [400] } }, dir, env),
      /对照未完成/
    );
    assert.deepEqual(readdirSync(dir), filesBefore);
    const out = path.join(dir, 'final.mp4');
    env.LIKEAI_WORK_DIR = path.join(dir, 'export-work');
    const deliver = {
      ...job,
      kind: 'timeline',
      verifyMovie: true,
      subtitles: true,
      output: { path: out },
      timeline: { ...timeline, clips: timeline.clips.map((row) => ({ ...row, duration: 240 })) },
      editing: normalizeEditing({ captions: captions.slice(0, 4) }),
    };
    writeFileSync(file, JSON.stringify(deliver));
    const last = JSON.parse(
      execFileSync(process.execPath, [path.join(root, 'packages/renderer/cli.cjs'), '--job', file], {
        env,
        encoding: 'utf8',
        input: '',
        timeout: 60000,
      })
        .trim()
        .split('\n')
        .at(-1)
    );
    assert.equal(last.type, 'result');
    assert.equal(last.verifiedFrames, 240);
    assert.match(last.verifiedSha256, /^[0-9a-f]{64}$/);
    assert.ok(Math.abs(last.audioSamples - 384000) <= 1920);
    assert.equal(last.subtitle_pass, true);
    assert.ok(existsSync(out));
    const plain = path.join(dir, 'plain.mp4');
    writeFileSync(file, JSON.stringify({ ...deliver, subtitles: false, output: { path: plain } }));
    const plainResult = JSON.parse(
      execFileSync(process.execPath, [path.join(root, 'packages/renderer/cli.cjs'), '--job', file], {
        env,
        encoding: 'utf8',
        input: '',
        timeout: 60000,
      })
        .trim()
        .split('\n')
        .at(-1)
    );
    assert.equal(plainResult.verifiedFrames, last.verifiedFrames);
    assert.equal(plainResult.subtitle_pass, false);
    const picture = (movie) =>
      execFileSync(ffmpeg, [
        '-v',
        'error',
        '-ss',
        '0.5',
        '-i',
        movie,
        '-frames:v',
        '1',
        '-pix_fmt',
        'gray',
        '-f',
        'rawvideo',
        'pipe:1',
      ]);
    const burned = picture(out),
      blank = picture(plain);
    assert.equal(burned.length, 160 * 90);
    assert.ok(burned.some((level, index) => Math.abs(level - blank[index]) > 32));
    const shortJob = {
      ...job,
      scope: { mode: 'whole', keepFrames: 12, indices: [0] },
      timeline: {
        ...timeline,
        clips: [
          { ...clip, duration: 240 },
          { ...timeline.clips[1], duration: 60 },
        ],
      },
      editing: deliver.editing,
    };
    writeFileSync(file, JSON.stringify(shortJob));
    const shortReport = JSON.parse(
      execFileSync(process.execPath, [path.join(root, 'packages/renderer/cli.cjs'), '--job', file], {
        env,
        encoding: 'utf8',
        input: '',
        timeout: 60000,
      })
        .trim()
        .split('\n')
        .at(-1)
    );
    assert.equal(shortReport.music, 'gaps');

    assert.ok(!JSON.stringify(report).includes('台词') && !JSON.stringify(report).includes(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('自适应底噪与边界吸附保留真实音频，并区分保留原因', { skip }, () => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'whole-reasons-'));
  try {
    const main = path.join(dir, 'voice.mp4');
    const expression =
      '0.008*sin(3000*2*PI*t)+0.25*sin(440*2*PI*t)*(lt(t,1)+between(t,2.4,3.4)+between(t,4.8,6.38)+between(t,7.2,8.18)+between(t,9.6,11.58)+between(t,12,13))+0.06*sin(660*2*PI*t)*(between(t,3.4,4.8)+between(t,8.7,9.0))';
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:size=160x90:rate=30:duration=13',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='" + expression + "':s=48000:d=13",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      '-ac',
      '2',
      main,
    ]);
    const localCaptions = normalizeEditing({
      captions: [
        [0, 1],
        [2.4, 3.4],
        [4.8, 5.8],
        [7.2, 8.2],
        [9.6, 10.6],
        [12, 13],
      ].map(([start, end], index) => ({ start, end, text: '台词' + index })),
    }).captions;
    const job = {
      schema_version: 1,
      kind: 'pause-trial',
      reviewed: true,
      scope: { mode: 'whole', keepFrames: 12, indices: [0, 1, 2, 3, 4] },
      timeline: {
        ...emptyTimeline(),
        width: 160,
        height: 90,
        clips: [
          {
            id: 'main',
            asset: 'main',
            track: 'v1',
            start: 0,
            in: 0,
            duration: 390,
            fade_in: 0,
            fade_out: 0,
            volume_db: 0,
          },
        ],
      },
      editing: normalizeEditing({ captions: localCaptions }),
      assets: { main: { path: main, kind: 'video', has_audio: true, duration: 13 } },
    };
    const file = path.join(dir, 'job.json'),
      work = path.join(dir, 'work');
    writeFileSync(file, JSON.stringify(job));
    const env = {
      ...process.env,
      LIKEAI_WORK_DIR: work,
      LIKEAI_MEDIA_CACHE_DIR: path.join(dir, 'cache'),
      LIKEAI_FFMPEG: ffmpeg,
      LIKEAI_FFPROBE: process.env.LIKEAI_FFPROBE || bin('ffprobe'),
    };
    const report = JSON.parse(
      execFileSync(process.execPath, [path.join(root, 'packages/renderer/cli.cjs'), '--job', file], {
        env,
        encoding: 'utf8',
        input: '',
        timeout: 60000,
      })
        .trim()
        .split('\n')
        .at(-1)
    );
    const { rows, removed } = reviewedCuts(pauseList(localCaptions, 12), 12, 390, report);
    assert.deepEqual(
      rows.map((row) => row.status),
      ['passed', 'preserved', 'repaired', 'preserved', 'preserved']
    );
    assert.deepEqual(
      [rows[1].reason, rows[3].reason, rows[4].reason],
      ['audio_content', 'audio_content', 'short_pause']
    );
    assert.deepEqual(
      rows[2].attempts.map((attempt) => [attempt.start, attempt.end, attempt.tail, attempt.head]),
      [
        [180, 210, 'clipped', 'clear'],
        [198, 210, 'clear', 'clear'],
      ]
    );
    assert.equal(removed, 42);
    assert.equal(report.frames, 348);
    assert.deepEqual(readdirSync(work), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('多处停顿剪辑同步收拢图文和译文，不改变原项目', () => {
  const source = {
    ...timeline,
    graphics: [
      {
        id: 'a',
        kind: 'shape',
        shape: 'ellipse',
        start: 60,
        duration: 90,
        motionFrames: 15,
        entrance: 'rise',
        exit: 'fade',
      },
    ],
  };
  const translations = {
    ...editing,
    caption_tracks: [
      {
        id: 'english',
        label: '英文',
        language: 'en',
        enabled: true,
        captions: [{ id: 'a', start: 2, end: 3, text: 'Second' }],
      },
    ],
  };
  const result = mergeCuts(source, translations, [
    { index: 0, start: 36, end: 60 },
    { index: 1, start: 108, end: 126 },
  ]);
  assert.deepEqual([result.timeline.graphics[0].start, result.timeline.graphics[0].duration], [36, 72]);
  assert.equal(result.editing.caption_tracks[0].captions[0].start, 1.2);
  assert.equal(source.graphics[0].start, 60);
  assert.equal(translations.caption_tracks[0].captions[0].start, 2);
});

test('压缩停顿后节目入出点和标记随原画面移动，二次试听不会重复扣减', () => {
  const input = {
    ...timeline,
    inFrame: 42,
    outFrame: 140,
    markers: [35, 65, 122].map((frame) => ({ id: 'm' + frame, frame, label: 'test', color: '#abcdef' })),
  };
  const before = structuredClone(input);
  const result = mergeCuts(input, editing, [
    { index: 0, start: 37, end: 59 },
    { index: 1, start: 104, end: 124 },
  ]);
  assert.deepEqual(
    result.timeline.markers.map((marker) => marker.frame),
    [35, 43, 82]
  );
  assert.deepEqual([result.timeline.inFrame, result.timeline.outFrame], [37, 98]);
  assert.deepEqual(mergeCuts(result.timeline, result.editing, []).timeline.markers, result.timeline.markers);
  assert.deepEqual(input, before);
});
