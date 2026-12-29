// 用内存时间线验证成片帧坐标、剪辑证据和隐私边界，不打开素材或真实工程。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/packages/')) return next(name, context);
    return next(new URL('../../' + name.slice(2), import.meta.url).href, context);
  },
});
const { normalizeEditing } = await import('@/packages/renderer/runtime/editing.js');
const { contextSignals } = await import('@/packages/renderer/qualityContext.cjs').finally(() =>
  hooks.deregister()
);

const main = { id: 'v', kind: 'video' };
const audio = { id: 'a', kind: 'audio' };
const clip = {
  id: 'one',
  asset: 'source',
  track: 'v',
  start: 0,
  in: 0,
  duration: 120,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
const music = { ...clip, id: 'bed', asset: 'recording', track: 'a', start: 30, duration: 60 };
const portrait = { width: 1080, height: 1920, x: 0.5, y: 0.5, start: 0, end: 120 };
const line = { start: 0, end: 4, text: '私有片段' };
const doubleSpeed = { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] };
const timed = {
  ...line,
  word_timing: { start: 0, end: 4, words: [{ level: 'token', start: 1.7, end: 2.3, text: line.text }] },
};

function inspect({
  captions = [],
  caption_tracks,
  caption_primary_enabled,
  caption_style,
  automation,
  clips = [clip],
  graphics,
  tracks = [main],
  master,
  delivery,
  subtitles = true,
  fps = 30,
  frames = 120,
  offset = 0,
  levels = [],
  sourceTotal = 120,
} = {}) {
  const job = {
    timeline: { width: 1920, height: 1080, fps: 30, tracks, clips, master, graphics },
    assets: {
      source: { kind: 'video', has_audio: true, path: '/private/test.mp4' },
      recording: { kind: 'audio' },
    },
    subtitles,
    delivery,
    editing: normalizeEditing({
      captions,
      caption_style,
      automation,
      caption_tracks,
      caption_primary_enabled,
    }),
  };
  const before = structuredClone(job);
  const result = contextSignals({ job, fps, frames, offset, levels, sourceTotal });
  assert.deepEqual(job, before);
  assert.deepEqual(Object.keys(result).sort(), ['checks', 'issues']);
  assert.equal(new Set(result.checks).size, result.checks.length);
  assert.doesNotMatch(JSON.stringify(result), /私有片段|private|test\.mp4/);
  for (const issue of result.issues) {
    assert.deepEqual(Object.keys(issue).sort(), ['endFrame', 'kind', 'severity', 'startFrame']);
    assert.ok(Number.isInteger(issue.startFrame) && Number.isInteger(issue.endFrame));
    assert.ok(issue.startFrame >= 0 && issue.startFrame < issue.endFrame && issue.endFrame <= frames);
    assert.ok(['review', 'warning'].includes(issue.severity));
  }
  return result;
}

const ranges = (result, kind) =>
  result.issues
    .filter((issue) => issue.kind === kind)
    .map(({ startFrame, endFrame }) => [startFrame, endFrame]);

test('先按 ASS 的 30 帧时钟截短前句，再按变速、选区和目标帧率核对重叠与静音', () => {
  const captions = [
    { ...line, end: 3 },
    { ...line, start: 2 },
  ];
  const levels = Float32Array.from({ length: 75 }, (_, index) => (index < 25 ? 0.2 : 0));
  const result = inspect({ captions, automation: doubleSpeed, fps: 50, frames: 75, offset: 15, levels });
  assert.ok(result.checks.includes('captions'));
  assert.deepEqual(ranges(result, 'caption_overlap'), [[25, 50]]);
  assert.deepEqual(ranges(result, 'caption_silence'), [[25, 75]]);
  assert.deepEqual(ranges(result, 'caption_bounds'), []);
  assert.deepEqual(inspect({ captions, subtitles: false, levels: Array(120).fill(0) }), {
    checks: [],
    issues: [],
  });
});

test('只核对实际可见字幕，逐词首词延迟、缺测电平、无声轨和区间外均不误报', () => {
  const captions = [timed];
  const levels = Array(120).fill(0);
  const result = inspect({ captions, caption_style: { word_mode: 'reveal' }, levels });
  assert.deepEqual(ranges(result, 'caption_silence'), [[51, 120]]);
  for (const options of [
    {},
    { levels: [0] },
    { levels: Array(120).fill(NaN) },
    { levels, delivery: { ...portrait, profile: { kind: 'video', audio: 'none' } } },
    { levels: levels.map((value, index) => (index === 34 ? 0.2 : value)) },
  ])
    assert.deepEqual(ranges(inspect({ captions, ...options }), 'caption_silence'), []);
  assert.deepEqual(inspect({ captions: [{ ...line, end: 1 }], offset: 30, frames: 90 }).checks, []);
  assert.deepEqual(inspect({ captions: [line], offset: 30, frames: 60 }).issues, []);
});

test('画幅以最终排版为准，只标记极度缩小或被工程片尾截断的字幕', () => {
  const delivery = { ...portrait, width: 320, height: 180 };
  assert.deepEqual(inspect({ captions: [line], delivery, caption_style: { x: 5, y: 95 } }).issues, []);
  const result = inspect({ captions: [{ ...line, start: 1, end: 3, text: line.text.repeat(60) }], delivery });
  assert.deepEqual(ranges(result, 'caption_bounds'), [[30, 90]]);
  assert.deepEqual(ranges(inspect({ captions: [{ ...line, start: 3, end: 5 }] }), 'caption_bounds'), [
    [90, 120],
  ]);
});

const left = { ...clip, duration: 60 };
const right = { ...left, start: 60, in: 90, id: 'two' };
test('有词横跨真实断点才提示复核，同源连续分割、叠化、静音和词间剪点不报吞字', () => {
  const input = {
    clips: [right, left],
    captions: [timed],
    automation: doubleSpeed,
    fps: 60,
    frames: 90,
    offset: 15,
  };
  const result = inspect(input);
  assert.ok(result.checks.includes('cuts'));
  const risk = result.issues.find((issue) => issue.kind === 'cut_speech');
  assert.equal(risk?.severity, 'review');
  assert.ok(risk.startFrame < 30 && risk.endFrame > 30);
  for (const change of [
    { clips: [left, { ...right, in: 60 }] },
    { clips: [left, { ...right, start: 54, fade_in: 6 }] },
    { tracks: [{ ...main, muted: true }] },
    { levels: Array(90).fill(0) },
    { captions: [line] },
    {
      captions: [
        {
          ...line,
          word_timing: {
            start: 0,
            end: 4,
            words: [
              { level: 'token', start: 1.4, end: 2, text: '私有' },
              { level: 'token', start: 2, end: 2.3, text: '片段' },
            ],
          },
        },
      ],
    },
  ])
    assert.deepEqual(ranges(inspect({ ...input, ...change }), 'cut_speech'), []);
});

test('选区起止点只报告切入词内的一侧，已经切片的工程不重扣原始偏移', () => {
  const result = inspect({ captions: [timed], offset: 60, frames: 60, subtitles: false });
  assert.equal(ranges(result, 'cut_speech')[0]?.[0], 0);
  const end = inspect({ captions: [timed], frames: 60, delivery: { ...portrait, end: 60 } });
  assert.equal(ranges(end, 'cut_speech')[0]?.[1], 60);
  const sliced = inspect({
    captions: [{ ...line, end: 2 }],
    clips: [left],
    sourceTotal: 60,
    frames: 60,
    levels: Array(60).fill(0),
  });
  assert.deepEqual(ranges(sliced, 'caption_silence'), [[0, 60]]);
});

test('配乐只在可听重叠区间按片段与轨道增益复核，避开独奏、静音、压低和低电平', () => {
  const input = {
    captions: [line],
    levels: Array(120).fill(0.15),
    tracks: [audio, main],
    clips: [clip, music],
  };
  const result = inspect(input);
  assert.ok(result.checks.includes('mix'));
  assert.deepEqual(ranges(result, 'music_mask'), [[30, 90]]);
  assert.equal(result.issues[0].severity, 'review');
  for (const change of [
    { tracks: [{ ...audio, gainDb: -20 }, main] },
    { tracks: [{ ...audio, duckUnder: 'v', duckDb: 14 }, main] },
    { tracks: [audio, { ...main, solo: true }] },
    { tracks: [{ ...audio, muted: true }, main] },
    { clips: [clip, { ...music, volume_db: -18 }] },
    { clips: [clip, { ...music, effects: { duck: 15 } }] },
    { clips: [clip, { ...music, stem: 'voice' }] },
    { clips: [clip, { ...music, disabled: true }] },
    { master: { muted: true } },
    { levels: Array(120).fill(0) },
    { captions: [] },
  ])
    assert.deepEqual(ranges(inspect({ ...input, ...change }), 'music_mask'), []);
});

test('音量关键帧覆盖基础音量，选区和目标帧率作用于混音复核范围', () => {
  const keyed = {
    ...music,
    effects: {
      keyframes: {
        volume: [
          { frame: 0, value: -20, curve: 'hold' },
          { frame: 30, value: 0 },
        ],
      },
    },
  };
  const result = inspect({
    clips: [clip, keyed],
    tracks: [main, audio],
    captions: [line],
    fps: 24,
    offset: 30,
    frames: 72,
    levels: Array(72).fill(0.2),
  });
  assert.deepEqual(ranges(result, 'music_mask'), [[24, 48]]);
});

test('横竖裁切核对中心区域、可见图层和片段位置关键帧，不把等比缩放当裁切', () => {
  const edge = inspect({ delivery: { ...portrait, x: 0 } });
  assert.ok(edge.checks.includes('crop'));
  assert.deepEqual(edge.issues, [{ kind: 'crop_risk', startFrame: 0, endFrame: 120, severity: 'review' }]);
  const moving = {
    ...clip,
    effects: {
      keyframeOffset: 10,
      keyframes: {
        x: [
          { frame: 10, value: 0, curve: 'hold' },
          { frame: 70, value: 90 },
        ],
      },
    },
  };
  assert.deepEqual(ranges(inspect({ clips: [moving], delivery: portrait }), 'crop_risk'), [[60, 120]]);
  assert.deepEqual(inspect({ delivery: portrait }).issues, []);
  assert.deepEqual(inspect({ delivery: { ...portrait, width: 960, height: 540, x: 0 } }).issues, []);
  assert.deepEqual(
    inspect({ clips: [moving], tracks: [{ ...main, hidden: true }], delivery: portrait }).issues,
    []
  );
  assert.deepEqual(
    inspect({ clips: [{ ...moving, effects: { ...moving.effects, disabled: true } }], delivery: portrait })
      .issues,
    []
  );
});

test('多层相同风险只报一次，透明片段和已静音的原声不提供剪点依据', () => {
  const overlay = { ...main, id: 'overlay' };
  const cropped = inspect({
    tracks: [main, overlay],
    clips: [clip, { ...clip, id: 'top', track: 'overlay' }],
    delivery: { ...portrait, x: 1 },
  });
  assert.deepEqual(ranges(cropped, 'crop_risk'), [[0, 120]]);
  assert.deepEqual(
    inspect({ clips: [{ ...clip, effects: { opacity: 0 } }], delivery: { ...portrait, x: 0 } }).checks,
    []
  );
  assert.deepEqual(
    ranges(inspect({ clips: [{ ...left, volume_db: -60 }, right], captions: [timed] }), 'cut_speech'),
    []
  );
});

test('切点只使用有效选区内的词时码，24 帧成片以原始入出点判断是否截词', () => {
  const unrelated = inspect({
    clips: [left, right],
    captions: [
      {
        ...timed,
        start: 0,
        end: 1,
        word_timing: {
          start: 0,
          end: 1,
          words: [{ level: 'token', start: 0.1, end: 0.7, text: line.text }],
        },
      },
    ],
    offset: 45,
    frames: 75,
  });
  assert.ok(!unrelated.checks.includes('cuts'));
  const caption = {
    ...line,
    word_timing: { start: 0, end: 4, words: [{ level: 'token', start: 2.04, end: 2.2, text: line.text }] },
  };
  const cut = inspect({ captions: [caption], fps: 24, frames: 50, delivery: { ...portrait, end: 62 } });
  assert.deepEqual(ranges(cut, 'cut_speech'), []);
});

test('无依据不列检查，非法时间参数不产生越界信号，密集问题数有界', () => {
  assert.deepEqual(inspect(), { checks: [], issues: [] });
  for (const invalid of [
    { fps: 29 },
    { frames: 0 },
    { frames: 864001 },
    { offset: -1 },
    { sourceTotal: Infinity },
  ]) {
    assert.deepEqual(inspect({ ...invalid, captions: [line] }), { checks: [], issues: [] });
  }
  const captions = Array.from({ length: 100 }, (_, index) => ({ ...line, start: index, end: index + 0.8 }));
  const result = inspect({ captions, sourceTotal: 3000, frames: 3000, levels: Array(3000).fill(0) });
  assert.ok(result.issues.length > 0 && result.issues.length <= 40);
});

test('多语质检仅检查实际烧录的语言轨，不把不同语言正常叠放报作重叠', () => {
  const conflict = [
    { id: 'a', start: 0, end: 3, text: 'Hello' },
    { id: 'b', start: 2, end: 4, text: 'Second' },
  ];
  const english = { id: 'en', language: 'en', label: 'EN', enabled: true, captions: conflict };
  const active = inspect({ caption_tracks: [english], captions: [], caption_primary_enabled: false });
  assert.ok(active.issues.some((issue) => issue.kind === 'caption_overlap'));
  const hidden = inspect({
    caption_tracks: [{ ...english, enabled: false }],
    caption_primary_enabled: false,
    captions: conflict,
  });
  assert.ok(!hidden.checks.includes('captions'));
  const stacked = inspect({ captions: [line], caption_tracks: [{ ...english, captions: [conflict[0]] }] });
  assert.ok(!stacked.issues.some((issue) => issue.kind === 'caption_overlap'));
});

test('横转竖时标出落在取景框外的图文时间段，隐藏图文不产生裁切疑点', () => {
  const graphic = {
    id: 'price',
    kind: 'text',
    text: '私有片段',
    x: 10,
    y: 12,
    width: 14,
    height: 6,
    opacity: 100,
    start: 25,
    duration: 50,
  };
  const result = inspect({ delivery: portrait, graphics: [graphic], clips: [] });
  assert.ok(
    result.issues.some((row) => row.kind === 'crop_risk' && row.startFrame === 25 && row.endFrame === 75)
  );
  for (const layer of [
    { ...graphic, disabled: true },
    { ...graphic, x: 50 },
  ]) {
    const safe = inspect({ delivery: portrait, graphics: [layer], clips: [] });
    assert.equal(safe.issues.filter((issue) => issue.kind === 'crop_risk').length, 0);
  }
});
