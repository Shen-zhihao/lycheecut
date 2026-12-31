// 用固定、可区分的图文向量核对选镜时码与候选，不触碰本机工程或模型。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyTimeline, timelineFrames } from '../../packages/editor-core/src/timeline.ts';
import { transcriptSource } from '../../packages/editor-core/src/multitrack.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { readStoryOptions, planStory } from '../../packages/editor-core/src/storyEdit.ts';

const vector = (axis) =>
  Buffer.from(Float32Array.from({ length: 512 }, (_, index) => Number(index === axis)).buffer).toString(
    'base64'
  );
function scene(assetId, axis, startFrame = 0, endFrame = 90) {
  return {
    assetId,
    startFrame,
    endFrame,
    posterFrame: Math.floor((startFrame + endFrame) / 2),
    labels: ['街道'],
    feature: vector(axis),
  };
}
function fixture(fps = 30) {
  const media = (slot) => ({
    path: '/media/' + slot,
    name: slot,
    kind: 'video',
    duration: 12,
    asset_id: slot,
    has_audio: true,
  });
  const assets = { main: media('main'), city: media('city'), lake: media('lake') };
  const timeline = {
    ...emptyTimeline(fps),
    clips: [
      {
        id: 'host',
        track: 'v1',
        start: 0,
        in: fps,
        asset: 'main',
        duration: fps * 8,
        fade_in: 0,
        fade_out: 0,
        volume_db: -4,
      },
    ],
  };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const editing = normalizeEditing({
    captions: [
      { id: 'one', start: 1, end: 3, text: '湖边' },
      { id: 'two', start: 4, end: 6, text: '城市' },
    ],
  });
  return { timeline, editing, assets, subtitles: true };
}
const analysis = {
  embed: async (texts) => texts.map((text) => vector({ 湖边: 1, 城市: 2 }[text] ?? 3)),
  reframe: async () => assert.fail('未要求重构不能调用模型'),
};
const sceneList = [scene('city', 2, 90, 180), scene('lake', 1, 30, 150), scene('lake', 1, 150, 240)];

test('请求不能注入路径、伪造选镜、混用模式或任意放大取景范围', () => {
  for (const value of [
    { mode: 'broll', assetId: 'fake' },
    { mode: 'finish' },
    { mode: 'finish', query: '湖边' },
    { mode: 'highlights', order: 'random' },
    { mode: 'broll', targetSeconds: 15 },
    { mode: 'finish', style: 'clean', pace: 'fast' },
    { mode: 'highlights', shotSeconds: 1.2 },
    { mode: 'highlights', query: ' ' },
    { mode: 'finish', audio: 'auto', path: 'x' },
    { mode: 'highlights', targetSeconds: 601 },
    { mode: 'finish', ratio: '2:1' },
    { mode: 'highlights', title: 'a\nb' },
  ])
    assert.throws(() => readStoryOptions(value));
  assert.deepEqual(readStoryOptions({ mode: 'highlights', query: '湖边', targetSeconds: 30 }), {
    mode: 'highlights',
    query: '湖边',
    targetSeconds: 30,
  });
});
test('逐句选镜按原片范围居中，静音叠放，不改主轨原声、字幕和原稿', async (t) => {
  const source = fixture(),
    before = structuredClone(source);
  const plan = await planStory(source, { mode: 'broll' }, sceneList, analysis, t.signal);
  assert.deepEqual(plan.shots, [
    { assetId: 'lake', startFrame: 60, endFrame: 120, timelineFrame: 30, reason: 'caption' },
    { assetId: 'city', startFrame: 105, endFrame: 165, timelineFrame: 120, reason: 'caption' },
  ]);
  assert.deepEqual(
    plan.timeline.clips.slice(1).map((c) => [c.asset, c.start, c.in, c.duration, c.audioMuted]),
    [
      ['lake', 30, 60, 60, true],
      ['city', 120, 105, 60, true],
    ]
  );
  assert.deepEqual(plan.timeline.clips[0], before.timeline.clips[0]);
  assert.deepEqual(plan.editing, before.editing);
  assert.deepEqual(source, before);
});
test('画面弱匹配、同一时段原片自叠和失效文稿均不会生成错误空镜', async (t) => {
  const source = fixture();
  await assert.rejects(
    planStory(source, { mode: 'broll', query: '沙漠' }, sceneList, analysis, t.signal),
    /匹配/
  );
  await assert.rejects(
    planStory(source, { mode: 'broll' }, [scene('main', 1, 60, 120)], analysis, t.signal),
    /匹配/
  );
  source.timeline.transcriptSource = 'expired';
  await assert.rejects(planStory(source, { mode: 'broll' }, sceneList, analysis, t.signal), /字幕|文稿/);
});
test('主题高光只取匹配区间，跨素材去重，目标不足时不复制填时长', async (t) => {
  const source = fixture();
  source.editing = normalizeEditing();
  const before = structuredClone(source);
  const plan = await planStory(
    source,
    { mode: 'highlights', query: '湖边', targetSeconds: 9, shotSeconds: 2 },
    [...sceneList, scene('main', 1)],
    analysis,
    t.signal
  );
  assert.deepEqual(plan.shots, [
    { assetId: 'lake', startFrame: 60, endFrame: 120, timelineFrame: 0, reason: 'query' },
  ]);
  assert.equal(timelineFrames(plan.timeline), 60);
  assert.deepEqual(source, before);
  await assert.rejects(
    planStory(source, { mode: 'highlights', query: '沙漠' }, sceneList, analysis, t.signal),
    /匹配/
  );
});
test('单纯素材库也能剪高光，非 30 fps 按工程时基限制总时长，保留来源顺序', async (t) => {
  const source = fixture(25);
  source.timeline.clips = [];
  source.editing = normalizeEditing();
  const plan = await planStory(
    source,
    { mode: 'highlights', targetSeconds: 5, shotSeconds: 3, order: 'source' },
    sceneList,
    analysis,
    t.signal
  );
  assert.equal(timelineFrames(plan.timeline), 125);
  assert.deepEqual(
    plan.timeline.clips.map((c) => [c.asset, c.start, c.duration]),
    [
      ['city', 0, 75],
      ['lake', 75, 50],
    ]
  );
  assert.ok(!JSON.stringify(plan.shots).includes('feature'));
});
test('高光切点不拦腰截断一句话，词级时码随新片段投影，保留原始增益', async (t) => {
  const source = fixture();
  const caption = source.editing.captions[1];
  caption.word_timing = { start: 4, end: 6, words: [{ text: '城市', start: 4.1, end: 5.8, level: 'token' }] };
  const plan = await planStory(
    source,
    { mode: 'highlights', query: '城市', targetSeconds: 2 },
    [scene('main', 2, 150, 210)],
    analysis,
    t.signal
  );
  assert.equal(plan.timeline.clips[0].volume_db, -4);
  assert.equal(plan.timeline.clips[0].in, 150);
  assert.equal(plan.editing.captions.length, 1);
  assert.equal(plan.editing.captions[0].text, '城市');
  assert.equal(plan.editing.captions[0].start, 0);
  assert.ok(Math.abs(plan.editing.captions[0].word_timing.words[0].start - 0.1) < 1e-7);
  assert.equal(plan.timeline.transcriptSource, transcriptSource(plan.timeline, source.assets));
  await assert.rejects(
    planStory(
      source,
      { mode: 'highlights', query: '城市', targetSeconds: 1 },
      [scene('main', 2, 150, 210)],
      analysis,
      t.signal
    ),
    /匹配|完整/
  );
});
test('高光拒绝覆盖复杂工程、锁轨、失效素材和未授权源帧', async (t) => {
  for (const change of [
    (s) => (s.timeline.tracks[1].locked = true),
    (s) => (s.timeline.clips[0].effects = { reverse: true }),
    (s) => (s.timeline.clips[0].groupId = 'g'),
    (s) => (s.timeline.graphics = [{ id: 'old' }]),
    (s) => (s.assets.city.missing = true),
  ]) {
    const source = fixture();
    change(source);
    await assert.rejects(planStory(source, { mode: 'highlights' }, sceneList, analysis, t.signal));
  }
  await assert.rejects(
    planStory(fixture(), { mode: 'highlights' }, [scene('city', 1, 310, 391)], analysis, t.signal)
  );
});
test('组合候选用已剪好的片段分析构图，取消后不发布部分结果', async () => {
  const source = fixture();
  source.editing = normalizeEditing();
  const controller = new AbortController();
  const requests = [];
  const tasks = {
    ...analysis,
    reframe: async (clips) => {
      requests.push(clips.map((c) => c.duration));
      controller.abort();
      return [];
    },
  };
  await assert.rejects(
    planStory(
      source,
      { mode: 'highlights', targetSeconds: 2, ratio: '9:16' },
      sceneList,
      tasks,
      controller.signal
    ),
    { name: 'AbortError' }
  );
  assert.deepEqual(requests, [[60]]);
  assert.equal(source.timeline.clips[0].duration, 240);
});

test('无界面工作进程从仅入库工程建片，回执包含临时编号和合法区间，拒绝错误映射', async (t) => {
  const { execute } = await import('../../packages/renderer/headlessEdit.cjs');
  const source = {
    ...fixture(),
    slots: { 'shot-0': 'lake' },
    index: [scene('shot-0', 1, 99, 189)],
    timeline: emptyTimeline(),
    editing: normalizeEditing(),
  };
  const input = {
    action: 'preview_story_edit',
    source,
    args: { mode: 'highlights', targetSeconds: 2, title: '树林' },
  };
  const output = await execute(input, t.signal);
  assert.equal(output.frames, 60);
  assert.equal(output.sourceFrames, 60);
  assert.equal(output.timeline.clips[0].asset, 'lake');
  assert.deepEqual(output.shots, [
    {
      assetId: 'shot-0',
      startFrame: 114,
      endFrame: 174,
      timelineFrame: 0,
      outputFrame: 0,
      reason: 'diversity',
    },
  ]);
  assert.equal(output.timeline.graphics[0].text, '树林');
  assert.equal(source.timeline.clips.length, 0);
  await assert.rejects(execute({ ...input, source: { ...source, slots: {} } }, t.signal), /snapshot_stale/);
  await assert.rejects(
    execute({ ...input, args: { ...input.args, outputPath: '/x' } }, t.signal),
    /invalid_input/
  );
});

test('取自已有片段的空镜保留遮挡与局部关键帧，新增轨始终静音，异画幅空镜铺满画布', async (t) => {
  const source = fixture();
  const clip = {
    ...source.timeline.clips[0],
    id: 'cutaway',
    asset: 'lake',
    start: 240,
    in: 30,
    duration: 120,
    effects: {
      regionMask: {
        points: [
          { x: 20, y: 20 },
          { x: 80, y: 20 },
          { x: 20, y: 80 },
        ],
        feather: 0,
        mode: 'blur',
        inverted: false,
      },
    },
  };
  source.timeline.clips.push(clip);
  source.timeline.transcriptSource = transcriptSource(source.timeline, source.assets);
  const plan = await planStory(source, { mode: 'broll' }, sceneList, analysis, t.signal);
  const [first, second] = plan.timeline.clips.slice(-2);
  assert.ok(first.audioMuted);
  assert.deepEqual(first.effects.regionMask, clip.effects.regionMask);
  assert.equal(second.effects.fit, 'cover');
  const ambiguous = structuredClone(source);
  ambiguous.timeline.clips.push({ ...clip, id: 'second-copy', start: 360, effects: undefined });
  ambiguous.timeline.transcriptSource = transcriptSource(ambiguous.timeline, ambiguous.assets);
  await assert.rejects(
    planStory(ambiguous, { mode: 'broll', query: '湖边' }, [sceneList[1]], analysis, t.signal),
    /匹配/
  );
});
test('高光不把独立旁白、用途不明或锁定的录音误作配乐裁短', async (t) => {
  for (const [name, syncLocked] of [
    ['旁白', false],
    ['录音', false],
    ['轨道', false],
    ['配乐', true],
    ['配乐', false],
  ]) {
    const source = fixture();
    source.timeline.tracks[0].syncLocked = syncLocked;
    source.timeline.tracks[0].name = name;
    source.assets.track = { kind: 'audio', name: 'track.wav', duration: 10, path: 'track.wav' };
    source.timeline.clips.push({
      ...source.timeline.clips[0],
      id: 'sound',
      track: 'a1',
      asset: 'track',
      in: 0,
    });
    const promise = planStory(
      source,
      { mode: 'highlights', targetSeconds: 3 },
      sceneList,
      analysis,
      t.signal
    );
    if (name === '配乐' && !syncLocked) assert.equal((await promise).timeline.clips.at(-1).duration, 90);
    else await assert.rejects(promise, /配乐|音轨|同步/);
  }
});
test('高光吸附完整字幕后仍包含代表帧，无法兼顾时不伪造命中', async (t) => {
  const input = fixture();
  input.editing = normalizeEditing({ captions: [{ start: 2.6, end: 4.6, text: '完整表达' }] });
  const scenes = [{ ...scene('main', 1, 30, 200), posterFrame: 118 }];
  const plan = await planStory(input, { mode: 'highlights', targetSeconds: 2 }, scenes, analysis, t.signal);
  assert.deepEqual([plan.shots[0].startFrame, plan.shots[0].endFrame], [108, 168]);
  assert.equal(plan.editing.captions[0].text, '完整表达');
  await assert.rejects(
    planStory(input, { mode: 'highlights', targetSeconds: 1 }, scenes, analysis, t.signal),
    /匹配|完整/
  );
});
test('负号、小数点、百分号和被隐藏的翻译不能误删不同的高光镜头', async (t) => {
  for (const pair of [
    ['增长-15%', '增长15%'],
    ['增长1.5%', '增长15%'],
    ['增长15', '增长15%'],
  ]) {
    const input = fixture();
    input.editing.captions.forEach((line, i) => (line.text = pair[i]));
    input.editing.caption_tracks = [
      {
        id: 't',
        language: 'en',
        label: 'English',
        enabled: false,
        captions: input.editing.captions.map((item) => ({ ...item, text: 'Same' })),
      },
    ];
    const plan = await planStory(
      input,
      { mode: 'highlights', targetSeconds: 4, shotSeconds: 2 },
      [scene('main', 1, 60, 120), scene('main', 2, 150, 210)],
      analysis,
      t.signal
    );
    assert.deepEqual(
      plan.editing.captions.map((line) => line.text),
      pair
    );
  }
});
test('在自己的静态图片上不能再次叠加同源静图', async (t) => {
  const input = fixture();
  input.assets.main.kind = 'image';
  input.timeline.clips[0].in = 0;
  input.timeline.transcriptSource = transcriptSource(input.timeline, input.assets);
  await assert.rejects(
    planStory(input, { mode: 'broll', query: '湖边' }, [scene('main', 1, 0, 60)], analysis, t.signal),
    /匹配/
  );
});

test('去掉部分镜头重新预演从原片重新组接，次序、字幕和音量测量使用新组合', async (t) => {
  const source = fixture();
  const timeline = source.timeline;
  const scenes = [scene('main', 1, 60, 120), scene('main', 2, 150, 210), scene('city', 3, 120, 180)];
  const options = { mode: 'highlights', shotSeconds: 2, targetSeconds: 6, order: 'source' };
  const first = await planStory(source, options, scenes, analysis, t.signal);
  assert.equal(first.shots.length, 3);
  const next = await planStory(source, options, scenes, analysis, t.signal, [2, 0]);
  assert.deepEqual(
    next.shots.map((row) => [row.assetId, row.timelineFrame]),
    [
      ['city', 0],
      ['main', 60],
    ]
  );
  assert.deepEqual(
    next.editing.captions.map((line) => [line.text, line.start, line.end]),
    [['湖边', 2, 4]]
  );
  assert.deepEqual(
    timeline.clips.map((c) => c.duration),
    [240]
  );
  for (const invalid of [[], [1, 1], [0, 3], [-1]])
    await assert.rejects(planStory(source, options, scenes, analysis, t.signal, invalid));
});
test('空镜取消部分选镜不移动其他台词或改变原声', async (t) => {
  const source = fixture();
  const plan = await planStory(source, { mode: 'broll' }, sceneList, analysis, t.signal, [1]);
  assert.deepEqual(
    plan.shots.map((row) => row.timelineFrame),
    [120]
  );
  assert.equal(plan.timeline.clips.length, 2);
  assert.deepEqual(plan.editing, source.editing);
  assert.equal(plan.timeline.clips[0].audioMuted, undefined);
});

test('重复源区间即使代表帧唯一也不能跨入另一副本的遮挡位置', async (t) => {
  const source = fixture();
  const main = source.timeline.clips[0];
  main.duration = 120;
  source.timeline.clips.push({
    ...main,
    id: 'protected',
    in: 100,
    start: 120,
    effects: {
      regionMask: {
        points: [
          { x: 5, y: 10 },
          { x: 95, y: 10 },
          { x: 65, y: 45 },
        ],
        mode: 'blur',
        inverted: false,
        feather: 0,
      },
    },
  });
  source.editing = normalizeEditing();
  await assert.rejects(
    planStory(source, { mode: 'highlights' }, [scene('main', 1, 60, 120)], analysis, t.signal),
    /匹配/
  );
});
test('同名配乐中的人声音轨和英文非配乐词不裁短', async (t) => {
  for (const [name, flag] of [
    ['配乐 人声.wav', {}],
    ['配乐 dialogue.wav', {}],
    ['musicless.wav', {}],
    ['music.wav', { effects: { voice: true } }],
    ['配乐.wav', { stem: 'voice' }],
  ]) {
    const source = fixture();
    source.assets.audio = { kind: 'audio', name, path: 'a.wav', duration: 10 };
    source.timeline.clips.push({
      ...source.timeline.clips[0],
      id: 'other',
      asset: 'audio',
      track: 'a1',
      in: 0,
      ...flag,
    });
    await assert.rejects(
      planStory(source, { mode: 'highlights' }, sceneList, analysis, t.signal),
      /配乐|同步/
    );
  }
});

test('无界面区分未满足剪辑条件、过期字幕和无匹配', async (t) => {
  const { execute } = await import('../../packages/renderer/headlessEdit.cjs');
  const input = { ...fixture(), slots: { 'shot-0': 'lake' }, index: [scene('shot-0', 1, 99, 189)] };
  const run = (source) =>
    execute(
      { action: 'preview_story_edit', source, args: { mode: 'highlights', targetSeconds: 2 } },
      t.signal
    );
  const locked = structuredClone(input);
  locked.timeline.tracks.find((track) => track.id === 'v1').locked = true;
  await assert.rejects(run(locked), { message: 'not_ready' });
  const stale = structuredClone(input);
  stale.timeline.transcriptSource = 'stale';
  await assert.rejects(run(stale), { message: 'snapshot_stale' });
  const short = { ...input, index: [scene('shot-0', 1, 99, 101)] };
  await assert.rejects(run(short), { message: 'no_changes' });
});

test('文稿配空镜可借用本轮已核实的转写，不把转写写成字幕或带进候选', async (t) => {
  const source = fixture();
  const { captions } = source.editing;
  source.editing = normalizeEditing();
  source.subtitles = false;
  source.speech = { captions, unverified: [] };
  const result = await planStory(source, { mode: 'broll' }, sceneList, analysis, t.signal);
  assert.deepEqual(
    result.shots.map((shot) => [shot.reason, shot.assetId, shot.timelineFrame]),
    [
      ['caption', 'lake', 30],
      ['caption', 'city', 120],
    ]
  );
  assert.equal(result.subtitles, false);
  assert.deepEqual(result.editing.captions, []);
  assert.ok(!('speech' in result));
  source.speech.unverified = [{ start: 0, end: 90, reason: 'alignment_unchecked' }];
  await assert.rejects(planStory(source, { mode: 'broll' }, sceneList, analysis, t.signal), /转写|字幕/);
  source.speech = { captions, unverified: [], fps: 24 };
  await assert.rejects(planStory(source, { mode: 'broll' }, sceneList, analysis, t.signal), /转写|字幕/);
  source.editing = normalizeEditing({ captions: [captions[0]] });
  assert.deepEqual(
    (await planStory(source, { mode: 'broll' }, sceneList, analysis, t.signal)).shots.map(
      (shot) => shot.assetId
    ),
    ['lake']
  );
});
