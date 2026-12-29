// 消费 Rust 已解析的内部片段 ID 和合成字幕，验证无界面预演不会修改原稿。
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { emptyTimeline } from '../../packages/editor-core/src/timeline.ts';
import { transcriptSource } from '../../packages/editor-core/src/multitrack.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { execute, makeCandidate, selectGaps } from '../../packages/renderer/headlessEdit.cjs';

function project() {
  const timeline = emptyTimeline();
  const assets = {
    main: { kind: 'video', asset_id: 'local-main', has_audio: true, duration: 20, path: '/synthetic' },
    score: { kind: 'audio', asset_id: 'local-audio', duration: 20, path: '/synthetic-audio' },
  };
  timeline.tracks[1].name = '自定义轨道名';
  timeline.clips = [
    {
      id: 'actual-ID',
      asset: 'main',
      track: 'v1',
      start: 0,
      in: 60,
      duration: 240,
      volume_db: 0,
      fade_in: 0,
      fade_out: 0,
    },
  ];
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const editing = normalizeEditing({
    captions: [
      { id: 'manual-a', start: 0, end: 1, text: '嗯今天' },
      { id: 'manual-b', start: 2, end: 3, text: '删句' },
      { id: 'manual-c', start: 4, end: 5, text: '保留的手校字幕' },
    ],
  });
  const speech = {
    words: [
      { start: 0.1, end: 0.4, text: '嗯', level: 'token' },
      { start: 0.5, end: 1, text: '今天', level: 'token' },
      { start: 2, end: 3, text: '删句', level: 'token' },
      { start: 4, end: 5, text: '原转写', level: 'token' },
    ],
    captions: editing.captions.map((row, i) => (i === 2 ? { ...row, text: '原转写' } : row)),
    silence: [],
    unverified: [],
    skipped: 0,
  };
  return { timeline, assets, editing, speech, subtitles: true };
}

const volume = { type: 'volume', clipId: 'actual-ID', volumeDb: -8 };
const overlay = { type: 'overlay', captionId: 's3', clipId: 'actual-ID' };
const caption = { type: 'caption', captionId: 's1', text: '今天' };
const cut = { type: 'cut', captionId: 's2' };
const words = { type: 'cut_words', transcriptId: randomUUID(), reason: 'filler', wordIds: ['w1'] };
const plan = (source, ...changes) => makeCandidate(source, 'preview_timeline', { changes });
const split = (source, frames, clipId = 'actual-ID') =>
  makeCandidate(source, 'preview_splits', { clipId, frames });
const reject = (code, action) => assert.throws(action, { message: code });

test('无存档字幕时复用本轮实录的首句和跨页编号，校字、删句和空镜只影响候选', async (context) => {
  const source = project();
  source.editing = null;
  source.subtitles = false;
  delete source.timeline.transcriptSource;
  source.speech.captions = Array.from({ length: 6 }, (_, index) => ({
    id: 'speech_' + index,
    start: index,
    end: index + 0.4,
    text: '第' + (index + 1) + '句',
  }));
  const before = structuredClone(source);
  const corrected = plan(source, { ...caption, captionId: 's6', text: '校对后' });
  assert.equal(corrected.subtitles, false);
  assert.equal(corrected.timeline.transcriptSource, transcriptSource(source.timeline, source.assets));
  assert.deepEqual(corrected.editing.captions.slice(0, 5), source.speech.captions.slice(0, 5));
  assert.deepEqual(corrected.editing.captions[5], { ...source.speech.captions[5], text: '校对后' });
  const insert = plan(source, { ...overlay, captionId: 's6' });
  assert.deepEqual([insert.timeline.clips.at(-1).start, insert.timeline.clips.at(-1).duration], [150, 12]);
  assert.equal(insert.subtitles, false);
  assert.deepEqual(insert.editing.captions, source.speech.captions);
  const result = await execute(
    {
      action: 'preview_timeline',
      source,
      args: { changes: [volume, { ...cut, captionId: 's1' }, { ...overlay, captionId: 's6' }] },
    },
    context.signal
  );
  assert.deepEqual(result.cuts, [{ startFrame: 0, endFrame: 12 }]);
  assert.deepEqual([result.frames, result.sourceFrames, result.changes], [228, 240, 3]);
  assert.equal(result.editing.captions[0].text, '第2句');
  assert.equal(result.timeline.clips.at(-1).start, 138);
  assert.equal(result.subtitles, false);
  assert.equal(result.timeline.transcriptSource, transcriptSource(result.timeline, source.assets));
  reject('snapshot_stale', () => plan(source, { ...caption, captionId: 's7' }));
  assert.deepEqual(source, before);
});

test('实录无内部 ID 或内部 ID 重复时仍按读取顺序定位，不能因时码排序而改错句', () => {
  for (const id of [undefined, 'internal']) {
    const source = project();
    source.editing.captions = [];
    delete source.timeline.transcriptSource;
    source.speech = {
      captions: [
        { id, start: 3, end: 4, text: '先读到' },
        { id, start: 1, end: 2, text: '后读到' },
      ],
    };
    const result = plan(source, caption);
    assert.deepEqual(
      result.editing.captions.map((row) => [row.start, row.text]),
      [
        [1, '后读到'],
        [3, '今天'],
      ]
    );
    assert.equal(new Set(result.editing.captions.map((row) => row.id)).size, 2);
    assert.equal(result.subtitles, true);
    assert.equal(source.speech.captions[0].text, '先读到');
  }
});

test('音量和分割不引入实录或改动字幕可见性，手校后禁止按实录扩展编号', () => {
  for (const speech of [undefined, project().speech]) {
    const source = project();
    source.editing.captions = [];
    source.speech = speech;
    source.subtitles = false;
    delete source.timeline.transcriptSource;
    for (const result of [plan(source, volume), split(source, [60])]) {
      assert.deepEqual(result.editing.captions, []);
      assert.equal(result.subtitles, false);
      assert.equal(result.timeline.transcriptSource, undefined);
    }
    if (!speech) reject('snapshot_stale', () => plan(source, caption));
  }
  const source = project();
  source.subtitles = false;
  source.editing.captions = [source.editing.captions[2]];
  reject('snapshot_stale', () => plan(source, cut));
  const corrected = plan(source, caption);
  assert.equal(corrected.subtitles, false);
  assert.deepEqual(corrected.editing.captions, [{ id: 'manual-c', start: 4, end: 5, text: '今天' }]);
});

test('逐段对应的粗字幕只收紧匹配的时码，保留手校句，纯调音不改原时码', () => {
  const source = project();
  const { timeline, assets } = source;
  assets.asset_1 = assets.main;
  assets.asset_2 = { ...assets.main, asset_id: 'second' };
  timeline.clips = [
    { ...timeline.clips[0], asset: 'asset_1', duration: 120 },
    { ...timeline.clips[0], asset: 'asset_2', start: 120, duration: 120, id: 'second' },
  ];
  timeline.transcriptSource = transcriptSource(timeline, assets);
  source.editing.captions = [
    { id: 'segment_1', start: 0, end: 4, text: '校对ＡＢＣ。' },
    { id: 'segment_2', start: 4, end: 8, text: '手校第二句' },
  ];
  source.speech.captions = [
    { start: 0.5, end: 1.2, text: '校对 ABC' },
    { start: 4.5, end: 5, text: '原转写' },
  ];
  const before = structuredClone(source);
  const first = plan(source, { ...overlay, captionId: 's1' });
  assert.deepEqual([first.timeline.clips.at(-1).start, first.timeline.clips.at(-1).duration], [15, 21]);
  assert.deepEqual(first.editing.captions, [
    { id: 'segment_1', start: 0.5, end: 1.2, text: '校对ＡＢＣ。' },
    before.editing.captions[1],
  ]);
  assert.deepEqual(plan(source, { ...cut, captionId: 's1' }).cuts, [{ startFrame: 15, endFrame: 36 }]);
  assert.deepEqual(plan(source, volume).editing.captions, before.editing.captions);
  assert.deepEqual(source, before);
});

test('实录时码超界不能成为候选，实录词和未核对区间仍保护停顿', () => {
  const source = project();
  source.editing.captions = [];
  delete source.timeline.transcriptSource;
  source.speech.words.splice(2, 0, { start: 1.3, end: 1.6, text: '间隙里有话', level: 'token' });
  source.speech.unverified = [{ start: 100, end: 110, reason: 'alignment_unchecked' }];
  assert.deepEqual(selectGaps(source).chosen, []);
  source.speech.captions[2].end = 9;
  for (const action of [caption, cut, overlay]) reject('not_ready', () => plan(source, action));
});

test('语义删词返回按源时码排序的整帧正长度 cuts，允许第零帧起剪', async (context) => {
  const source = project();
  source.speech.words[0].start = 0;
  source.speech.words[0].end = 0.37;
  const changes = [{ ...words, wordIds: ['w3'] }, words];
  const result = await execute({ action: 'preview_timeline', source, args: { changes } }, context.signal);
  assert.deepEqual(result.cuts, [
    { startFrame: 0, endFrame: 12 },
    { startFrame: 60, endFrame: 90 },
  ]);
  assert.equal(result.changes, result.cuts.length);
  assert.ok(
    result.cuts.every(
      ({ startFrame, endFrame }) =>
        Number.isSafeInteger(startFrame) &&
        Number.isSafeInteger(endFrame) &&
        startFrame >= 0 &&
        endFrame > startFrame &&
        endFrame <= result.sourceFrames
    )
  );
  assert.equal(result.sourceFrames - result.frames, 42);
});

test('字幕、删句、调音和空镜同批时先剪原时码，再按保留句的新时码添加静音画面', async (context) => {
  const source = project();
  const original = structuredClone(source);
  const result = await execute(
    { action: 'preview_timeline', source, args: { changes: [overlay, cut, volume, caption] } },
    context.signal
  );
  assert.deepEqual([result.sourceFrames, result.frames, result.changes], [240, 210, 4]);
  assert.deepEqual(result.cuts, [{ startFrame: 60, endFrame: 90 }]);
  assert.deepEqual(
    result.timeline.clips.map((item) => [item.track, item.start, item.in, item.duration, item.volume_db]),
    [
      ['v1', 0, 60, 60, -8],
      ['v1', 60, 150, 150, -8],
      [result.timeline.tracks.at(-1).id, 90, 60, 30, 0],
    ]
  );
  assert.equal(result.timeline.tracks.at(-1).muted, true);
  assert.equal(result.timeline.transcriptSource, transcriptSource(result.timeline, source.assets));
  assert.deepEqual(result.editing.captions, [
    { id: 'manual-a', text: '今天', start: 0, end: 1 },
    { id: 'manual-c', text: '保留的手校字幕', start: 3, end: 4 },
  ]);
  assert.deepEqual(source, original);
  assert.doesNotMatch(
    JSON.stringify([result.affectedTracks, result.cuts]),
    /自定义轨道名|actual-ID|synthetic|手校/
  );
});

test('同源多片段的空镜只使用指定实例的真实入点和素材帧，不覆盖已有片段或锁轨', () => {
  const source = project();
  source.timeline.tracks.push({
    id: 'overlay_1',
    name: '空镜',
    kind: 'video',
    hidden: false,
    muted: true,
    locked: true,
  });
  source.timeline.clips.unshift({
    ...source.timeline.clips[0],
    id: 'other',
    start: 240,
    in: 12,
    duration: 40,
    sourceDuration: 15,
  });
  source.timeline.transcriptSource = transcriptSource(source.timeline, source.assets);
  const result = plan(source, { ...overlay, clipId: 'other' });
  const last = result.timeline.clips.at(-1);
  assert.deepEqual([last.asset, last.start, last.in, last.duration], ['main', 120, 12, 15]);
  assert.notEqual(last.track, 'overlay_1');
  assert.equal(result.timeline.tracks.at(-1).muted, true);
  assert.equal(result.timeline.clips.length, 3);
  source.timeline.clips[0].disabled = true;
  reject('not_ready', () => plan(source, { ...overlay, clipId: 'other' }));
});

test('高级画面可以校字、调音和加空镜，禁止整片重排及覆盖音量关键帧', () => {
  for (const patch of [
    { sourceDuration: 120 },
    { groupId: 'group' },
    { compoundId: 'compound' },
    { effects: { keyframes: { x: [{ frame: 0, value: 3 }] } } },
    { effects: { reverse: true } },
    { effects: { freeze: 2 } },
    { effects: { ramp: 'slowMiddle' } },
  ]) {
    const source = project();
    Object.assign(source.timeline.clips[0], patch);
    source.timeline.transcriptSource = transcriptSource(source.timeline, source.assets);
    const result = plan(source, caption, volume, overlay);
    assert.deepEqual(result.timeline.clips[0], { ...source.timeline.clips[0], volume_db: -8 });
    reject('not_ready', () => plan(source, cut));
    reject('not_ready', () => plan(source, words));
    reject('not_ready', () => selectGaps(source));
  }
  const source = project();
  source.timeline.clips[0].effects = { keyframes: { volume: [{ frame: 0, value: 3 }] } };
  reject('not_ready', () => plan(source, volume));
  source.timeline.clips[0].effects.disabled = true;
  assert.equal(plan(source, volume).timeline.clips[0].volume_db, -8);
});

test('工程字幕按 read_script 的原始序号定位，改字只清除本句已失效的逐词时间', () => {
  const source = project();
  for (const item of source.editing.captions) {
    const { start, end, text } = item;
    item.word_timing = { start, end, words: [{ start, end, text, level: 'token' }] };
  }
  source.editing.captions.reverse();
  const before = structuredClone(source);
  const result = plan(source, caption);
  const corrected = result.editing.captions.find((item) => item.id === 'manual-c');
  assert.equal(corrected.text, caption.text);
  assert.equal(corrected.word_timing, undefined);
  assert.deepEqual(
    result.editing.captions.find((item) => item.id === 'manual-a'),
    before.editing.captions[2]
  );
  assert.deepEqual(source, before);
});

test('分割前后检查高级参数边界、全局时钟、片段数量、轨道容量和隐藏素材', () => {
  const source = project();
  source.timeline.clips[0].effects = { keyframes: { x: [{ frame: 0, value: 2 }] }, keyframeOffset: 107999 };
  reject('not_ready', () => split(source, [12]));
  delete source.timeline.clips[0].effects;
  source.editing.automation.points[0].speed = 2;
  reject('not_ready', () => split(source, [12]));
  source.editing.automation.points[0].speed = 1;
  source.timeline.tracks[1].hidden = true;
  reject('not_ready', () => plan(source, overlay));
  source.timeline.tracks[1].hidden = false;
  for (let index = 0; index < 6; index++)
    source.timeline.tracks.push({ ...source.timeline.tracks[1], id: 'v' + (index + 2) });
  reject('not_ready', () => plan(source, overlay));
  source.timeline.clips.push(
    ...Array.from({ length: 99 }, (_, i) => ({
      ...source.timeline.clips[0],
      id: 'part' + i,
      track: 'v2',
      start: i,
      duration: 1,
    }))
  );
  reject('not_ready', () => split(source, [12]));
});

test('分割只在指定片段内部使用绝对帧，保留素材入点、关键帧偏移与手校字幕', async (context) => {
  const source = project();
  const clip = source.timeline.clips[0];
  clip.start = 30;
  clip.effects = { keyframes: { volume: [{ frame: 0, value: 2 }] }, keyframeOffset: 7 };
  source.timeline.transcriptSource = transcriptSource(source.timeline, source.assets);
  const before = structuredClone(source);
  const result = await execute(
    { action: 'preview_splits', source, args: { clipId: clip.id, frames: [180, 60] } },
    context.signal
  );
  assert.deepEqual(
    result.timeline.clips.map((c) => [c.start, c.in, c.duration, c.effects.keyframeOffset]),
    [
      [30, 60, 30, 7],
      [60, 90, 120, 37],
      [180, 210, 90, 157],
    ]
  );
  assert.deepEqual([result.changes, result.frames, result.sourceFrames], [2, 270, 270]);
  assert.equal(new Set(result.timeline.clips.map((c) => c.id)).size, 3);
  assert.deepEqual(result.editing, source.editing);
  assert.deepEqual(source, before);
  for (const frames of [[30], [270], [31, 31], [], [31.5], Array.from({ length: 21 }, (_, i) => i + 31)])
    reject('invalid_input', () => split(source, frames));
  reject('snapshot_stale', () => split(source, [31], 'unknown'));
  clip.fade_in = 3;
  reject('not_ready', () => split(source, [61]));
});

test('真实片段 ID、空镜范围、锁轨、重复动作和同一句冲突都在候选前复核', () => {
  const source = project();
  for (const changes of [
    [caption, caption],
    [cut, { ...overlay, captionId: 's2' }],
    [volume, volume],
    [{ ...volume, volumeDb: 13 }],
    [{ ...volume, volumeDb: -60.1 }],
    [{ ...caption, text: '字'.repeat(501) }],
    [{ ...overlay, assetId: 'a1' }],
    [{ ...caption, text: 'a\0b' }],
  ])
    reject('invalid_input', () => plan(source, ...changes));
  reject('snapshot_stale', () => plan(source, { ...caption, captionId: 's9' }));
  reject('snapshot_stale', () => plan(source, { ...volume, clipId: 'unknown' }));
  source.timeline.tracks[1].locked = true;
  for (const change of [volume, cut, words]) reject('not_ready', () => plan(source, change));
  reject('not_ready', () => split(source, [25]));
  reject('not_ready', () => selectGaps(source));
  assert.equal(plan(source, caption).editing.captions[2].text, '保留的手校字幕');
  source.timeline.tracks[1].locked = false;
  source.timeline.clips.push({ ...source.timeline.clips[0], id: 'song', track: 'a1', asset: 'score' });
  reject('invalid_input', () => plan(source, { ...overlay, clipId: 'song' }));
  reject('not_ready', () => plan(source, cut));
  reject('not_ready', () => plan(source, words));
  assert.equal(plan(source, { ...volume, clipId: 'song' }).timeline.clips[1].volume_db, -8);
});

test('按词预演只依据本轮 token 和工程字幕，返回原时间线删减范围，不泄露词正文', async (context) => {
  const source = project();
  const original = structuredClone(source);
  const result = await execute(
    { action: 'preview_timeline', source, args: { changes: [words] } },
    context.signal
  );
  assert.deepEqual(result.cuts, [{ startFrame: 3, endFrame: 12 }]);
  assert.deepEqual([result.sourceFrames, result.frames, result.changes], [240, 231, 1]);
  assert.deepEqual(
    result.editing.captions.map((row) => row.text),
    ['今天', '删句', '保留的手校字幕']
  );
  assert.equal(result.editing.captions[0].start, 0.2);
  assert.equal(result.timeline.transcriptSource, transcriptSource(result.timeline, source.assets));
  assert.deepEqual(source, original);
  source.editing.captions = [];
  assert.equal(plan(source, words).editing.captions[0].text, '今天');
});

test('拒绝受保护金额、数字、否定词、非连续编号、混批、无实录和不可信时码', () => {
  for (const value of ['８７', '三', '三万元', '-12.5%', '￥', '不要', '不是', 'never']) {
    const source = project();
    source.speech.words[0].text = value;
    source.editing.captions[0].text = value + '今天';
    reject('invalid_input', () => plan(source, words));
  }
  for (const change of [
    (s) => {
      delete s.speech;
    },
    (s) => {
      s.speech.words[0].level = 'segment';
    },
    (s) => {
      s.speech.words[0].end = 0.1;
    },
    (s) => {
      s.speech.unverified = [{ start: 5, end: 7, reason: 'alignment_unchecked' }];
    },
    (s) => {
      s.editing.captions[0].text = '改过的句子';
    },
    (s) => {
      s.speech.words[0].start = -1;
    },
  ]) {
    const source = project();
    change(source);
    reject('not_ready', () => plan(source, words));
  }
  const source = project();
  for (const changes of [
    [caption, words],
    [words, words],
    [{ ...words, transcriptId: 'not-an-id' }],
    [{ ...words, wordIds: ['w1', 'w3'] }],
    [{ ...words, wordIds: ['w0'] }],
    [{ ...words, reason: 'other' }],
  ])
    reject('invalid_input', () => plan(source, ...changes));
});

test('金额正负号或币种与实录不一致时拒绝重建字幕，不把未核对的相邻句误当可靠时码', () => {
  const source = project();
  source.editing.captions[0].text = '嗯-12元';
  source.speech.words[1].text = '12元';
  reject('not_ready', () => plan(source, words));
  source.speech.words[1].text = '-12元';
  assert.equal(plan(source, words).editing.captions[0].text, '-12元');
  source.speech.words.splice(
    1,
    1,
    { start: 0.5, end: 0.6, text: '-', level: 'token' },
    { start: 0.6, end: 1, text: '12元', level: 'token' }
  );
  reject('invalid_input', () => plan(source, { ...words, wordIds: ['w2'] }));
  const blocked = project();
  blocked.speech.unverified = [{ start: 61, end: 70, reason: 'alignment_unchecked' }];
  assert.equal(plan(blocked, words).changes, 1);
});

function worker(context) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'cc-headlessedit-worker-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const executable = fileURLToPath(new URL('../../packages/renderer/headlessEdit.cjs', import.meta.url));
  const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const env = {
    PATH: process.env.PATH,
    TMPDIR: directory,
    HOME: directory,
    LIKEAI_WORK_DIR: directory,
    LIKEAI_MEDIA_CACHE_DIR: join(directory, 'cache'),
    LIKEAI_FFMPEG: ffmpeg,
    LIKEAI_FFPROBE: process.env.LIKEAI_FFPROBE || 'ffprobe',
    LIKEAI_WHISPER_MODEL: join(directory, 'absent-model'),
    LIKEAI_WHISPER_BIN: join(directory, 'absent-binary'),
  };
  function call(action, source, args = {}) {
    return JSON.parse(
      execFileSync(process.execPath, [executable], {
        env,
        cwd: directory,
        input: JSON.stringify({ action, source, args }),
        encoding: 'utf8',
        timeout: 30000,
      })
    );
  }
  return { call, directory, ffmpeg, env };
}

test('自动精剪只在缺字幕和实录时尝试本地转写，缺资源返回未就绪', (context) => {
  const { call } = worker(context);
  const source = project();
  source.editing.captions = [];
  source.speech.captions = source.speech.captions.slice(0, 1);
  assert.deepEqual(call('auto_edit', source), { error: 'no_changes' });
  delete source.speech;
  assert.deepEqual(call('auto_edit', source), { error: 'not_ready' });
  assert.deepEqual(call('auto_edit', source, { keepMs: 1 }), { error: 'invalid_input' });
  source.editing.captions = [{ id: 'manual', start: 1, end: 2, text: '手工字幕' }];
  assert.deepEqual(call('auto_edit', source), { error: 'no_changes' });
});

test('自动精剪可选同时生成口癖、重复和重录的语义候选，不直接改动原稿', async (context) => {
  const source = project();
  source.speech.quietEdges = [
    { start: 0, end: 0.15 },
    { start: 0.35, end: 0.5 },
  ];
  const before = structuredClone(source);
  const result = await execute(
    { action: 'auto_edit', source, args: { keepMs: 3000, semantic: true } },
    context.signal
  );
  assert.equal(result.changes, 1);
  assert.equal(result.sourceFrames, 240);
  assert.ok(result.frames < result.sourceFrames);
  assert.deepEqual(result.cuts, [{ startFrame: 3, endFrame: 12 }]);
  assert.equal(result.editing.captions[0].text, '今天');
  assert.deepEqual(source, before);
});

test('自动精剪使用现有实录和真实静音证据，等速素材分段后不得继承整段用量', (context) => {
  const { call, directory, ffmpeg, env } = worker(context);
  const path = join(directory, 'pause.mp4');
  execFileSync(
    ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=96x64:r=30:d=4',
      '-f',
      'lavfi',
      '-i',
      'sine=f=440:r=48000:d=4',
      '-af',
      "volume=0:enable='between(t,0.92,3.08)'",
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      path,
    ],
    { env, timeout: 15000 }
  );
  const source = project();
  source.assets = {
    main: {
      ...source.assets.main,
      path,
      duration: 4,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    },
  };
  Object.assign(source.timeline, { width: 96, height: 64 });
  Object.assign(source.timeline.clips[0], {
    in: 0,
    duration: 120,
    sourceDuration: 120,
    effects: { opacity: 95 },
  });
  delete source.timeline.transcriptSource;
  source.editing = normalizeEditing();
  source.subtitles = false;
  source.speech = {
    captions: [
      { id: 'a', start: 0, end: 1, text: '前段' },
      { id: 'b', start: 3, end: 4, text: '后段' },
    ],
    words: [
      { start: 0.1, end: 0.9, level: 'token', text: '前段' },
      { start: 3.1, end: 3.9, level: 'token', text: '后段' },
    ],
    silence: [{ start: 1, end: 3 }],
    unverified: [],
  };
  const result = call('auto_edit', source, { keepMs: 400 });
  assert.equal(result.error, undefined);
  assert.deepEqual(result.cuts, [{ startFrame: 36, endFrame: 84 }]);
  assert.deepEqual([result.sourceFrames, result.frames, result.changes], [120, 72, 1]);
  assert.deepEqual(
    result.timeline.clips.map((item) => [item.in, item.duration, item.sourceDuration ?? item.duration]),
    [
      [0, 36, 36],
      [84, 36, 36],
    ]
  );
  assert.equal(result.editing.captions[1].start, 1.4);
  assert.equal(result.subtitles, false);
  const interrupted = join(directory, 'interrupted.mp4');
  execFileSync(
    ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=96x64:r=30:d=4',
      '-f',
      'lavfi',
      '-i',
      'sine=f=440:r=48000:d=4',
      '-af',
      "volume=0:enable='between(t,0.92,1.5)+between(t,1.9,3.08)'",
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      interrupted,
    ],
    { env, timeout: 15000 }
  );
  source.assets.main.path = interrupted;
  source.assets.main.sha256 = createHash('sha256').update(readFileSync(interrupted)).digest('hex');
  assert.deepEqual(call('auto_edit', source, { keepMs: 100 }), { error: 'no_changes' });
  const short = call('auto_edit', source, { keepMs: 100, preset: 'aggressive', subtitles: true });
  assert.equal(short.subtitles, true);
  assert.equal(short.cuts.length, 1);
  assert.ok(short.cuts[0].startFrame >= 58 && short.cuts[0].endFrame <= 89);
  assert.ok(short.frames < 100);
});

test('文字审片允许无路径和无时长的离线素材，不走媒体校验或输出私有正文', async (context) => {
  const source = project();
  source.assets.main = {
    kind: 'video',
    asset_id: 'private-id',
    path: '',
    missing: true,
    sha256: '0'.repeat(64),
  };
  const result = await execute(
    { action: 'review_video', source, args: { offset: 0, limit: 50 } },
    context.signal
  );
  assert.equal(result.status, 'succeeded');
  assert.ok(result.items.some((row) => row.kind === 'missing_asset'));
  assert.doesNotMatch(JSON.stringify(result), /private-id|actual-ID|手校|原转写/);
});

test('核验合成变速短片后返回内部画面检查，审查时钟使用实际输出帧', (context) => {
  const { call, directory, ffmpeg, env } = worker(context);
  const path = join(directory, 'synthetic.mp4');
  execFileSync(
    ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=96x64:r=30:d=2',
      '-f',
      'lavfi',
      '-i',
      'sine=f=380:r=48000:d=2',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      path,
    ],
    { env, timeout: 15000 }
  );
  const source = project();
  source.assets = {
    main: {
      ...source.assets.main,
      path,
      duration: 2,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    },
  };
  const clip = { ...source.timeline.clips[0], in: 0, duration: 30, effects: { opacity: 97 } };
  Object.assign(source.timeline, {
    width: 96,
    height: 64,
    clips: [clip, { ...clip, id: 'tail', start: 30, in: 30 }],
  });
  source.editing = normalizeEditing({ automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } });
  source.subtitles = false;
  delete source.speech;
  const result = call('render_preview', source);
  assert.equal(result.error, undefined);
  assert.equal(result.frames, 30);
  assert.equal(result.fullDecode, true);
  assert.equal(
    result.digest,
    createHash('sha256')
      .update(readFileSync(join(directory, 'movie.mp4')))
      .digest('hex')
  );
  assert.ok(Array.isArray(result.visual.items));
  assert.equal(typeof result.visual.limitReached, 'boolean');
  assert.ok(result.visual.items.every((item) => item.startFrame >= 0 && item.endFrame <= 30));
  assert.doesNotMatch(JSON.stringify(result), /synthetic|actual-ID|手校/);
});

test('本轮校对锁定字幕编号和唯一原词，拒绝跨句、过期和受保护内容', () => {
  const original = project();
  const old = structuredClone(original);
  const change = (rules) => makeCandidate(original, 'preview_transcript_edits', { corrections: rules });
  const rule = { captionId: 's3', from: '原转写', to: '校对稿' };
  const result = change([rule]);
  assert.equal(result.editing.captions[2].text, '校对稿');
  assert.equal(result.editing.captions[2].start, 4);
  assert.deepEqual(original, old);
  reject('snapshot_stale', () => change([{ ...rule, captionId: 's2' }]));
  reject('invalid_input', () => change([rule, rule]));
  reject('not_ready', () => change([{ ...rule, to: '不要更改' }]));
  reject('not_ready', () => change([{ ...rule, to: '报价20元' }]));
  original.speech.captions[2].text = '原转写原转写';
  reject('invalid_input', () => change([rule]));
});

test('无界面视觉动作在无字幕时间线上预演，保护锁轨与非法帧', () => {
  const src = project();
  src.editing.captions = [];
  delete src.speech;
  const clipId = 'actual-ID',
    original = structuredClone(src);
  const grade = { type: 'grade', clipId, look: 'cinema', intensity: 64 };
  const keyframe = { type: 'keyframe', clipId, channel: 'scale', frame: 10, value: 105 };
  const title = { type: 'title', clipId, preset: 'price', text: '新品' };
  const candidate = plan(src, grade, keyframe, title);
  assert.equal(candidate.timeline.graphics[0].text, '新品');
  assert.equal(candidate.timeline.clips[0].effects.look, 'cinema');
  assert.equal(candidate.timeline.clips[0].effects.keyframes.scale[0].value, 105);
  assert.deepEqual(src, original);
  assert.throws(() => plan(src, { ...keyframe, frame: 240 }));
  assert.throws(() => plan(src, { ...grade, path: 'foo' }));
  assert.throws(() => plan(src, { ...title, text: 'x'.repeat(61) }));
  src.timeline.tracks[1].locked = true;
  assert.throws(() => plan(src, grade));
});
