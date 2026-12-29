// 用内存素材验证变速片段的源时间、语音归属和预览取样范围。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import {
  alignTranscript,
  clipTimeProjection,
  sourceRanges,
  speechWindow,
  transcriptSource,
} from '../src/domain/multitrack/index.ts';
import { projectSpeech, readSpeech, speechSources } from '../src/domain/timelineSpeech/index.ts';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { projectMediaWindow, timelineRows } from '../src/pages/smartEdit/lib/timelineRows/index.ts';
import { clipClock } from '../../packages/renderer/clipClock.cjs';

const assets = {
  main: { asset_id: 'movie', kind: 'video', name: '原片', path: '/fixture', duration: 12, has_audio: true },
};
const clip = {
  id: 'one',
  asset: 'main',
  track: 'v1',
  start: 30,
  in: 60,
  duration: 60,
  sourceDuration: 120,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
const timeline = { ...emptyTimeline(), clips: [clip] };
const lines = [
  { start: 1, end: 2, text: '之前' },
  { start: 2, end: 3, text: '开头' },
  { start: 4, end: 5, text: '中间' },
  { start: 5, end: 6, text: '结尾' },
  { start: 6, end: 7, text: '之后' },
];
const sources = new Map([
  [
    'movie',
    readSpeech({
      captions: lines,
      words: lines.map((line) => ({ ...line, level: 'token' })),
      silence: [
        { start: 3, end: 4 },
        { start: 6, end: 7 },
      ],
      reviewRanges: [{ start: 4.4, end: 4.8 }],
    }),
  ],
]);
const times = (items) => items.map(({ text, start, end }) => [text, start, end]);

test('两倍速主轨只使用素材 2～6 秒，字幕、词、静音和待核对帧同步压缩', () => {
  const result = projectSpeech(timeline, assets, sources);
  const expected = [
    ['开头', 1, 1.5],
    ['中间', 2, 2.5],
    ['结尾', 2.5, 3],
  ];
  assert.deepEqual(times(result.captions), expected);
  assert.deepEqual(times(result.words), expected);
  assert.deepEqual(times(alignTranscript(sources.get('movie').captions, [clip])), expected);
  assert.deepEqual(result.silence, [{ start: 1.5, end: 2 }]);
  assert.deepEqual(result.unverified, [{ clipId: 'one', start: 66, end: 72, reason: 'alignment_unchecked' }]);
  assert.deepEqual(
    result.words.map((word) => [word.sourceStart, word.sourceEnd]),
    [
      [2, 3],
      [4, 5],
      [5, 6],
    ]
  );
});

test('半速分离原声按实际发声片段投影，不能取到素材出点后的台词和静音', () => {
  const input = {
    ...timeline,
    clips: [
      { ...clip, audioDetached: true },
      {
        ...clip,
        id: 'voice',
        detachedFrom: 'one',
        track: 'a1',
        start: 90,
        duration: 120,
        sourceDuration: 60,
      },
    ],
  };
  const result = projectSpeech(input, assets, sources);
  assert.deepEqual(times(result.captions), [['开头', 3, 5]]);
  assert.deepEqual(times(result.words), [['开头', 3, 5]]);
  assert.deepEqual(result.silence, [{ start: 5, end: 7 }]);
  assert.deepEqual(result.unverified, []);
});

test('只合并源和时间线都连续且同速的片段，等价分割保留字幕核对，变速使其失效', () => {
  const second = { ...clip, id: 'two', start: 90, in: 180, sourceDuration: 60, duration: 30 };
  const joined = { ...clip, duration: 90, sourceDuration: 180 };
  assert.deepEqual(sourceRanges([second, clip]), [joined]);
  assert.equal(sourceRanges([clip, { ...second, in: 120 }]).length, 2);
  assert.equal(sourceRanges([clip, { ...second, duration: 60 }]).length, 2);
  assert.equal(
    transcriptSource({ ...timeline, clips: [clip, second] }, assets),
    transcriptSource({ ...timeline, clips: [joined] }, assets)
  );
  const normal = { ...timeline, clips: [{ ...clip, sourceDuration: 60 }] };
  assert.equal(transcriptSource(normal, assets), JSON.stringify([['movie', 30, 60, 60]]));
  assert.notEqual(transcriptSource(timeline, assets), transcriptSource(normal, assets));
  assert.equal(clip.duration, 60);
});

test('叠化的奇数帧在轨道上分半后反算实际素材边界，静音跳过完整叠化段', () => {
  const left = { ...clip, start: 0, in: 0, duration: 75, sourceDuration: 150 };
  const right = { ...clip, id: 'two', start: 60, in: 30, fade_in: 15, sourceDuration: 30 };
  const lane = [left, right];
  const first = speechWindow(left, 0, lane);
  const last = speechWindow(right, 1, lane);
  assert.deepEqual(
    [first.end, first.range.sourceDuration, last.start, last.range.in, last.range.sourceDuration],
    [68, 136, 68, 34, 26]
  );
  const sample = new Map([
    [
      'movie',
      readSpeech({
        captions: [{ start: 0, end: 6, text: '甲乙丙丁' }],
        words: [0.2, 1.3, 2.4, 4.7].map((start, index) => ({
          text: '甲乙丙丁'[index],
          start,
          end: start + 0.1,
          level: 'token',
        })),
        silence: [{ start: 0, end: 6 }],
      }),
    ],
  ]);
  const result = projectSpeech({ ...timeline, clips: lane }, assets, sample);
  assert.equal(result.captions[0].end, 68 / 30);
  assert.equal(result.captions[1].start, 68 / 30);
  assert.deepEqual(result.silence, [
    { start: 0, end: 2 },
    { start: 2.5, end: 4 },
  ]);
});

test('常速变速叠加片内曲线时，词与字幕共用归一化后的片内时钟', () => {
  const ramp = { ...clip, effects: { ramp: 'fastMiddle' } };
  const result = projectSpeech({ ...timeline, clips: [ramp] }, assets, sources);
  const expected = 1.5 + 0.52 / Math.PI;
  assert.ok(Math.abs(result.words[0].end - expected) < 1e-9);
  assert.equal(result.words[0].end, result.captions[0].end);
  assert.equal(result.captions.at(-1).end, 3);
});

test('缩略图和联动波形按全局曲线反算可见区，再映射到片段素材，短切点不扩到半秒', () => {
  const map = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] }, 12);
  const short = { ...clip, in: 63, sourceDuration: 12, duration: 24 };
  const rows = timelineRows({ ...timeline, clips: [short] }, assets, map, '');
  for (const row of rows) {
    const [item] = row.items;
    assert.equal(item.clip, short);
    const projection = clipTimeProjection(item.clip);
    const full = projectMediaWindow(item, row.kind, 0, 3, projection);
    assert.deepEqual([full.from, full.until], [2.1, 2.5]);
    const part = projectMediaWindow(item, row.kind, 0.6, 0.8, projection);
    assert.ok(Math.abs(part.from - 2.2) < 1e-9);
    assert.ok(Math.abs(part.until - 2.4) < 1e-9);
    assert.ok(Math.abs(part.outputAt(2.3) - 0.7) < 1e-9);
    assert.ok(Math.abs(part.timelineAt(2.3) - 1.4) < 1e-9);
  }
});

test('倒放的波形和缩略图从实际出点回读，定格只取一个画面帧，独立音频不受定格影响', () => {
  const map = createTimeMap(undefined, 12);
  const reversed = { ...clip, effects: { reverse: true } };
  const [video] = timelineRows({ ...timeline, clips: [reversed] }, assets, map, '');
  assert.equal(video.items[0].clip, reversed);
  for (const kind of ['video', 'audio']) {
    const view = projectMediaWindow(video.items[0], kind, 1, 1.5, clipTimeProjection(reversed));
    assert.deepEqual([view.from, view.until, view.reverse], [5, 6, true]);
    assert.deepEqual([view.outputAt(5), view.outputAt(6)], [1.5, 1]);
  }
  const frozen = { ...clip, effects: { freeze: 15 } };
  const [row] = timelineRows({ ...timeline, clips: [frozen] }, assets, map, '');
  const frame = projectMediaWindow(row.items[0], 'video', 1, 3, clipTimeProjection(frozen));
  assert.equal(frame.fixed, true);
  assert.equal(frame.from, 3);
  assert.ok(Math.abs(frame.until - frame.from - 1 / 30) < 1e-9);
  assert.ok(frame.from >= 2 && frame.until <= 6);
  const wave = projectMediaWindow(row.items[0], 'audio', 1, 3, clipTimeProjection(frozen));
  assert.deepEqual([wave.from, wave.until, wave.fixed], [2, 6, false]);
});

test('全局二倍速叠加局部曲线和常速变速，与渲染器时钟相符，反算后不越出素材边界', () => {
  const map = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] }, 12);
  for (const ramp of ['slowMiddle', 'fastMiddle']) {
    const selected = { ...clip, effects: { ramp } };
    const input = { ...timeline, clips: [selected] };
    const projection = clipTimeProjection(selected);
    const clock = clipClock(selected, selected.effects, map, 30);
    const [video] = timelineRows(input, assets, map, '');
    const view = projectMediaWindow(video.items[0], 'video', 0.75, 1.25, projection);
    assert.ok(view.from >= 2 && view.until <= 6);
    assert.ok(Math.abs(view.outputAt(view.from) - 0.75) < 1e-9);
    assert.ok(Math.abs(view.outputAt(view.until) - 1.25) < 1e-9);
    for (let source = 60; source <= 180; source++) {
      assert.ok(Math.abs(projection.sourceFrameAt(projection.timelineFrameAt(source)) - source) < 1e-8);
      assert.ok(Math.abs(view.outputAt(source / 30) - (0.5 + clock.clock((source - 60) / 60))) < 1e-8);
    }
  }
});

test('素材实际不足时不再识别残缺片段，波形取样不会越过文件尾', () => {
  const truncated = { main: { ...assets.main, duration: 5.8 } };
  assert.equal(speechSources(timeline, truncated).size, 0);
  const speech = projectSpeech(timeline, truncated, sources);
  assert.deepEqual(speech.captions, []);
  assert.deepEqual(
    speech.unverified.map((span) => span.clipId),
    ['one']
  );
  const [, voice] = timelineRows(timeline, truncated, createTimeMap(undefined, 12), '');
  const view = projectMediaWindow(voice.items[0], 'audio', 0, 12, clipTimeProjection(clip));
  assert.equal(view.until, 5.8);
});

test('自由变速曲线语音和渲染时钟一致，倒放可逆且修改控制点后需复核字幕', () => {
  const points = [
    { at: 0, speed: 0.5 },
    { at: 0.35, speed: 0.75 },
    { at: 1, speed: 2.5 },
  ];
  for (const fps of [24, 25, 30, 50, 60])
    for (const reverse of [true, false]) {
      const item = { ...clip, effects: { reverse, speedRamp: points } };
      const projection = clipTimeProjection(item);
      const map = createTimeMap(undefined, 10, fps);
      const clock = clipClock(item, item.effects, map, fps, fps);
      assert.ok(projection.timelineFrameAt(120) > 64);
      for (let step = 0; step <= 60; step++) {
        const source = clip.in + (reverse ? 120 - step * 2 : step * 2);
        const frame = projection.timelineFrameAt(source);
        assert.ok(Math.abs(clock.clock(step / fps) * fps + clip.start - frame) < 1e-5);
        assert.ok(Math.abs(projection.sourceFrameAt(frame) - source) < 1e-5);
      }
      assert.notEqual(
        transcriptSource({ ...timeline, fps, clips: [item] }, assets),
        transcriptSource({ ...timeline, fps, clips: [{ ...item, effects: { reverse } }] }, assets)
      );
    }
});
