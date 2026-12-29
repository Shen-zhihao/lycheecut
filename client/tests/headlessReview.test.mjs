// 用合成文稿和本机编码的短片核对无界面审片，禁止返回正文或工程标识。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import tools from '../../contracts/mcp/headless/v1/tools.json' with { type: 'json' };
import desktopTools from '../../contracts/mcp/v1/tools.json' with { type: 'json' };
import { emptyTimeline } from '../../packages/editor-core/src/timeline.ts';
import { transcriptSource, subtitleReview } from '../../packages/editor-core/src/multitrack.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { reviewVideo, sceneCuts } from '../../packages/renderer/headlessReview.cjs';

const ajv = addFormats(new Ajv({ strict: false, allErrors: true }));
const videoSchema = ajv.compile(tools.find((tool) => tool.name === 'review_video').outputSchema);
const sceneSchema = ajv.compile(tools.find((tool) => tool.name === 'detect_scene_cuts').outputSchema);
const worker = fileURLToPath(new URL('../../packages/renderer/headlessEdit.cjs', import.meta.url));

test('独立后台两项审片结果与桌面公开结构一致', () => {
  for (const name of ['review_video', 'detect_scene_cuts'])
    assert.deepEqual(
      tools.find((tool) => tool.name === name).outputSchema,
      desktopTools.find((tool) => tool.name === name).outputSchema
    );
});
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === './script') return next('./script.ts', context);
    if (name.startsWith('@/'))
      return next(new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href, context);
    return next(name, context);
  },
});
const { createEditingSession } = await import('../src/pages/smartEdit/lib/wholeEdit/commands.ts').finally(
  () => hooks.deregister()
);

function clip(id, start, duration, track = 'v1') {
  return { id, track, asset: 'asset_1', start, duration, in: 30, fade_in: 0, fade_out: 0, volume_db: 0 };
}

function source() {
  const timeline = { ...emptyTimeline(), width: 96, height: 64, clips: [clip('private_take', 0, 150)] };
  const assets = {
    asset_1: {
      path: 'local',
      asset_id: 'private_video',
      sha256: 'a'.repeat(64),
      kind: 'video',
      duration: 10,
      has_audio: true,
    },
  };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const editing = normalizeEditing({
    captions: [
      { id: 'private_first', start: 0, end: 1, text: '单价13元' },
      { id: 'private_second', start: 2, end: 3, text: '嗯' },
      { id: 'private_third', start: 2.9, end: 4, text: '嗯' },
    ],
  });
  return { timeline, assets, editing, subtitles: true };
}

function speech(text = '单价十三元') {
  return {
    captions: [{ id: 'private_speech', start: 0, end: 1, text }],
    words: [],
    silence: [],
    skipped: 0,
    unverified: [],
  };
}

function desktop(source, args) {
  const snapshotId = crypto.randomUUID();
  const app = {
    ...source,
    captionProblem: subtitleReview(source.timeline, source.assets, source.editing.captions),
  };
  const session = createEditingSession(
    snapshotId,
    () => ({ app }),
    () => true,
    {
      receipts: new Map(),
      caller: 'private_caller',
      workspace: 'private_workspace',
      project: 'private_project',
      clips: [],
      script: false,
    }
  );
  try {
    return session.call({ name: 'review_video', arguments: { snapshotId, limit: 50, ...args } });
  } finally {
    session.close();
  }
}

function verifyReport(report) {
  assert.ok(videoSchema(report), ajv.errorsText(videoSchema.errors));
  assert.doesNotMatch(JSON.stringify(report), /private_|asset_1|单价|十三|三十|嗯|机密|\/Users|aaaaaaaa/);
}

test('原工程短片、离线、口癖、重复和重叠逐项对齐桌面，不取素材路径且不改工程', () => {
  const input = source();
  input.assets.offline = { kind: 'video', asset_id: 'private_old', path: '', missing: true };
  input.timeline.clips.push({ ...clip('private_lost', 120, 12, 'v2'), asset: 'offline' });
  input.timeline.tracks.push({ id: 'v2', name: '机密', kind: 'video', hidden: false, muted: true });
  const before = structuredClone(input);
  const report = reviewVideo(input, {});
  verifyReport(report);
  assert.deepEqual(report, desktop(input));
  assert.deepEqual(
    report.items.map(({ kind, startFrame }) => [kind, startFrame]),
    [
      ['possible_filler', 60],
      ['possible_repeat', 87],
      ['overlap', 87],
      ['possible_filler', 87],
      ['short_clip', 120],
      ['missing_asset', 120],
    ]
  );
  assert.ok(report.unchecked.includes('script_number_difference'));
  assert.ok(report.unchecked.includes('script_wording_difference'));
  assert.equal(report.compared, 0);
  assert.deepEqual(input, before);
});

test('字幕、实录、关联原稿独立比对；过期字幕及失去关联的原稿不能冒充已核对', () => {
  const input = source();
  input.editing.captions.length = 1;
  input.timeline.originals = [
    {
      projectId: 'private_project',
      segmentId: 'private_segment',
      versionId: 'private_version',
      slot: 'asset_1',
      number: 1,
      sha256: input.assets.asset_1.sha256,
      start: 30,
      end: 180,
      text: '单价三十元',
    },
  ];
  input.speech = speech();
  let report = reviewVideo(input);
  verifyReport(report);
  assert.equal(report.compared, 1);
  assert.deepEqual(report.items, [{ kind: 'script_number_difference', startFrame: 0, endFrame: 150 }]);
  assert.deepEqual(report, desktop(input));
  input.editing.captions[0].text = '单价三十元';
  report = reviewVideo(input);
  verifyReport(report);
  assert.deepEqual(
    report.items.map((row) => row.kind),
    ['number_difference', 'script_number_difference']
  );
  input.timeline.transcriptSource = 'stale';
  report = reviewVideo(input);
  assert.equal(report.compared, 0);
  assert.deepEqual(
    report.items.map((row) => row.kind),
    ['script_number_difference']
  );
  input.assets.asset_1.sha256 = 'b'.repeat(64);
  report = reviewVideo(input);
  assert.deepEqual(report, desktop(input));
  assert.deepEqual(report.items, [{ kind: 'script_unchecked', startFrame: 0, endFrame: 150 }]);
  assert.ok(report.unchecked.includes('script_wording_difference'));
});

test('缺少实录、对齐不可靠、缺少字幕和语音空白保留各自的检查边界', () => {
  const input = source();
  input.editing.captions = [];
  const blank = reviewVideo(input);
  assert.deepEqual(blank.items, [{ kind: 'no_captions', startFrame: 0 }]);
  assert.ok(blank.unchecked.includes('missing_caption'));
  input.speech = speech();
  input.speech.captions.push({ id: 'private_gap', start: 3, end: 4, text: '机密' });
  input.speech.unverified.push({ start: 60, end: 70, clipId: 'private_take', reason: 'no_speech' });
  input.editing.captions = [{ id: 'private', start: 0.5, end: 1.5, text: '单价三十元' }];
  const report = reviewVideo(input);
  verifyReport(report);
  assert.deepEqual(report, desktop(input));
  assert.equal(report.compared, 0);
  assert.deepEqual(report.items, [
    { kind: 'alignment_unchecked', startFrame: 0, endFrame: 30 },
    { kind: 'no_speech', startFrame: 60 },
    { kind: 'missing_caption', startFrame: 90 },
  ]);
  assert.ok(report.unchecked.includes('number_difference'));
});

test('独立整篇原稿按完整实录核对，不用字幕冒充对白，不捏造逐句位置', () => {
  const input = source();
  input.script = '单价三十元。机密';
  input.speech = speech();
  input.speech.captions.push({ id: 'private_line', start: 4, end: 4.7, text: '机密' });
  const report = reviewVideo(input);
  verifyReport(report);
  assert.equal(report.compared, 1);
  assert.ok(
    report.items.some(
      (row) => row.kind === 'script_number_difference' && row.startFrame === 0 && row.endFrame === 141
    )
  );
  input.script = '单价13元。其他';
  assert.ok(reviewVideo(input).items.some((row) => row.kind === 'script_wording_difference'));
  input.speech.unverified.push({ start: 32, end: 48, reason: 'unavailable', clipId: 'private_take' });
  const partial = reviewVideo(input);
  assert.ok(partial.unchecked.includes('script_number_difference'));
  assert.ok(partial.items.some((row) => row.kind === 'script_unchecked'));
  assert.ok(!partial.items.some((row) => row.kind === 'script_wording_difference'));
});

test('默认每页 50 项，超尾页空数组；非法分页和伪造的疑点类别不回显', () => {
  const input = source();
  input.timeline.clips = Array.from({ length: 60 }, (_, i) => clip('private_' + i, i * 5, 5));
  input.editing.captions = [];
  const first = reviewVideo(input);
  const last = reviewVideo(input, { offset: first.nextOffset });
  assert.deepEqual(
    [first.items.length, first.total, first.nextOffset, last.items.length, last.nextOffset],
    [50, 61, 50, 11, null]
  );
  for (const args of [{}, { offset: 1, limit: 3 }, { offset: 50 }, { offset: 99 }]) {
    const result = reviewVideo(input, args);
    verifyReport(result);
    assert.deepEqual(result, desktop(input, args));
  }
  for (const args of [
    { limit: 51 },
    { limit: 0 },
    { limit: 1.2 },
    { offset: -1 },
    { offset: NaN },
    { offset: 100001 },
    { path: '/Users/private_path' },
  ])
    assert.throws(() => reviewVideo(input, args), /invalid_input/);
  input.speech = speech();
  input.speech.unverified = [{ start: 0, end: 22, reason: '/Users/private_path' }];
  assert.throws(() => reviewVideo(input), /invalid_input/);
});

test('Rust 元数据只传占位路径和内容寻址素材编号时仍能核对原稿，缺失素材不可据此确认', () => {
  const input = source();
  input.editing.captions.length = 1;
  const file = input.assets.asset_1;
  file.asset_id = 'a'.repeat(64) + '.mp4';
  delete file.sha256;
  input.timeline.transcriptSource = transcriptSource(input.timeline, input.assets);
  input.timeline.originals = [
    {
      projectId: 'private_project',
      segmentId: 'private_seg',
      versionId: 'private_v',
      number: 1,
      slot: 'asset_1',
      sha256: 'a'.repeat(64),
      start: 30,
      end: 180,
      text: '机密十三元',
    },
  ];
  input.speech = speech();
  input.script = '单价十三元';
  const report = reviewVideo(input);
  verifyReport(report);
  assert.deepEqual(report.items, [{ kind: 'script_wording_difference', startFrame: 0, endFrame: 150 }]);
  assert.equal(file.sha256, undefined);
  file.missing = true;
  file.path = '';
  assert.deepEqual(
    reviewVideo(input).items.map((row) => row.kind),
    ['missing_asset', 'script_unchecked']
  );
  const dispatched = JSON.parse(
    execFileSync(process.execPath, [worker], {
      input: JSON.stringify({ action: 'review_video', source: input, args: { offset: 0, limit: 1 } }),
      encoding: 'utf8',
      timeout: 15000,
    })
  );
  assert.deepEqual(dispatched, reviewVideo(input, { offset: 0, limit: 1 }));
});

// 固定亮度帧由 FFmpeg 编码为真实 H.264。测试结束只回收该用例的临时目录。
function movie(t, values, { width = 96, height = 64, audio = false } = {}) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'cc-review-video-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'private_preview.mp4');
  const bytes = Buffer.concat(
    values.map((luma) => (Buffer.isBuffer(luma) ? luma : Buffer.alloc(width * height, luma)))
  );
  execFileSync(
    process.env.LIKEAI_FFMPEG || 'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-n',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-video_size',
      width + 'x' + height,
      '-framerate',
      '30',
      '-i',
      'pipe:0',
      ...(audio ? ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-c:a', 'aac', '-shortest'] : ['-an']),
      '-threads',
      '1',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '0',
      '-pix_fmt',
      'yuv420p',
      file,
    ],
    { input: bytes, timeout: 20000 }
  );
  return file;
}

function verifyScenes(report, frames) {
  assert.deepEqual(Object.keys(report).sort(), ['items', 'limitReached']);
  assert.ok(report.items.length <= 200);
  assert.ok(
    report.items.every(
      (row, index) =>
        row.startFrame >= 0 &&
        row.endFrame > row.startFrame &&
        row.endFrame <= frames &&
        (!index || row.startFrame >= report.items[index - 1].startFrame)
    )
  );
  for (let offset = 0; offset < Math.max(1, report.items.length); offset += 50) {
    const page = {
      status: 'succeeded',
      items: report.items.slice(offset, offset + 50),
      total: report.items.length,
      nextOffset: offset + 50 < report.items.length ? offset + 50 : null,
      frames,
      candidateId: crypto.randomUUID(),
      limitReached: report.limitReached,
    };
    assert.ok(sceneSchema(page), ajv.errorsText(sceneSchema.errors));
  }
  assert.doesNotMatch(JSON.stringify(report), /private_|asset_|\.mp4/);
}

test('原尺寸实测黑场、静止、突变与一帧闪切；隐藏、禁用和纯音频边界不产生画面剪点', async (t) => {
  const values = [
    ...Array(30).fill(170),
    0,
    ...Array(29).fill(170),
    ...Array(6).fill(0),
    ...Array(64).fill(255),
  ];
  const file = movie(t, values, { audio: true });
  const { timeline } = source();
  timeline.tracks.push(
    { id: 'hidden', kind: 'video', hidden: true },
    { id: 'off', kind: 'video', hidden: false }
  );
  timeline.clips = [
    clip('private_left', 0, 30),
    clip('private_right', 30, 100),
    clip('private_hidden', 0, 60, 'hidden'),
    { ...clip('disabled', 66, 20, 'off'), disabled: true },
    clip('sound', 60, 6, 'a1'),
  ];
  const result = await sceneCuts(file, timeline, 130, new AbortController().signal);
  verifyScenes(result, 130);
  const spans = (kind) =>
    result.items.filter((row) => row.kind === kind).map((row) => [row.startFrame, row.endFrame]);
  assert.deepEqual(spans('black_frames'), [[60, 66]]);
  assert.deepEqual(spans('static_picture'), [[66, 130]]);
  assert.deepEqual(spans('scene_change'), [
    [30, 31],
    [31, 32],
    [60, 61],
    [66, 67],
  ]);
  assert.deepEqual(spans('cut_jump'), [[29, 31]]);
  assert.deepEqual(spans('short_frame'), [[30, 31]]);
  assert.equal(result.limitReached, false);
});

test('缩小预览使用实测尺寸和全局输出映射，不能按剪前位置报告或凭边界臆测突变', async (t) => {
  const file = movie(t, [...Array(30).fill(230), ...Array(60).fill(65)], { width: 80, height: 48 });
  const { timeline } = source();
  timeline.width = 1280;
  timeline.height = 720;
  timeline.clips = [clip('one', 0, 60), clip('two', 60, 60), clip('three', 120, 60)];
  const editing = normalizeEditing({ automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } });
  const map = createTimeMap(editing.automation, 6);
  const result = await sceneCuts(file, timeline, 90, new AbortController().signal, map);
  verifyScenes(result, 90);
  assert.deepEqual(
    result.items.filter((row) => row.kind === 'cut_jump'),
    [{ kind: 'cut_jump', startFrame: 29, endFrame: 31 }]
  );
  assert.deepEqual(await sceneCuts(file, timeline, 90, t.signal, editing), result);
  await assert.rejects(
    sceneCuts(file, timeline, 90, new AbortController().signal),
    /invalid_input|verification_failed/
  );
});

test('非匀速曲线前两秒保持原速，后段加速不会按全片时长比例挪动剪点', async (t) => {
  const { timeline } = source();
  timeline.clips = [clip('first', 0, 60), clip('last', 60, 60)];
  const editing = normalizeEditing({
    automation: {
      version: 1,
      points: [
        { at: 0, speed: 1, gain: 1 },
        { at: 2, speed: 1, gain: 1 },
        { at: 3, speed: 2, gain: 1 },
      ],
    },
  });
  const map = createTimeMap(editing.automation, 4);
  const frames = Math.round(map.duration * 30);
  assert.ok(frames > 60 && frames < 115);
  const file = movie(t, [...Array(60).fill(250), ...Array(frames - 60).fill(24)]);
  const direct = await sceneCuts(file, timeline, frames, t.signal, editing);
  const projected = await sceneCuts(file, timeline, frames, t.signal, { ...editing, toOutput: map.toOutput });
  assert.deepEqual(direct, projected);
  assert.deepEqual(
    direct.items.filter((row) => row.kind === 'cut_jump'),
    [{ kind: 'cut_jump', startFrame: 59, endFrame: 61 }]
  );
});

test('实际 render_preview 产物按成片帧检查，回执对应同一版文件', async (t) => {
  const file = movie(t, [...Array(60).fill(235), ...Array(60).fill(45)], { audio: true });
  const directory = dirname(file);
  const input = source();
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
  input.assets.asset_1 = {
    kind: 'video',
    path: file,
    duration: 4,
    has_audio: true,
    asset_id: digest + '.mp4',
    sha256: digest,
  };
  input.subtitles = false;
  input.editing = normalizeEditing({ automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } });
  input.timeline.clips = [
    { ...clip('left', 0, 60), in: 0, effects: { opacity: 100 } },
    { ...clip('right', 60, 60), in: 60 },
  ];
  const work = join(directory, 'work');
  const result = JSON.parse(
    execFileSync(process.execPath, [worker], {
      cwd: directory,
      input: JSON.stringify({ action: 'render_preview', source: input, args: {} }),
      encoding: 'utf8',
      timeout: 30000,
      env: {
        ...process.env,
        TMPDIR: directory,
        LIKEAI_WORK_DIR: work,
        LIKEAI_MEDIA_CACHE_DIR: join(directory, 'cache'),
        LIKEAI_MEDIA_HARDWARE: 'off',
      },
    })
  );
  assert.equal(result.frames, 60, JSON.stringify(result));
  assert.equal(result.fullDecode, true);
  const candidate = join(work, 'movie.mp4');
  assert.equal(result.digest, createHash('sha256').update(readFileSync(candidate)).digest('hex'));
  verifyScenes(result.visual, 60);
  assert.deepEqual(result.visual, await sceneCuts(candidate, input.timeline, 60, t.signal, input.editing));
  assert.deepEqual(
    result.visual.items.filter((row) => row.kind === 'cut_jump'),
    [{ kind: 'cut_jump', startFrame: 29, endFrame: 31 }]
  );
});

test('合并后最多 200 项，恰好达到上限与发生截断必须区分', async (t) => {
  for (const [frames, edge, limited] of [
    [201, false, false],
    [202, false, true],
    [200, true, true],
  ]) {
    const { timeline } = source();
    timeline.clips = edge ? [clip('one', 0, 20), clip('two', 20, frames - 20)] : [clip('one', 0, frames)];
    const file = movie(
      t,
      Array.from({ length: frames }, (_, i) => (i % 2 ? 245 : 5))
    );
    const report = await sceneCuts(file, timeline, frames, new AbortController().signal);
    verifyScenes(report, frames);
    assert.equal(report.items.length, 200);
    assert.equal(report.limitReached, limited);
    if (edge) assert.ok(report.items.some((row) => row.kind === 'short_frame' && row.startFrame === 20));
  }
});

test('预览缺失、帧数不符和取消均不能返回空成功，失败不暴露真实路径', async (t) => {
  const { timeline } = source();
  const file = movie(t, Array(12).fill(128));
  for (const input of [file, file + '.missing']) {
    await assert.rejects(sceneCuts(input, timeline, 150, new AbortController().signal), (error) =>
      ['verification_failed', 'media_failed'].includes(error.message)
    );
  }
  timeline.clips = [clip('only', 0, 12)];
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(sceneCuts(file, timeline, 12, controller.signal), { name: 'AbortError' });
  const inProgress = new AbortController();
  const pending = sceneCuts(file, timeline, 12, inProgress.signal);
  inProgress.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  const result = await sceneCuts(file, timeline, 12, new AbortController().signal);
  assert.deepEqual(result, { items: [], limitReached: false });
});

test('口播画面整体稳定但局部在动时不报定格，紧接的静态画面仍可检测', async (t) => {
  const values = Array.from({ length: 90 }, (_, i) => {
    const pixels = Buffer.alloc(96 * 64, 110);
    if (i % 2 === 0) for (let y = 28; y < 32; y++) pixels.fill(122, 96 * y + 42, 96 * y + 54);
    return pixels;
  });
  const file = movie(t, [...values, ...Array(65).fill(220)], { audio: true });
  const { timeline } = source();
  timeline.clips = [clip('main', 0, 155)];
  const report = await sceneCuts(file, timeline, 155, new AbortController().signal);
  assert.deepEqual(
    report.items
      .filter((item) => item.kind === 'static_picture')
      .map((row) => [row.startFrame, row.endFrame]),
    [[90, 155]]
  );
});

test('整句时码也提示重复口播、口癖和题外话，桌面与无界面不泄露原句', () => {
  const input = source();
  input.editing.captions = [
    '吃饭没有，吃饭没有。',
    '那，嗯，接下来。',
    '说句题外话今天好冷',
    '今天我们介绍一下',
    '今天我们介绍一下摄影',
  ].map((text, index) => ({ id: 'clip' + index, text, start: index, end: index + 1 }));
  const report = reviewVideo(input);
  verifyReport(report);
  assert.deepEqual(report, desktop(input));
  assert.deepEqual(
    report.items.map((row) => row.kind),
    ['possible_repeat', 'possible_filler', 'possible_tangent', 'possible_retake']
  );
  assert.doesNotMatch(JSON.stringify(report), /吃饭|题外话|摄影/);
});
