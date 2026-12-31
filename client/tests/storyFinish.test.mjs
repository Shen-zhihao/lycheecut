// 验证自动包装和调音不改变素材区间，并在真实合成中核对画面、原声和配乐闪避。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readTimeline } from '../src/domain/timelineBook/index.ts';
import { finishStory, storyAudioClips } from '../../packages/editor-core/src/storyFinish.ts';
import { planStory } from '../../packages/editor-core/src/storyEdit.ts';
import {
  emptyTimeline,
  encodeSubjectFrame,
  timelineFrames,
} from '../../packages/editor-core/src/timeline.ts';
import { subtitleReview, transcriptSource } from '../../packages/editor-core/src/multitrack.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { buildAudioGraph } from '../../packages/renderer/clipRender.cjs';
import { measureClip } from '../../packages/renderer/loudnessMatch.cjs';
import { validMixChannel, validRouting } from '../../packages/renderer/runtime/mixerBounds.js';
import { validateTimeline } from '../../packages/renderer/timeline.cjs';
import { runTimeline } from '../../packages/renderer/timeline-run.cjs';

function fixture(fps = 30) {
  const assets = {
    main: { path: 'main.mkv', name: '采访.mkv', kind: 'video', duration: 6, has_audio: true },
    bed: { path: 'bed.wav', name: '配乐.wav', kind: 'audio', duration: 4 },
  };
  const first = {
    id: 'first',
    track: 'v1',
    asset: 'main',
    start: 0,
    in: fps,
    duration: 2 * fps,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  };
  const second = { ...first, id: 'second', start: 2 * fps, in: 4 * fps };
  const bed = { ...first, id: 'bed', track: 'a1', asset: 'bed', in: 0, duration: 4 * fps };
  const timeline = { ...emptyTimeline(fps), clips: [second, bed, first] };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const words = [
    { start: 0.5, end: 1, text: '海边', level: 'token' },
    { start: 1, end: 1.5, text: '日出', level: 'token' },
  ];
  const captions = [
    { id: 'line', start: 0.5, end: 1.5, text: '海边日出', word_timing: { start: 0.5, end: 1.5, words } },
  ];
  return { timeline, assets, editing: normalizeEditing({ captions }), subtitles: false };
}

function finish({ timeline, editing, subtitles, assets }, options, levels) {
  return finishStory(timeline, editing, subtitles, assets, options, levels);
}

const all = { style: 'lively', look: 'mono', audio: 'speech' };

test('空设置原样返回，标题、调色和混音可单独执行', () => {
  const input = fixture();
  const original = structuredClone(input);
  const { timeline, editing, subtitles } = input;
  assert.deepEqual(finish(input, {}), { timeline, editing, subtitles, changes: [] });
  const title = finish(input, { title: '山谷回声' });
  assert.equal(title.timeline.graphics[0].text, '山谷回声');
  assert.deepEqual({ ...title.timeline, graphics: undefined }, { ...timeline, graphics: undefined });
  assert.equal(title.subtitles, false);
  assert.deepEqual(title.editing, editing);
  const graded = finish(input, { look: 'cool' });
  assert.equal(graded.timeline.clips[0].effects.look, 'cool');
  assert.deepEqual(graded.timeline.clips[1], timeline.clips[1]);
  assert.equal(graded.timeline.graphics, undefined);
  assert.equal(graded.timeline.master, undefined);
  assert.deepEqual(graded.editing, editing);
  assert.equal(graded.subtitles, false);
  const audio = finish(input, { audio: 'balanced' });
  assert.deepEqual(audio.timeline.clips, timeline.clips);
  assert.deepEqual(audio.editing, editing);
  assert.equal(audio.subtitles, false);
  assert.deepEqual(input, original);
});

test('跨帧率、横竖屏和乱序片段保持原剪点、原声边界、已核对字幕与工程总长', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const input = fixture(fps);
    input.subtitles = true;
    if (fps === 25) Object.assign(input.timeline, { width: 1920, height: 1080 });
    const original = structuredClone(input);
    const result = finish(input, all);
    assert.deepEqual(result, finish(input, all));
    assert.deepEqual(input, original);
    const { timeline, editing, changes } = result;
    assert.equal(validateTimeline(timeline, input.assets), 4 * fps);
    assert.deepEqual(readTimeline(JSON.parse(JSON.stringify(timeline))), timeline);
    assert.deepEqual(normalizeEditing(editing), editing);
    assert.equal(subtitleReview(timeline, input.assets, editing.captions), '');
    assert.equal(result.subtitles, true);
    assert.deepEqual(editing.captions, input.editing.captions);
    assert.equal(editing.caption_style.word_mode, 'highlight');
    assert.ok(editing.caption_style.y <= (fps === 25 ? 90 : 82));
    assert.ok(
      changes.every(
        ({ frame, label }) =>
          Number.isInteger(frame) && frame >= 0 && frame < 4 * fps && /\p{Script=Han}/u.test(label)
      )
    );
    const [second, bed, first] = timeline.clips;
    for (const [index, clip] of timeline.clips.entries()) {
      const { effects, fade_in, fade_out, ...unchanged } = clip;
      assert.deepEqual({ ...unchanged, fade_in: 0, fade_out: 0 }, original.timeline.clips[index]);
    }
    assert.ok(first.fade_out > 0);
    assert.equal(first.fade_out, second.fade_in);
    assert.equal(first.effects.audioOut, 0);
    assert.equal(second.effects.audioIn, 0);
    assert.equal(first.effects.look, 'mono');
    assert.ok(first.effects.scale > 100 && first.effects.motion);
    assert.deepEqual(bed, input.timeline.clips[1]);
    const [title] = timeline.graphics;
    assert.equal(title.text, '海边日出');
    assert.ok(title.duration <= timelineFrames(timeline) && title.motionFrames * 2 <= title.duration);
    assert.ok(title.x - title.width / 2 >= 5 && title.x + title.width / 2 <= 95);
    assert.ok(title.y - title.height / 2 >= 5 && title.y + title.height / 2 < editing.caption_style.y);
  }
});

test('没有可用台词不编造标题，词表失配、整句词和关闭的主轨不产生逐词效果', () => {
  const input = fixture();
  const [caption] = input.editing.captions;
  for (const word_timing of [
    undefined,
    { ...caption.word_timing, start: 0 },
    { ...caption.word_timing, words: [{ start: 0.5, end: 1.5, text: caption.text, level: 'token' }] },
    { ...caption.word_timing, words: caption.word_timing.words.toReversed() },
  ]) {
    const editing = { ...input.editing, captions: [{ ...caption, word_timing }] };
    const result = finish({ ...input, editing }, { style: 'lively' });
    assert.equal(result.editing.caption_style.word_mode, 'sentence');
    assert.deepEqual(result.editing.captions, editing.captions);
  }
  for (const editing of [normalizeEditing(), { ...input.editing, caption_primary_enabled: false }]) {
    const result = finish({ ...input, editing }, { style: 'cinema' });
    assert.equal(result.timeline.graphics, undefined);
    assert.equal(result.subtitles, false);
  }
  input.timeline.transcriptSource = 'stale';
  const stale = finish(input, { style: 'lively' });
  assert.equal(stale.subtitles, false);
  assert.equal(stale.timeline.graphics, undefined);
  assert.equal(stale.timeline.transcriptSource, 'stale');
});

test('已有重叠、同源连续分割和跨切点台词不另做转场，超短画面不延长', () => {
  for (const mode of ['overlap', 'split', 'speech']) {
    const input = fixture();
    const [second] = input.timeline.clips;
    if (mode === 'overlap') Object.assign(second, { start: 52, fade_in: 8, effects: { transition: 'wipe' } });
    if (mode === 'split') second.in = 90;
    if (mode === 'speech') input.editing.captions[0].end = 2.5;
    input.timeline.transcriptSource = transcriptSource(input.timeline, input.assets);
    const result = finish(input, { style: 'cinema', title: '片头' });
    assert.equal(result.timeline.clips[0].fade_in, second.fade_in);
    assert.equal(result.timeline.clips[2].fade_out, 0);
    assert.equal(validateTimeline(result.timeline, input.assets), 120);
  }
  const input = fixture();
  input.timeline.clips = [{ ...input.timeline.clips[2], start: 3, duration: 1 }];
  const result = finish(input, { title: '起点' });
  assert.equal(validateTimeline(result.timeline, input.assets), 4);
  assert.equal(result.timeline.graphics[0].start, 3);
  assert.equal(result.timeline.graphics[0].duration, 1);
});

test('跳过锁轨、离线、遮罩、用户调色、既有运镜及关键帧，不改曲线和总线', () => {
  const input = fixture();
  const { timeline } = input;
  const original = timeline.clips[0];
  const points = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 50, y: 100 },
  ];
  const guarded = [
    { keyframes: { scale: [{ frame: 0, value: 120 }] } },
    { look: 'custom', lut: { name: '保留', size: 2, values: Array(24).fill(0.5) } },
    { colorGrade: { hsl: { red: { hue: 20 } } } },
    { mask: 'circle' },
    {
      regionMask: { mode: 'cutout', points, inverted: false, feather: 1, keyframes: [{ frame: 0, points }] },
    },
    {
      subjectMask: {
        version: 1,
        mode: 'blur',
        inverted: false,
        start: original.in,
        width: 16,
        height: 16,
        feather: 10,
        frames: Array(original.duration).fill(encodeSubjectFrame(new Uint8Array(256))),
      },
    },
    { disabled: true },
    { motion: 'pulse', scale: 115, motionLength: 120, motionOffset: 20 },
    { reverse: true },
    {
      speedRamp: [
        { at: 0, speed: 0.5 },
        { at: 1, speed: 1.5 },
      ],
    },
  ];
  for (const [index, effects] of guarded.entries()) {
    timeline.clips.push({ ...original, id: 'protected' + index, start: 120 + index * 60, effects });
  }
  timeline.tracks.push({ ...timeline.tracks[1], id: 'locked', locked: true });
  timeline.clips.push({ ...original, id: 'locked', track: 'locked' });
  input.assets.offline = { ...input.assets.main, missing: true };
  timeline.clips.push({ ...original, id: 'offline', asset: 'offline', start: 1200 });
  timeline.tracks[0].mixAutomation = [{ frame: 0, gainDb: -7, pan: 0 }];
  timeline.master = { limiterDb: -5, buses: [{ id: 'bus_v', name: '人声', gainDb: 3 }] };
  timeline.tracks[1].busId = 'bus_v';
  const before = structuredClone(input);
  const result = finish(input, all);
  assert.deepEqual(result.timeline.clips.slice(3), before.timeline.clips.slice(3));
  assert.equal(validateTimeline(result.timeline, input.assets), timelineFrames(timeline));
  assert.deepEqual(result.timeline.tracks, before.timeline.tracks);
  assert.deepEqual(result.timeline.master, before.timeline.master);
  assert.deepEqual(input, before);
});

test('先重构再调色保持焦点和取用区间，已有调整层不重复调色', () => {
  const input = fixture(60);
  const { timeline } = input;
  const reframe = {
    points: [
      { frame: 60, x: 0.3, y: 0.4 },
      { frame: 100, x: 0.6, y: 0.5 },
    ],
  };
  timeline.clips = [{ ...timeline.clips[2], effects: { reframe }, sourceDuration: 90, keepPitch: true }];
  const graded = finish(input, { look: 'warm' }).timeline;
  assert.deepEqual(graded.clips[0], {
    ...timeline.clips[0],
    effects: { reframe, look: 'warm', intensity: 55 },
  });
  assert.equal(validateTimeline(graded, input.assets), 120);
  timeline.adjustments = [
    { id: 'layer', name: '全片调色', start: 0, duration: 120, effects: { look: 'cinema' } },
  ];
  const protectedResult = finish(input, { style: 'lively', look: 'cool', title: '顺流而下' });
  assert.deepEqual(protectedResult.timeline.clips, timeline.clips);
  assert.deepEqual(protectedResult.timeline.adjustments, timeline.adjustments);
});

test('旧工程未核对文稿时不自动开启主字幕或写入核对标记，副轨单独启用时仍只显示整句', () => {
  const input = fixture();
  delete input.timeline.transcriptSource;
  const legacy = finish(input, { style: 'lively' });
  assert.equal(legacy.timeline.transcriptSource, undefined);
  assert.equal(legacy.timeline.graphics, undefined);
  assert.equal(legacy.subtitles, false);
  input.editing.caption_primary_enabled = false;
  input.editing.caption_tracks = [
    {
      id: 'en',
      label: '英语',
      language: 'en',
      enabled: true,
      captions: [{ id: 'sentence', text: 'Sunrise', start: 0, end: 1 }],
    },
  ];
  const translated = finish(input, { style: 'lively' });
  assert.equal(translated.subtitles, true);
  assert.equal(translated.editing.caption_primary_enabled, false);
  assert.equal(translated.editing.caption_style.word_mode, 'sentence');
  assert.deepEqual(translated.editing.caption_tracks, input.editing.caption_tracks);
  assert.equal(translated.timeline.graphics, undefined);
});

test('只有本次包装前已开启且已核对的主字幕能提取标题，显式标题独立生效', () => {
  for (const mode of ['off', 'missing', 'stale', 'disabled']) {
    const input = fixture();
    input.subtitles = mode !== 'off';
    if (mode === 'missing') delete input.timeline.transcriptSource;
    if (mode === 'stale') input.timeline.transcriptSource = 'old';
    if (mode === 'disabled') input.editing.caption_primary_enabled = false;
    const result = finish(input, { style: 'lively' });
    assert.equal(result.timeline.graphics, undefined, mode);
    assert.equal(result.timeline.transcriptSource, input.timeline.transcriptSource);
    assert.equal(finish(input, { title: '指定片头' }).timeline.graphics[0].text, '指定片头');
  }
});

test('所有启用语言轨均保护转场，停用轨和恰好错开淡变区间的字幕不占位', () => {
  const input = fixture(25);
  input.subtitles = true;
  const english = {
    id: 'en',
    label: '英语',
    language: 'en',
    enabled: true,
    captions: [{ id: 'en_line', start: 1.92, end: 2.08, text: 'Sunrise' }],
  };
  input.editing.caption_tracks = [english];
  const fade = () => finish(input, { style: 'clean', look: 'warm' }).timeline.clips[0].fade_in;
  assert.equal(fade(), 0);
  input.editing.caption_primary_enabled = false;
  assert.equal(fade(), 0);
  english.enabled = false;
  assert.equal(fade(), 2);
  english.enabled = true;
  english.captions[0].start = 2.08;
  english.captions[0].end = 2.4;
  assert.equal(fade(), 2);
});

test('短镜头与已重构镜头无可用包装时原样返回，不为制造修改覆盖已有构图', () => {
  for (const reframe of [undefined, { points: [{ frame: 30, x: 0.5, y: 0.3 }] }]) {
    const input = fixture();
    input.editing = normalizeEditing();
    const first = input.timeline.clips[2];
    input.timeline.clips = [first];
    if (reframe) first.effects = { reframe };
    const result = finish(input, { style: 'clean' });
    assert.equal(result.timeline, input.timeline);
    assert.equal(result.editing, input.editing);
    assert.deepEqual(result.changes, []);
    assert.equal(finish(input, { style: 'clean', look: 'warm' }).timeline.clips[0].effects.reframe, reframe);
  }
});

test('两秒高光加重构、简洁与原色的组合只保留实际改变，不阻塞选镜和画幅变更', async (context) => {
  const input = fixture(25);
  input.editing = normalizeEditing();
  input.timeline = emptyTimeline(25);
  const feature = Buffer.from(
    Float32Array.from({ length: 512 }, (_, index) => Number(index === 0)).buffer
  ).toString('base64');
  const scene = { assetId: 'main', startFrame: 25, endFrame: 75, posterFrame: 50, labels: [], feature };
  const plan = await planStory(
    input,
    { mode: 'highlights', style: 'clean', look: 'neutral', targetSeconds: 2, ratio: '9:16' },
    [scene],
    {
      embed: async () => assert.fail('按镜头差异选取，无须文本检索'),
      measure: async () => assert.fail('未选择音频优化时不测量'),
      reframe: async (clips) =>
        clips.map((clip) => ({
          clipId: clip.id,
          uncertain: 0,
          track: { points: [{ frame: clip.in, x: 0.4, y: 0.35 }] },
        })),
    },
    context.signal
  );
  assert.deepEqual(
    plan.changes.map(({ kind }) => kind),
    ['highlights', 'reframe']
  );
  assert.deepEqual(plan.timeline.clips[0].effects.reframe.points, [{ frame: 25, x: 0.4, y: 0.35 }]);
  assert.equal(validateTimeline(plan.timeline, input.assets), 50);
  assert.deepEqual(storyAudioClips(plan.timeline, input.assets), plan.timeline.clips);
  assert.equal(input.timeline.clips.length, 0);
  const measurements = [];
  const measured = await planStory(
    input,
    { mode: 'highlights', targetSeconds: 2, audio: 'speech' },
    [scene],
    {
      measure: async (candidate, clips, signal) => {
        assert.equal(signal, context.signal);
        assert.equal(candidate.fps, 25);
        assert.deepEqual(clips, candidate.clips);
        measurements.push(clips.map(({ id, asset, in: start, duration }) => [id, asset, start, duration]));
        return clips.map(({ id }) => ({ id, integrated: -26, truePeak: -15 }));
      },
    },
    context.signal
  );
  assert.deepEqual(measurements, [[[measured.timeline.clips[0].id, 'main', 25, 50]]]);
  assert.ok(measured.timeline.tracks[1].noiseReduction > 0);
  assert.ok(measured.changes.some((change) => change.label.includes('-26.0 LUFS')));
  assert.equal(input.timeline.clips.length, 0);
});

test('标题跟随横竖画幅选择边缘，避开重构焦点、中央主体区与已有图文，必要时降级动效', () => {
  for (const [width, height] of [
    [1080, 1920],
    [1920, 1080],
    [1080, 1080],
  ]) {
    const input = fixture();
    input.subtitles = true;
    Object.assign(input.timeline, { width, height });
    const first = input.timeline.clips[2];
    const options = { style: 'lively' };
    const title = finish(input, options).timeline.graphics[0];
    assert.ok(title.y + title.height / 2 + (title.entrance === 'rise' ? 8 : 0) <= 34);
    first.effects = { reframe: { points: [{ frame: first.in, x: 0.5, y: 0.15 }] } };
    const moved = finish(input, { title: '片头' }).timeline.graphics[0];
    assert.ok(moved.y - moved.height / 2 > 65);
    assert.deepEqual(first.effects.reframe.points[0], { frame: 30, x: 0.5, y: 0.15 });
    first.effects.reframe.points[0].y = 0.85;
    const protectedStyle = finish(input, options);
    assert.ok(protectedStyle.editing.caption_style.y < 35);
    delete first.effects;
    input.timeline.graphics = [
      {
        id: 'block',
        kind: 'shape',
        shape: 'rectangle',
        color: '#000000',
        start: 0,
        duration: 60,
        opacity: 100,
        x: 50,
        y: 40,
        width: 100,
        height: 32,
      },
    ];
    const reserved = finish(input, options).timeline.graphics[1];
    assert.equal(reserved.entrance, 'fade');
    assert.ok(reserved.y + reserved.height / 2 <= 24);
  }
});

test('边缘留白精确计算半格位置，三种包装的长标题保留全文和安全边距', () => {
  const input = fixture();
  input.editing = normalizeEditing();
  for (const [width, height] of [
    [1080, 1920],
    [1920, 1080],
    [1080, 1440],
    [1080, 1080],
    [320, 180],
  ]) {
    Object.assign(input.timeline, { width, height });
    for (const style of ['clean', 'lively', 'cinema']) {
      for (const length of [21, 31, 49, 60]) {
        const title = '镜'.repeat(length - 4) + '−15%';
        const result = finish(input, { title, style });
        const graphic = result.timeline.graphics[0];
        assert.equal(graphic.text.replaceAll('\n', ''), title);
        assert.ok(graphic.y - graphic.height / 2 >= 5 && graphic.y + graphic.height / 2 <= 34);
        assert.equal(validateTimeline(result.timeline, input.assets), 120);
      }
    }
  }
});

test('避开同一时间的已有图文和上方字幕，空档不占位，过滤拟声字幕，标题不截断数值', () => {
  const input = fixture();
  input.subtitles = true;
  input.editing.caption_style.y = 18;
  input.editing.captions[0].text = '【音乐】';
  input.editing.captions.push({ id: 'price', text: '折扣不是 15%', start: 2, end: 3 });
  const style = finish(input, { style: 'clean' });
  assert.equal(style.timeline.graphics[0].text, '折扣不是 15%');
  const title = finish(input, { title: '当天价格' }).timeline.graphics[0];
  assert.ok(title.y - title.height / 2 > 23);
  input.timeline.graphics = [{ ...title, id: 'story_title', start: 110, duration: 10, motionFrames: 3 }];
  input.editing.captions = input.editing.captions.slice(1);
  const available = finish(input, { title: '片头' }).timeline;
  assert.ok(available.graphics[1].y < 25);
  assert.notEqual(available.graphics[0].id, available.graphics[1].id);
  assert.equal(validateTimeline(available, input.assets), 120);
});

function readings(input, integrated, truePeak) {
  return storyAudioClips(input.timeline, input.assets).map(({ id }) => ({ id, integrated, truePeak }));
}

test('测量只交付真实的可编辑片段，按原片段 ID 保留分离声部、帧率与取用区间', () => {
  const input = fixture(25);
  const { timeline, assets } = input;
  const [second, bed, first] = timeline.clips;
  const [music, main] = timeline.tracks;
  main.hidden = true;
  first.audioDetached = true;
  second.audioMuted = true;
  timeline.tracks.push({ ...music, id: 'voice', name: '分离原声' });
  const voice = {
    ...first,
    id: 'detached',
    track: 'voice',
    audioDetached: false,
    detachedFrom: first.id,
    sourceDuration: 35,
    stem: 'voice',
  };
  timeline.clips.push(voice);
  const before = structuredClone(input);
  const candidates = storyAudioClips(timeline, assets);
  assert.deepEqual(candidates.map((item) => item.id).sort(), ['bed', 'detached']);
  assert.ok(candidates.includes(voice) && candidates.includes(bed));
  assert.deepEqual(input, before);
  timeline.tracks[2].solo = true;
  assert.deepEqual(storyAudioClips(timeline, assets), [voice]);
  timeline.tracks[2].solo = false;
  timeline.tracks[2].locked = true;
  assert.deepEqual(storyAudioClips(timeline, assets), [bed]);
  assets.bed.name = 'sound-001.wav';
  assert.deepEqual(storyAudioClips(timeline, assets), []);
});

test('静音、无声、离线、人工混音、轨道和分组保护在测量和写入时一致', () => {
  for (const protect of [
    ({ timeline }) => (timeline.master = { muted: true }),
    ({ timeline }) => (timeline.master = { bypass: true }),
    ({ timeline }) => (timeline.master = { gainDb: -60 }),
    ({ timeline }) => (timeline.master = { mixAutomation: [{ frame: 0, gainDb: -4, pan: 0 }] }),
    ({ timeline }) => (timeline.tracks[1].locked = true),
    ({ timeline }) => (timeline.tracks[1].muted = true),
    ({ timeline }) => (timeline.tracks[1].gainDb = -4),
    ({ timeline }) => (timeline.tracks[1].pan = 30),
    ({ timeline }) => (timeline.tracks[1].noiseReduction = 20),
    ({ timeline }) => (timeline.tracks[1].duckDb = 8),
    ({ timeline }) => (timeline.tracks[1].mixAutomation = [{ frame: 0, gainDb: -6, pan: 0 }]),
    ({ timeline }) => (timeline.clips[0].effects = { keyframes: { volume: [{ frame: 0, value: 0 }] } }),
    ({ timeline }) => (timeline.clips[0].effects = { audioOut: 4 }),
    ({ timeline }) => (timeline.clips[0].effects = { voice: true }),
    ({ timeline }) => (timeline.clips[0].effects = { voice: false }),
    ({ timeline }) => (timeline.clips[0].effects = { denoise: 12 }),
    ({ timeline }) => (timeline.clips[0].volume_db = -9),
    ({ timeline }) => (timeline.clips[0].in = 10000),
    ({ timeline }) => (timeline.clips[0].asset = 'lost'),
    ({ assets }) => (assets.main.has_audio = false),
    ({ assets }) => (assets.main.missing = true),
    ({ assets }) => (assets.main.path = ''),
    ({ assets }) => (assets.main.kind = 'image'),
    ...[
      { muted: true },
      { gainDb: -60 },
      { bypass: true },
      { compressor: { thresholdDb: -16, ratio: 2 } },
    ].map((change) => ({ timeline }) => {
      timeline.tracks[1].busId = 'bus_voice';
      timeline.master = { buses: [{ id: 'bus_voice', name: '对白', ...change }] };
    }),
  ]) {
    const input = fixture();
    input.timeline.tracks[0].muted = true;
    const levels = readings(input, -32, -14);
    protect(input);
    const before = structuredClone(input);
    assert.deepEqual(storyAudioClips(input.timeline, input.assets), [], String(protect));
    const result = finish(input, { audio: 'speech' }, levels);
    assert.equal(result.timeline, input.timeline);
    assert.deepEqual(result.changes, []);
    assert.deepEqual(input, before);
  }
});

test('全局音量曲线不被增益抵消，有人工混音的旁轨不受新增主限幅影响', () => {
  const input = fixture();
  const { timeline, assets, editing } = input;
  const levels = readings(input, -30, -15);
  const options = { audio: 'speech' };
  for (const gain of [0, 0.6, 1.5]) {
    editing.automation.points[0].gain = gain;
    const result = finish(input, options, levels);
    assert.equal(result.timeline, timeline);
    assert.deepEqual(result.changes, []);
  }
  editing.automation.points[0].gain = 1;
  timeline.tracks[0].gainDb = -3;
  const result = finish(input, options, levels);
  assert.equal(result.timeline.tracks[0], timeline.tracks[0]);
  assert.ok(result.timeline.tracks[1].noiseReduction > 0);
  assert.equal(result.timeline.master, undefined);
  assert.deepEqual(storyAudioClips(result.timeline, assets), []);
});

test('实测重叠对白保留余量，正母带增益计入真峰，静音同行不参与重叠判断', () => {
  const input = fixture();
  const { timeline, assets } = input;
  assets.bed.name = '旁白.wav';
  const options = { audio: 'balanced' };
  const levels = readings(input, -18, -6);
  const concurrent = finish(input, options, levels);
  assert.deepEqual(
    concurrent.timeline.tracks.map((track) => track.gainDb),
    [-3, -3]
  );
  const withoutVoice = levels.map((entry) =>
    entry.id === 'bed' ? { ...entry, integrated: null, truePeak: null } : entry
  );
  assert.equal(finish(input, options, withoutVoice).timeline, timeline);
  timeline.master = { gainDb: 5 };
  const positive = finish(input, options, withoutVoice);
  assert.equal(positive.timeline.tracks[1].gainDb, -1);
  assert.equal(positive.timeline.master, timeline.master);
});

test('启用实测时不猜测独立音效为对白，也不改同轨混合用途和已静音片段', () => {
  const input = fixture();
  const { timeline, assets } = input;
  const [second, bed, first] = timeline.clips;
  for (const state of [
    { audioMuted: true },
    { disabled: true },
    { audioDetached: true },
    { volume_db: -60 },
  ]) {
    timeline.clips = [{ ...first, ...state }, second];
    assert.deepEqual(storyAudioClips(timeline, assets), [second]);
  }
  timeline.clips = [bed];
  const levels = readings(input, -35, -15);
  for (const name of ['take.wav', '音效.wav', 'door.wav', 'foley.wav', 'Ambience 1.wav', 'SFX.wav']) {
    assets.bed.name = name;
    assert.deepEqual(storyAudioClips(timeline, assets), []);
    assert.deepEqual(finish(input, { audio: 'speech' }, levels).changes, []);
  }
  assets.voice = { ...assets.bed, name: '录音.wav' };
  timeline.clips.push({ ...bed, id: 'more', start: 120, asset: 'voice' });
  assert.deepEqual(storyAudioClips(timeline, assets), []);
});

test('按 ID 配对原片响度，限制增减与最高真峰，轨道估算按时长和能量加权', () => {
  const input = fixture();
  input.timeline.tracks[0].muted = true;
  const options = { audio: 'speech' };
  const before = structuredClone(input);
  const quiet = readings(input, -45, -20);
  const result = finish(input, options, quiet);
  const voice = result.timeline.tracks[1];
  assert.ok(voice.gainDb > 0 && voice.gainDb <= 6);
  assert.ok(result.timeline.master.limiterDb <= -1);
  assert.match(result.changes[0].label, /LUFS.*dBTP/);
  assert.deepEqual(result.timeline.clips, before.timeline.clips);
  assert.deepEqual(input, before);
  const hot = finish(input, options, readings(input, -3, 0));
  assert.ok(hot.timeline.tracks[1].gainDb >= -12 && hot.timeline.tracks[1].gainDb < 0);
  const mixed = [
    { id: 'first', integrated: -24, truePeak: -12 },
    { id: 'second', integrated: -14, truePeak: -8 },
  ];
  const equalLength = finish(input, options, mixed);
  assert.deepEqual(equalLength, finish(input, options, mixed.toReversed()));
  assert.ok(equalLength.timeline.tracks[1].gainDb < 2);
  input.timeline.clips[0].duration = 15;
  const longerQuiet = finish(input, options, mixed);
  assert.ok(longerQuiet.timeline.tracks[1].gainDb > equalLength.timeline.tracks[1].gainDb);
  mixed[1].truePeak = -0.23;
  const peakLimited = finish(input, options, mixed);
  assert.ok(peakLimited.timeline.tracks[1].gainDb + mixed[1].truePeak <= -2);
  assert.deepEqual(finish({ ...peakLimited, assets: input.assets }, options, mixed).changes, []);
  assert.deepEqual(readTimeline(peakLimited.timeline), peakLimited.timeline);
  assert.equal(validateTimeline(peakLimited.timeline, input.assets), 120);
});

test('部分读数、重复 ID、静音与无须调整时均不退回固定增益或单独加限幅', () => {
  const input = fixture();
  input.timeline.tracks[0].muted = true;
  const known = readings(input, -36, -12);
  for (const levels of [
    [],
    [known[0]],
    [known[0], known[0], known[1]],
    readings(input, null, null),
    readings(input, null, -1),
    readings(input, -23, null),
    readings(input, Number.NaN, -5),
    readings(input, -32, Infinity),
  ]) {
    const result = finish(input, { audio: 'speech' }, levels);
    assert.equal(result.timeline, input.timeline);
    assert.deepEqual(result.changes, []);
  }
  const visual = finish(input, all, []);
  assert.ok(visual.changes.length);
  assert.equal(visual.timeline.master, undefined);
  assert.deepEqual(visual.timeline.tracks, input.timeline.tracks);
  assert.ok(finish(input, { audio: 'speech' }).timeline.tracks[1].noiseReduction > 0);
});

test('只有显式突出对白为有声人声加温和降噪与动态压缩，响度已达标也列明参数', () => {
  const input = fixture();
  const { timeline } = input;
  timeline.tracks[0].muted = true;
  const levels = readings(input, -16, -5);
  const speech = finish(input, { audio: 'speech' }, levels);
  const voice = speech.timeline.tracks[1];
  assert.equal(voice.gainDb ?? 0, 0);
  assert.ok(voice.noiseReduction > 0 && voice.noiseReduction <= 25);
  assert.ok(voice.compressor.ratio > 1 && voice.compressor.ratio <= 2);
  assert.ok(validMixChannel(voice));
  const { label } = speech.changes.find(({ kind }) => kind === 'audio');
  assert.ok(label.includes('降噪 ' + voice.noiseReduction + '%'));
  assert.ok(label.includes('压缩阈值 ' + voice.compressor.thresholdDb + ' dB'));
  assert.ok(label.includes('压缩比 ' + voice.compressor.ratio + ':1'));
  const quiet = finish(input, { audio: 'speech' }, readings(input, -25, -9));
  assert.ok(quiet.timeline.tracks[1].compressor.thresholdDb < voice.compressor.thresholdDb);
  const balanced = finish(input, { audio: 'balanced' }, levels);
  assert.deepEqual(balanced.timeline.tracks[1], { ...timeline.tracks[1], gainDb: -2 });
  assert.doesNotMatch(balanced.changes[0].label, /降噪|压缩/);
  assert.equal(finish(input, { audio: 'balanced' }, readings(input, -18, -4)).timeline, timeline);
  const original = timeline.tracks[1];
  for (const manual of [{ noiseReduction: 0 }, { compressor: { thresholdDb: -22, ratio: 3 } }]) {
    timeline.tracks[1] = { ...original, ...manual };
    assert.equal(finish(input, { audio: 'speech' }, levels).timeline, timeline);
  }
});

test('配乐只对有实测声音的重叠对白闪避，轻配乐不抬高，已有母带保持原样', () => {
  const input = fixture();
  const { timeline } = input;
  timeline.master = { limiterDb: -4, gainDb: -2 };
  const levels = [
    { id: 'bed', integrated: -17, truePeak: -6 },
    { id: 'first', integrated: -20, truePeak: -7 },
    { id: 'second', integrated: null, truePeak: null },
  ];
  const speech = finish(input, { audio: 'speech' }, levels);
  const balanced = finish(input, { audio: 'balanced' }, levels);
  assert.equal(speech.timeline.tracks[0].duckUnder, 'v1');
  assert.ok(speech.timeline.tracks[0].duckDb > balanced.timeline.tracks[0].duckDb);
  assert.ok(speech.timeline.tracks[0].gainDb < 0);
  assert.equal(speech.timeline.tracks[0].noiseReduction, undefined);
  assert.equal(speech.timeline.tracks[0].compressor, undefined);
  assert.equal(speech.timeline.master, timeline.master);
  assert.ok(validRouting(speech.timeline) && speech.timeline.tracks.every(validMixChannel));
  timeline.clips[1].start = 60;
  assert.equal(finish(input, { audio: 'speech' }, levels).timeline.tracks[0].duckUnder, undefined);
  timeline.clips[1].start = 0;
  levels[0].integrated = -42;
  levels[0].truePeak = -31;
  assert.equal(finish(input, { audio: 'speech' }, levels).timeline.tracks[0], timeline.tracks[0]);
  for (const level of levels) Object.assign(level, { integrated: null, truePeak: null });
  assert.equal(finish(input, { audio: 'speech' }, levels).timeline, timeline);
});

test('有声原声、分离对白和配乐按实际重叠闪避，独奏、静音和音效不触发', () => {
  const input = fixture();
  const speech = finish(input, { audio: 'speech' }).timeline;
  const balanced = finish(input, { audio: 'balanced' }).timeline;
  const [music, voice] = speech.tracks;
  assert.ok(validRouting(speech) && speech.tracks.every(validMixChannel) && validMixChannel(speech.master));
  assert.ok(voice.noiseReduction > 0 && voice.compressor.ratio > 1 && voice.gainDb > 0);
  assert.equal(music.duckUnder, voice.id);
  assert.ok(music.gainDb < 0 && music.duckDb > balanced.tracks[0].duckDb);
  assert.ok(speech.master.limiterDb <= -1);
  const { timeline } = input;
  const [second, bed, first] = timeline.clips;
  first.audioDetached = true;
  second.audioMuted = true;
  timeline.tracks.push({ ...timeline.tracks[0], id: 'dialogue', name: '分离原声' });
  timeline.clips.push({
    ...first,
    id: 'sound',
    track: 'dialogue',
    audioDetached: false,
    detachedFrom: first.id,
  });
  assert.equal(finish(input, { audio: 'speech' }).timeline.tracks[0].duckUnder, 'dialogue');
  bed.start = 60;
  assert.equal(finish(input, { audio: 'balanced' }).timeline.tracks[0].duckUnder, undefined);
  bed.start = 0;
  timeline.tracks[2].solo = true;
  assert.deepEqual(finish(input, { audio: 'speech' }).timeline.tracks[0], timeline.tracks[0]);
  timeline.tracks[2].solo = false;
  input.assets.bed.name = '环境音效.wav';
  assert.deepEqual(finish(input, { audio: 'speech' }).timeline.tracks[0], timeline.tracks[0]);
});

test('纯录音、混合用途音轨、已有压缩和分组静音均保留人工决定', () => {
  const input = fixture();
  const { timeline, assets } = input;
  timeline.clips = [timeline.clips[1]];
  assets.bed.name = 'take.wav';
  input.editing = normalizeEditing();
  const recorded = finish(input, { audio: 'speech' });
  assert.ok(recorded.timeline.tracks[0].noiseReduction > 0);
  assert.equal(recorded.timeline.tracks[0].duckUnder, undefined);
  const mixed = fixture();
  mixed.assets.effect = { ...mixed.assets.bed, name: '音效.wav' };
  mixed.timeline.clips[1].duration = 60;
  mixed.timeline.clips.push({ ...mixed.timeline.clips[1], start: 60, asset: 'effect', id: 'effect' });
  mixed.timeline.tracks[1].compressor = { thresholdDb: -12, ratio: 4 };
  const preserved = finish(mixed, { audio: 'balanced', look: 'warm' });
  assert.deepEqual(preserved.timeline.tracks, mixed.timeline.tracks);
  timeline.master = { buses: [{ id: 'bus_rec', name: '录音', muted: true }] };
  timeline.tracks[0].busId = 'bus_rec';
  assert.throws(() => finish(input, { audio: 'speech' }), /声音|静音/);
});

test('重叠对白为彼此留出电平余量，保留显式推子、锁轨和主输出限幅', () => {
  const input = fixture();
  const { timeline, assets } = input;
  assets.voice = { ...assets.bed, name: '旁白.wav' };
  timeline.tracks.push({ ...timeline.tracks[0], id: 'voice' });
  timeline.clips.push({ ...timeline.clips[1], id: 'voice', track: 'voice', asset: 'voice', duration: 30 });
  const mixed = finish(input, { audio: 'speech' }).timeline;
  assert.ok(mixed.tracks[1].gainDb < 0 && mixed.tracks[2].gainDb < 0);
  assert.equal(mixed.tracks[0].duckUnder, 'v1');
  assert.equal(validateTimeline(mixed, assets), 120);
  timeline.tracks[1].gainDb = -5;
  timeline.tracks[2].locked = true;
  timeline.master = { limiterDb: -4, gainDb: -3 };
  const kept = finish(input, { audio: 'balanced' }).timeline;
  assert.equal(kept.tracks[1].gainDb, -5);
  assert.deepEqual(kept.tracks[2], timeline.tracks[2]);
  assert.deepEqual(kept.master, timeline.master);
});

test('同一方案重复应用不叠加，关闭预设回到原色，不清除原有声音淡变', () => {
  const input = fixture();
  input.subtitles = true;
  const [second, , first] = input.timeline.clips;
  first.effects = { audioOut: 6, audioCurve: 'in' };
  second.effects = { audioIn: 3 };
  const result = finish(input, all);
  assert.equal(result.timeline.clips[2].effects.audioOut, 6);
  assert.equal(result.timeline.clips[0].effects.audioIn, 3);
  assert.equal(result.timeline.clips[2].effects.audioCurve, 'in');
  const before = structuredClone(result);
  assert.throws(() => finish({ ...result, assets: input.assets }, all), /已有|没有可/);
  assert.deepEqual(result, before);
  const recolored = finish({ ...result, assets: input.assets }, { look: 'warm' });
  assert.deepEqual(recolored.timeline.clips[2].effects, {
    ...result.timeline.clips[2].effects,
    look: 'warm',
    intensity: 55,
  });
  assert.deepEqual(recolored.timeline.tracks, result.timeline.tracks);
  assert.equal(recolored.timeline.clips[0].fade_in, result.timeline.clips[0].fade_in);
  assert.equal(validateTimeline(recolored.timeline, input.assets), 120);
  const graded = finish(input, { look: 'warm' });
  const reset = finish({ ...graded, assets: input.assets }, { look: 'neutral' });
  assert.deepEqual(reset.timeline.clips[2].effects, { ...first.effects, look: 'neutral', intensity: 0 });
});

test('桌面工程与渲染器共同拒绝图文动效越界、过长淡变和非法混音参数', () => {
  const input = fixture();
  input.subtitles = true;
  const result = finish(input, all);
  for (const breakContract of [
    (timeline) => {
      timeline.graphics[0].motionFrames = 121;
    },
    (timeline) => {
      timeline.graphics[0].text = '字'.repeat(201);
    },
    (timeline) => {
      timeline.clips[0].fade_in = 61;
    },
    (timeline) => {
      timeline.tracks[0].duckUnder = timeline.tracks[0].id;
    },
    (timeline) => {
      timeline.master.limiterDb = 1;
    },
  ]) {
    const invalid = structuredClone(result.timeline);
    breakContract(invalid);
    assert.throws(() => readTimeline(invalid));
    assert.throws(() => validateTimeline(invalid, input.assets));
  }
});

test('没有可处理的画面或声音时返回中文原因，拒绝图文越界', () => {
  const input = fixture();
  assert.throws(() => finish({ ...input, timeline: emptyTimeline() }, all), /时间线|片段/);
  input.timeline.tracks[1].locked = true;
  assert.throws(() => finish(input, { look: 'warm' }), /锁定|解锁|画面/);
  input.timeline.tracks[0].muted = true;
  assert.throws(() => finish(input, { audio: 'speech' }), /声音|音频|静音/);
  input.timeline.tracks[1].locked = false;
  assert.throws(() => finish(input, { title: '标题'.repeat(101) }), /标题|图文/);
  const title = finish(input, { title: '示例' }).timeline.graphics[0];
  input.timeline.graphics = Array.from({ length: 64 }, (_, index) => ({
    ...title,
    id: 'title_' + index,
    disabled: true,
  }));
  assert.throws(() => finish(input, { title: '其他' }), /图文|64/);
});

// 只用临时生成的色块和左右声道独立的测试信号，不访问用户素材。
function mediaFixture(context) {
  const bin = fileURLToPath(
    new URL('../../runtime/toolchain/ffmpeg/osxexperts-9.0-arm64/bin/', import.meta.url)
  );
  const ffmpeg = process.env.LIKEAI_FFMPEG || join(bin, 'ffmpeg');
  const ffprobe = process.env.LIKEAI_FFPROBE || join(bin, 'ffprobe');
  if (!existsSync(ffmpeg) || !existsSync(ffprobe)) {
    if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1') assert.fail('缺少本地音视频合成组件');
    return context.skip('需要支持图文和字幕的本地 FFmpeg 与 FFprobe');
  }
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'story-media-'));
  context.after(() => rmSync(work, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({
    LIKEAI_FFMPEG: ffmpeg,
    LIKEAI_FFPROBE: ffprobe,
    LIKEAI_MEDIA_CACHE_DIR: join(work, 'cache'),
    TMPDIR: work,
    XDG_CACHE_HOME: work,
  })) {
    const original = process.env[key];
    process.env[key] = value;
    context.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const settings = { cwd: work, timeout: 15000, maxBuffer: 24 * 1024 * 1024 };
  const media = (...args) => execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...args], settings);
  return { work, ffmpeg, ffprobe, settings, media };
}

test('25 帧实测只读取原片选段，静音不触发闪避，混音后复测响度、峰值和双声道采样', async (context) => {
  const tools = mediaFixture(context);
  if (!tools) return;
  const { ffmpeg, work, media } = tools;
  const input = fixture(25);
  const { timeline, assets, editing } = input;
  const { fps } = timeline;
  assets.main.path = join(work, 'main.mkv');
  assets.bed.path = join(work, 'bed.wav');
  // 原片 [1,3) 依次是底噪、轻声、短暂强声，[4,6) 静音。两段之间的更强信号不参与测量。
  media(
    '-f',
    'lavfi',
    '-i',
    'color=s=64x48:r=25:d=6',
    '-f',
    'lavfi',
    '-i',
    // 降噪器按双声道中较低的噪声底联动，两边同时放入底噪，正常段仍然只占左声道。
    "aevalsrc='0.002*between(t,1,1.49)*(2*random(0)-1)+(0.06*between(t,1.5,2.99)+0.14*between(t,2.65,2.8)+0.95*between(t,3.1,3.9))*sin(2*PI*440*t)|0.002*between(t,1,1.49)*(2*random(1)-1)':s=48000:d=6",
    '-c:v',
    'ffv1',
    '-c:a',
    'pcm_f32le',
    assets.main.path
  );
  media(
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0|0.18*sin(2*PI*997*t)':s=48000:d=4",
    '-c:a',
    'pcm_f32le',
    assets.bed.path
  );
  const levels = [];
  for (const clip of storyAudioClips(timeline, assets)) {
    const source = {
      path: assets[clip.asset].path,
      in: clip.in,
      duration: clip.sourceDuration ?? clip.duration,
      stem: clip.stem,
    };
    levels.push({ id: clip.id, ...(await measureClip(ffmpeg, source, context.signal, fps)) });
  }
  assert.equal(levels.length, 3);
  const first = levels.find(({ id }) => id === 'first');
  assert.ok(first.truePeak < -13 && first.truePeak > -15);
  assert.deepEqual(
    levels.find(({ id }) => id === 'second'),
    { id: 'second', integrated: null, truePeak: null }
  );
  const result = finish(input, { audio: 'speech', style: 'clean' }, levels);
  const [bed, voice] = result.timeline.tracks;
  assert.equal(voice.gainDb, 6);
  assert.ok(voice.noiseReduction > 0 && voice.compressor.ratio > 1);
  assert.equal(bed.duckUnder, voice.id);
  assert.equal(validateTimeline(result.timeline, assets), 4 * fps);
  const probes = new Map([
    ['main', [{ codec_type: 'video' }, { codec_type: 'audio' }]],
    ['bed', [{ codec_type: 'audio' }]],
  ]);
  function renderMix(track, path) {
    const { inputs, graph } = buildAudioGraph(
      { timeline: { ...result.timeline, tracks: [bed, track] }, assets },
      probes,
      createTimeMap(editing.automation, 4, fps),
      4 * fps,
      { work }
    );
    media(...inputs, '-filter_complex', graph.join(';'), '-map', '[audio]', '-c:a', 'pcm_f32le', path);
    const raw = media('-i', path, '-f', 'f32le', 'pipe:1');
    const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    assert.equal(samples.length, 4 * 48000 * 2);
    return (second, channel) => {
      let energy = 0;
      const start = Math.round(second * 48000);
      for (let index = start; index < start + 4800; index++) energy += samples[index * 2 + channel] ** 2;
      return Math.sqrt(energy / 4800);
    };
  }
  const output = join(work, 'measured.wav');
  const processed = renderMix(voice, output);
  const dry = renderMix({ ...timeline.tracks[1], gainDb: voice.gainDb }, join(work, 'gain-only.wav'));
  const measured = await measureClip(ffmpeg, { path: output, in: 0, duration: 4 * fps }, context.signal, fps);
  assert.ok(Number.isFinite(measured.integrated) && measured.integrated > first.integrated);
  assert.ok(Number.isFinite(measured.truePeak) && measured.truePeak <= result.timeline.master.limiterDb);
  const differenceDb = (time) => 20 * Math.log10(processed(time, 0) / dry(time, 0));
  context.diagnostic(
    '同增益对照，底噪、正常段、较强段的电平变化（dB）' +
      [0.2, 1, 1.7].map((time) => differenceDb(time).toFixed(2)).join('、')
  );
  assert.ok(Math.abs(dry(1, 0) - (0.06 * 10 ** (voice.gainDb / 20)) / Math.SQRT2) < 0.001);
  assert.ok(differenceDb(0.2) < -2, '处理器降低低电平底噪');
  assert.ok(Math.abs(differenceDb(1)) < 1, '保留正常段音量');
  assert.ok(differenceDb(1.7) < -1, '动态压缩控制较强段');
  assert.equal(processed(3, 0), 0);
  assert.ok(processed(1, 1) < processed(3, 1) * 0.6);
  context.diagnostic(
    '对白选段 ' +
      first.integrated +
      ' LUFS，实测混音输出 ' +
      measured.integrated +
      ' LUFS，真峰值 ' +
      measured.truePeak +
      ' dBTP'
  );
});

test('真实合成保留授权帧与声画长度，核对标题、逐词换色、黑白运镜、淡变和闪避限幅', async (context) => {
  const tools = mediaFixture(context);
  if (!tools) return;
  const { work, ffmpeg, ffprobe, settings, media } = tools;
  const input = fixture();
  const { assets, timeline } = input;
  input.subtitles = true;
  const width = 320,
    height = 180;
  Object.assign(timeline, { width, height });
  assets.main.path = join(work, 'main.mkv');
  assets.bed.path = join(work, 'bed.wav');
  // 第 0 至 29 和 90 至 119 帧为白色哨兵，成片只允许取 [30,90) 和 [120,180)。
  media(
    '-f',
    'lavfi',
    '-i',
    "color=red:s=320x180:r=30:d=6,drawbox=x=48:y=78:w=8:h=26:c=white:t=fill,drawbox=c=white:t=fill:enable='lt(n,30)+between(n,90,119)'",
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.4*sin(2*PI*440*t)*(between(t,1.5,2.5)+between(t,2.85,4.15)+between(t,4.3,5.2))|0':s=48000:d=6",
    '-c:v',
    'ffv1',
    '-c:a',
    'pcm_f32le',
    assets.main.path
  );
  media(
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0|(0.35+2.5*between(t,3.7,3.9))*sin(2*PI*997*t)':s=48000:d=4",
    '-c:a',
    'pcm_f32le',
    assets.bed.path
  );
  await context.test('桌面音频工作进程和无界面预览按同一候选时码测量，返回相同混音', async (step) => {
    const { runAudio } = await import('../../packages/renderer/audio-workbench.cjs');
    const { execute } = await import('../../packages/renderer/headlessEdit.cjs');
    const clips = storyAudioClips(timeline, assets);
    const clipIds = clips.map((clip) => clip.id);
    const levels = await runAudio(
      {
        mode: 'loudness',
        work,
        clipIds,
        automation: input.editing.automation,
        timeline: { ...timeline, clips, mediaKinds: { main: 'video', bed: 'audio' } },
        assets: {
          main: { ...assets.main, asset_id: 'fixture_main' },
          bed: { ...assets.bed, asset_id: 'fixture_bed' },
        },
      },
      step.signal
    );
    assert.deepEqual(
      levels.map((level) => level.id),
      clipIds
    );
    const measured = finish(input, all, levels);
    const preview = await execute(
      { action: 'preview_story_edit', source: input, args: { mode: 'finish', ...all } },
      step.signal
    );
    assert.deepEqual(preview.timeline, measured.timeline);
    assert.deepEqual(preview.editing, measured.editing);
    assert.equal(preview.changes, measured.changes.length);
    assert.equal(preview.frames, 120);
    assert.ok(preview.timeline.tracks[1].gainDb < 0);
    assert.ok(
      preview.timeline.tracks[1].noiseReduction > 0 && preview.timeline.tracks[1].compressor.ratio > 1
    );
    assert.equal(preview.timeline.tracks[0].duckUnder, 'v1');
    assert.equal(timeline.master, undefined);
    // 重测有强峰的编码成片，不能把素材读数加推子当成最终真峰。
    const path = join(work, 'measured.mp4');
    await runTimeline(
      {
        kind: 'timeline',
        timeline: preview.timeline,
        editing: preview.editing,
        subtitles: preview.subtitles,
        assets,
        preferFfmpeg: true,
        output: { path },
      },
      { preview: false, cacheBase: false, workDir: work, signal: AbortSignal.timeout(30000), emit: () => {} }
    );
    const output = await measureClip(
      ffmpeg,
      { path, in: 0, duration: preview.frames },
      step.signal,
      timeline.fps
    );
    assert.ok(
      Number.isFinite(output.integrated) && Number.isFinite(output.truePeak) && output.truePeak <= -1
    );
    step.diagnostic('实测混音编码成片 ' + output.integrated + ' LUFS，真峰值 ' + output.truePeak + ' dBTP');
  });
  const { timeline: finished, editing, subtitles } = finish(input, all);
  const output = join(work, 'finished.mp4');
  const job = {
    kind: 'timeline',
    timeline: finished,
    editing,
    subtitles,
    assets,
    preferFfmpeg: true,
    output: { path: output },
  };
  const events = [];
  await runTimeline(job, {
    preview: false,
    cacheBase: false,
    workDir: work,
    signal: AbortSignal.timeout(30000),
    emit: (event) => events.push(event),
  });
  assert.equal(events.at(-1), 'result');
  const { streams } = JSON.parse(
    execFileSync(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', output], settings)
  );
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  assert.deepEqual(
    [video.width, video.height, Number(video.nb_frames), Number(audio.sample_rate), audio.channels],
    [width, height, 120, 48000, 2]
  );
  assert.ok(Math.abs(Number(audio.duration) - 4) < 1 / 30);
  const levels = await measureClip(
    ffmpeg,
    { path: output, in: 0, duration: 120 },
    AbortSignal.timeout(15000)
  );
  assert.ok(Number.isFinite(levels.integrated) && Number.isFinite(levels.truePeak) && levels.truePeak <= -1);
  context.diagnostic(
    '合成测试信号的成片响度 ' + levels.integrated + ' LUFS，真峰值 ' + levels.truePeak + ' dBTP'
  );
  const pixels = media('-i', output, '-map', '0:v', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1');
  assert.equal(pixels.length, 120 * width * height * 3);
  const pixel = (frame, x, y) => (frame * width * height + y * width + x) * 3;
  for (let frame = 0; frame < 120; frame++) {
    const offset = pixel(frame, 160, 90);
    assert.ok(
      pixels[offset] < 100 && Math.abs(pixels[offset] - pixels[offset + 2]) < 10,
      '授权画面仅含暗灰背景，第 ' + frame + ' 帧'
    );
  }
  const stripe = (frame) =>
    Array.from({ length: 80 }, (_, x) => x).find((x) => pixels[pixel(frame, x, 90)] > 180);
  assert.ok(stripe(6) - stripe(50) >= 3, '白色竖条随推进向左移动');
  for (const frame of [59, 60]) assert.ok(pixels[pixel(frame, 160, 90)] < 12, '剪点处淡至黑色');
  function yellow(frame, y1, y2) {
    const sides = [0, 0];
    for (let y = y1; y < y2; y++)
      for (let x = 0; x < width; x++) {
        const i = pixel(frame, x, y);
        if (pixels[i] > 135 && pixels[i + 1] > 110 && pixels[i] - pixels[i + 2] > 50)
          sides[Number(x >= width / 2)]++;
      }
    return sides;
  }
  assert.ok(
    yellow(20, 8, 62).every((count) => count > 10),
    '片头标题可见'
  );
  assert.deepEqual(yellow(80, 8, 62), [0, 0]);
  const first = yellow(22, 120, 174),
    second = yellow(37, 120, 174);
  assert.ok(
    first[0] > 10 && first[1] < first[0] / 3 && second[1] > 10 && second[0] < second[1] / 3,
    '字幕按原时码从左词切到右词'
  );
  const probes = new Map([
    ['main', [{ codec_type: 'video' }, { codec_type: 'audio' }]],
    ['bed', [{ codec_type: 'audio' }]],
  ]);
  function mix(sequence) {
    const { inputs, graph } = buildAudioGraph(
      { ...job, timeline: sequence },
      probes,
      createTimeMap(editing.automation, 4),
      120,
      { work }
    );
    return media(...inputs, '-filter_complex', graph.join(';'), '-map', '[audio]', '-f', 'f32le', 'pipe:1');
  }
  const pictureOnly = finish(input, { style: all.style, look: all.look });
  assert.ok(mix(timeline).equals(mix(pictureOnly.timeline)), '单独做包装时每个声音采样都保留');
  const raw = mix(finished);
  const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  assert.equal(samples.length, 4 * 48000 * 2);
  function peak(channel, from, to) {
    let max = 0;
    for (let sample = Math.round(from * 48000); sample < Math.round(to * 48000); sample++)
      max = Math.max(max, Math.abs(samples[sample * 2 + channel]));
    return max;
  }
  const dry = peak(1, 0.15, 0.35);
  assert.ok(dry > 0.1 && peak(0, 0.8, 1.2) > 0.08);
  assert.ok(peak(1, 0.8, 1.2) < dry * 0.5, '对白时右声道明显压低');
  assert.ok(peak(1, 3.52, 3.65) > dry * 0.8, '对白停下后恢复');
  assert.ok(peak(0, 1.99, 2.01) > 0.08, '画面淡到黑色时对白仍连续');
  const ceiling = 10 ** (finished.master.limiterDb / 20);
  assert.ok(Math.abs(peak(1, 3.7, 3.9) - ceiling) < 0.001, '编码前主输出限幅实际生效');
});

test('去掉片头后仍可保留包装，已核对的字幕不会重新生成标题', () => {
  const input = fixture();
  input.subtitles = true;
  const result = finish(input, { style: 'clean', autoTitle: false });
  assert.ok(result.changes.some((change) => change.kind === 'caption_style'));
  assert.equal(
    result.changes.some((change) => change.kind === 'title'),
    false
  );
  assert.equal(result.timeline.graphics?.length ?? 0, 0);
});

test('普通铺满空镜可统一调色，但保留画面适配和构图', () => {
  const input = fixture();
  input.timeline.clips[0].effects = { fit: 'cover' };
  const result = finish(input, { style: 'lively', look: 'cool' });
  assert.deepEqual(result.timeline.clips[0].effects, { fit: 'cover', look: 'cool', intensity: 55 });
  assert.deepEqual(input.timeline.clips[0].effects, { fit: 'cover' });
});
