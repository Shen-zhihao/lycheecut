// 质检修复只生成候选副本，不直接改动当前时间线。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('@/packages/'))
      return next(new URL('../../' + name.slice(2), import.meta.url).href, context);
    if (!name.startsWith('@/')) return next(name, context);
    const base = '../src/' + name.slice(2);
    const file = new URL(base + '.ts', import.meta.url);
    return next(existsSync(file) ? file.href : new URL(base + '/index.ts', import.meta.url).href, context);
  },
});
const { contextSignals } = await import('@/packages/renderer/qualityContext.cjs');
const [{ createQualityRepair }, { emptyTimeline }, { createTimeMap }, { normalizeEditing }] =
  await Promise.all([
    import('@/pages/smartEdit/lib/qualityRepair'),
    import('@/domain/timeline'),
    import('@/pages/smartEdit/lib/timelineInteraction/runtime'),
    import('@/packages/renderer/runtime/editing.js'),
  ]).finally(() => hooks.deregister());

const maskIssue = { kind: 'music_mask', startFrame: 30, endFrame: 45, severity: 'review' };
const peakIssue = { kind: 'audio_peak', startFrame: 30, endFrame: 40, severity: 'warning' };

function fixture(automation) {
  const timeline = emptyTimeline();
  timeline.master = { gainDb: 0 };
  timeline.tracks.push({ id: 'music', name: '配乐', kind: 'audio', muted: false, hidden: false });
  timeline.clips.push({
    id: 'voice',
    asset: 'main',
    track: 'v1',
    start: 0,
    in: 0,
    duration: 300,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  });
  timeline.clips.push({
    id: 'bed',
    asset: 'music',
    track: 'music',
    start: 0,
    in: 0,
    duration: 300,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  });
  const editing = normalizeEditing({
    automation,
    captions: [
      { id: 'a', start: 0, end: 1.2, text: '第一句' },
      { id: 'b', start: 1, end: 2, text: '第二句' },
    ],
  });
  return {
    timeline,
    editing,
    assets: {
      main: { kind: 'video', name: '主画面.mp4', has_audio: true },
      music: { kind: 'audio', name: '配乐.wav' },
      take: { kind: 'audio', name: '旁白 10-30-00.wav' },
    },
    subtitles: true,
    sourceDuration: 10,
    timeMap: createTimeMap(editing.automation, 10),
  };
}

function detectedMask(app) {
  const { issues } = contextSignals({
    job: app,
    fps: 30,
    frames: Math.round(app.timeMap.duration * 30),
    sourceTotal: 300,
  });
  const mask = issues.find((issue) => issue.kind === 'music_mask');
  assert.ok(mask, '该时间线应实际触发配乐遮挡疑点');
  return mask;
}

test('音频峰值和配乐遮挡生成独立候选，原时间线保持不变', () => {
  const app = fixture();
  const peak = createQualityRepair(app, peakIssue);
  assert.equal(peak?.plan?.timeline.master?.gainDb, -3);
  const mask = createQualityRepair(app, {
    kind: 'music_mask',
    startFrame: 30,
    endFrame: 40,
    severity: 'review',
  });
  assert.equal(mask?.plan?.timeline.clips.find((clip) => clip.id === 'bed')?.volume_db, -3);
  assert.equal(app.timeline.master?.gainDb, 0);
  assert.equal(app.timeline.clips.find((clip) => clip.id === 'bed')?.volume_db, 0);
  assert.equal(peak?.mode, 'quality');
});

test('拆分主轨对白与配乐同时发声时只调配乐，剪辑关联和原工程不变', () => {
  const app = fixture();
  const { clips } = app.timeline;
  const [video, bed] = clips;
  clips.push({ ...video, id: 'dialogue', track: 'a1', detachedFrom: video.id, splitLinked: true });
  video.audioDetached = true;
  const before = structuredClone(app.timeline);
  const result = createQualityRepair(app, detectedMask(app));
  assert.deepEqual(result?.plan.timeline.clips, [video, { ...bed, volume_db: -3 }, clips[2]]);
  assert.deepEqual(app.timeline, before);
  assert.match(result.changes[0].label, /整个配乐片段|配乐片段全段/);
});

test('同源分离声部能明确区分背景声和人声，仅降低背景声并保留配对', () => {
  const app = fixture();
  const [video, bed] = app.timeline.clips;
  video.audioDetached = true;
  Object.assign(bed, { asset: video.asset, detachedFrom: video.id, stemPair: 'pair', stem: 'background' });
  app.timeline.tracks.at(-1).name = '背景声';
  const voice = { ...bed, id: 'speech', track: 'a1', stem: 'voice' };
  app.timeline.clips.push(voice);
  const result = createQualityRepair(app, detectedMask(app));
  assert.deepEqual(result?.plan.timeline.clips, [video, { ...bed, volume_db: -3 }, voice]);
  assert.match(result.changes[0].label, /整个背景声片段|背景声片段全段/);
});

test('独立录音能触发检测，但即使放在配乐轨也不能把旁白当伴奏', () => {
  const app = fixture();
  app.timeline.clips[1].asset = 'take';
  assert.equal(createQualityRepair(app, detectedMask(app)), undefined);
});

test('默认音频 1 轨上的明确配乐可降低，接受素材名中的描述和编号', () => {
  for (const name of ['配乐.wav', 'BGM 轻快.mp3', '配乐01.wav', 'bgm-02.m4a', '片尾_伴奏.flac']) {
    const app = fixture();
    const [video, bed] = app.timeline.clips;
    Object.assign(bed, { track: 'a1', id: 'clip_02', asset: 'asset_02' });
    app.assets.asset_02 = { kind: 'audio', name };
    const result = createQualityRepair(app, detectedMask(app));
    assert.deepEqual(result?.plan.timeline.clips, [video, { ...bed, volume_db: -3 }], name);
    assert.equal(bed.volume_db, 0);
  }
});

test('轨名或素材名提示录音、旁白或对白时，配乐标记不能覆盖人声证据', () => {
  for (const role of ['录音', '旁白', '对白', '人声', '配音', 'Voiceover', 'Recording', 'Dialogue']) {
    const app = fixture();
    const track = app.timeline.tracks.at(-1);
    track.name = role + ' 1';
    assert.equal(createQualityRepair(app, detectedMask(app)), undefined, track.name);
    track.name = '音频 2';
    app.assets.music.name = 'BGM 轻快_' + role + '.wav';
    assert.equal(createQualityRepair(app, detectedMask(app)), undefined, app.assets.music.name);
  }
});

test('仅有配乐轨名、无关素材和模糊字样不能确认伴奏', () => {
  for (const name of ['脚步声.wav', '现场.wav', '无配乐.wav', '音乐会.wav', 'musicbox.wav', '', undefined]) {
    const app = fixture();
    app.assets.music.name = name;
    assert.equal(createQualityRepair(app, detectedMask(app)), undefined, name);
  }
});

test('多个来源不明的独立音轨、多个同样符合条件的配乐均不猜测目标', () => {
  for (const named of [false, true]) {
    const app = fixture();
    const track = app.timeline.tracks.at(-1);
    if (!named) track.name = '音频 2';
    app.timeline.tracks[0].name = named ? '伴奏' : '音频 1';
    app.assets.second = { kind: 'audio', name: named ? '伴奏.wav' : '现场.wav' };
    app.timeline.clips.push({ ...app.timeline.clips[1], track: 'a1', id: 'other', asset: 'second' });
    assert.equal(createQualityRepair(app, detectedMask(app)), undefined);
  }
});

test('另一轨的音量关键帧也可能触发同一告警，不能把静态配乐当作唯一来源', () => {
  const app = fixture();
  const { clips } = app.timeline;
  const recording = {
    ...clips[1],
    id: 'other',
    track: 'a1',
    asset: 'take',
    volume_db: -50,
    effects: { keyframes: { volume: [{ frame: 0, value: 0 }] } },
  };
  clips.push(recording);
  assert.equal(createQualityRepair(app, detectedMask(app)), undefined);
  recording.effects.disabled = true;
  const result = createQualityRepair(app, detectedMask(app));
  assert.deepEqual(result?.plan.timeline.clips, [clips[0], { ...clips[1], volume_db: -3 }, recording]);
});

test('录音引发的告警不转嫁到过轻、已闪避或处于淡变区的配乐上', () => {
  for (const [clip, track] of [
    [{ volume_db: -7 }, {}],
    [{}, { gainDb: -7 }],
    [{}, { duckUnder: 'v1', duckDb: 7 }],
    [{ effects: { duck: 7 } }, {}],
    [{ fade_in: 60 }, {}],
    [{ effects: { audioOut: 300 } }, {}],
  ]) {
    const app = fixture();
    const bed = app.timeline.clips[1];
    app.timeline.clips.push({ ...bed, track: 'a1', id: 'recording', asset: 'take' });
    Object.assign(bed, clip);
    Object.assign(app.timeline.tracks.at(-1), track);
    assert.equal(createQualityRepair(app, detectedMask(app)), undefined);
  }
});

test('同时独奏的主声与伴奏在检测阈值上仍可修复，静音和未独奏的音轨不动', () => {
  const app = fixture();
  const { tracks, clips } = app.timeline;
  Object.assign(tracks[1], { solo: true, gainDb: -6 });
  Object.assign(tracks[2], { solo: true, gainDb: -6 });
  clips[1].volume_db = -6;
  clips.push({ ...clips[1], track: 'a1', id: 'other', volume_db: 0 });
  const result = createQualityRepair(app, detectedMask(app));
  assert.deepEqual(
    result?.plan.timeline.clips.map((clip) => clip.volume_db),
    [0, -9, 0]
  );
  tracks[2].solo = false;
  assert.equal(createQualityRepair(app, maskIssue), undefined);
  tracks[2].solo = true;
  tracks[1].solo = false;
  assert.equal(createQualityRepair(app, maskIssue), undefined);
});

test('主声不可听或无台词证据时不生成配乐修复', () => {
  for (const patch of [
    { master: { muted: true } },
    { main: { muted: true } },
    { video: { audioDetached: true } },
    { video: { audioMuted: true } },
    { video: { volume_db: -45 } },
    { video: { disabled: true } },
    { video: { duration: 30 } },
    { asset: { has_audio: false } },
    { captions: [] },
    { automation: { version: 1, points: [{ at: 0, speed: 1, gain: 0 }] } },
  ]) {
    const app = fixture(patch.automation);
    Object.assign(app.timeline.master, patch.master);
    Object.assign(app.timeline.tracks[1], patch.main);
    Object.assign(app.timeline.clips[0], patch.video);
    Object.assign(app.assets.main, patch.asset);
    if (patch.captions) app.editing.captions = patch.captions;
    assert.equal(createQualityRepair(app, maskIssue), undefined, JSON.stringify(patch));
  }
});

test('保留锁定、静音、分离、对白增强和音量关键帧，不能只改被覆盖的基础增益', () => {
  for (const patch of [
    { track: { locked: true } },
    { track: { muted: true } },
    { clip: { audioMuted: true } },
    { clip: { disabled: true } },
    { clip: { audioDetached: true } },
    { clip: { detachedFrom: 'gone' } },
    { clip: { detachedFrom: 'gone', stem: 'background' } },
    { clip: { stem: 'voice' } },
    { clip: { effects: { voice: true } } },
    { clip: { effects: { keyframes: { volume: [{ frame: 0, value: 0 }] } } } },
    { asset: { missing: true } },
    { asset: { has_audio: false } },
    { asset: { kind: 'image' } },
  ]) {
    const app = fixture();
    Object.assign(app.timeline.tracks[2], patch.track);
    Object.assign(app.timeline.clips[1], patch.clip);
    Object.assign(app.assets.music, patch.asset);
    assert.equal(createQualityRepair(app, maskIssue), undefined, JSON.stringify(patch));
  }
});

test('两倍速下只换算一次工程输出帧，跳过恰好贴住左右边界的片段', () => {
  const app = fixture({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] });
  app.editing.captions = [{ id: 'line', start: 2, end: 4, text: '台词' }];
  const bed = app.timeline.clips[1];
  Object.assign(bed, { start: 60, duration: 60 });
  app.timeline.clips.push({ ...bed, id: 'previous', start: 0 }, { ...bed, id: 'next', start: 120 });
  const issue = detectedMask(app);
  assert.deepEqual([issue.startFrame, issue.endFrame], [30, 60]);
  const result = createQualityRepair(app, issue);
  assert.equal(result?.changes[0].frame, 30);
  assert.deepEqual(
    result?.plan.timeline.clips.map((clip) => clip.volume_db),
    [0, -3, 0, 0]
  );
  assert.equal(createQualityRepair(app, { ...issue, endFrame: 30 }), undefined);
});

test('无效的片段、轨道和主混音增益不能进入修复候选', () => {
  for (const gain of [NaN, Infinity, -Infinity, -61, 13, '0', null]) {
    const app = fixture();
    app.timeline.master.gainDb = gain;
    assert.equal(createQualityRepair(app, peakIssue), undefined);
    assert.equal(createQualityRepair(app, maskIssue), undefined);
    app.timeline.master.gainDb = 0;
    app.timeline.tracks[2].gainDb = gain;
    assert.equal(createQualityRepair(app, maskIssue), undefined);
    delete app.timeline.tracks[2].gainDb;
    app.timeline.clips[1].volume_db = gain;
    assert.equal(createQualityRepair(app, maskIssue), undefined);
  }
});

test('峰值调整说明影响全片，接近下限时不夸大降幅或覆盖其他混音设置', () => {
  const app = fixture();
  app.timeline.master = { limiterDb: -2 };
  const normal = createQualityRepair(app, peakIssue);
  assert.deepEqual(normal?.plan.timeline.master, { gainDb: -3, limiterDb: -2 });
  assert.match(normal.changes[0].label, /全片/);
  app.timeline.master.gainDb = -59;
  const limit = createQualityRepair(app, peakIssue);
  assert.equal(limit?.plan.timeline.master.gainDb, -60);
  assert.doesNotMatch(limit.changes[0].label, /3\s*dB/);
  app.timeline.master.muted = true;
  assert.equal(createQualityRepair(app, peakIssue), undefined);
});

test('字幕重叠只收短前句，字幕越界建议移动样式', () => {
  const app = fixture();
  const overlap = createQualityRepair(app, {
    kind: 'caption_overlap',
    startFrame: 30,
    endFrame: 45,
    severity: 'review',
  });
  assert.equal(overlap?.plan?.editing.captions[0].end, 1);
  assert.equal(app.editing.captions[0].end, 1.2);
  const bounded = fixture();
  bounded.editing.caption_style.x = 3;
  bounded.editing.caption_style.font_size = 96;
  const result = createQualityRepair(bounded, {
    kind: 'caption_bounds',
    startFrame: 0,
    endFrame: 30,
    severity: 'warning',
  });
  assert.equal(result?.plan?.editing.caption_style.x, 10);
  assert.equal(result?.plan?.editing.caption_style.font_size, 72);
  assert.match(result.changes[0].label, /全局字幕样式|全片字幕/);
  assert.equal(bounded.editing.caption_style.x, 3);
});

test('只修复实际相交的重叠区，保留有效逐词时码，跳过需要截词的字幕', () => {
  const app = fixture();
  const [first, second] = app.editing.captions;
  second.end = 4;
  app.editing.captions.push({ id: 'third', start: 3, end: 5, text: '第三句' });
  first.word_timing = {
    start: 0,
    end: 1.2,
    words: [{ level: 'token', start: 0, end: 1, text: first.text }],
  };
  const issue = { ...maskIssue, kind: 'caption_overlap', endFrame: 36 };
  const result = createQualityRepair(app, issue);
  const captions = result?.plan.editing.captions;
  assert.deepEqual(
    captions.map((caption) => caption.end),
    [1, 4, 5]
  );
  assert.deepEqual(normalizeEditing({ captions }).captions[0].word_timing, { ...first.word_timing, end: 1 });
  assert.equal(first.word_timing.end, 1.2);
  assert.equal(createQualityRepair(app, { ...issue, startFrame: 0, endFrame: 30 }), undefined);
  first.word_timing.words[0].end = 1.1;
  assert.equal(createQualityRepair(app, issue), undefined);
});

test('没有安全调整时返回空候选', () => {
  const app = fixture();
  app.timeline.master = { gainDb: -60 };
  assert.equal(
    createQualityRepair(app, { kind: 'audio_peak', startFrame: 0, endFrame: 1, severity: 'warning' }),
    undefined
  );
});
