// 验证可靠词时码、保护词、词级时间映射和多轨联动。
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { emptyTimeline } from '../src/domain/timeline/index.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) return next(new URL('../src/' + specifier.slice(2) + '/index.ts', import.meta.url).href, context);
    return next(specifier, context);
  }
});
const { planSemanticEdits, semanticComparisonRange, semanticWords, SemanticEditError } = await import('../src/domain/semanticEdit/index.ts');
hooks.deregister();

const { normalizeEditing } = await import('../../packages/renderer/runtime/editing.js');

function fixture() {
  const timeline = {
    ...emptyTimeline(), clips: [
      { id: 'voice', asset: 'main', track: 'v1', start: 0, in: 0, duration: 300, fade_in: 0, fade_out: 0, volume_db: 0 },
      { id: 'music', asset: 'music', track: 'a1', start: 0, in: 0, duration: 300, fade_in: 0, fade_out: 0, volume_db: 0 },
    ]
  };
  const captions = [
    { id: 'c1', start: 0.1, end: 2.2, text: '嗯我们去吃饭' },
    { id: 'c2', start: 3, end: 5, text: '不要删除三万元' },
  ];
  const words = [
    { start: 0.2, end: 0.5, text: '嗯', level: 'token' },
    { start: 0.7, end: 1, text: '我们', level: 'token' },
    { start: 1.2, end: 1.4, text: '去', level: 'token' },
    { start: 1.6, end: 2, text: '吃饭', level: 'token' },
    { start: 3.1, end: 3.4, text: '不要', level: 'token' },
    { start: 3.6, end: 3.9, text: '删除', level: 'token' },
    { start: 4.1, end: 4.7, text: '三万元', level: 'token' },
  ];
  const speech = { captions, words, silence: [], skipped: 0, unverified: [] };
  const editing = normalizeEditing({ captions });
  return { timeline, captions, words, speech, editing };
}

test('词时码标记字幕归属以及数字、金额和否定词保护', () => {
  const { speech, captions } = fixture();
  const words = semanticWords(speech, captions);
  assert.equal(words[0].wordId, 'w1');
  assert.equal(words[0].captionId, 's1');
  assert.notEqual(words[0].protected, 'amount');
  assert.equal(words[4].protected, 'negation');
  assert.equal(words[6].protected, 'amount');
  assert.equal(words[5].protected, undefined);
});

test('按词删除联动主轨、其他轨道和字幕，并从后往前保留正确帧', () => {
  const { timeline, captions, editing, speech } = fixture();
  const words = semanticWords(speech, captions);
  const result = planSemanticEdits(timeline, editing, words, [
    { index: 0, reason: 'filler', wordIds: ['w3'] },
    { index: 1, reason: 'filler', wordIds: ['w1'] },
  ]);
  assert.equal(result.sourceFrames, 300);
  assert.equal(result.frames, 285);
  assert.equal(result.cuts.length, 2);
  assert.equal(result.cuts[0].text, '嗯');
  assert.equal(result.cuts[0].outputFrame, 6);
  assert.equal(result.cuts[1].text, '去');
  assert.equal(result.cuts[1].outputFrame, 27);
  assert.equal(result.editing.captions[0].text, '我们吃饭');
  assert.equal(result.editing.captions[0].start, 0.4);
  assert.equal(result.editing.captions[0].end, 1.5);
  assert.equal(result.editing.captions[1].text, '不要删除三万元');
  assert.equal(result.timeline.clips.filter(clip => clip.track === 'v1').length, 3);
  assert.equal(result.timeline.clips.filter(clip => clip.track === 'a1').length, 3);
  const comparison = semanticComparisonRange(result.sourceFrames, result.frames, result.cuts, 0, 30);
  assert.deepEqual(comparison.original, [0, 30]);
  assert.deepEqual(comparison.candidate, [0, 21]);
});

test('控制点按相同删减区间平移', () => {
  const { timeline, captions, editing, speech } = fixture();
  const points = {
    version: 1, points: [
      { at: 0, speed: 1, gain: 1 },
      { at: 3, speed: 1.5, gain: 1 },
      { at: 5, speed: 1.5, gain: 1 },
    ]
  };
  const result = planSemanticEdits(timeline, { ...editing, automation: points }, semanticWords(speech, captions), [
    { reason: 'filler', wordIds: ['w3'] },
  ]);
  assert.equal(result.editing.automation.points.at(-1).at, 5 - 6 / 30);
});

test('受保护词、不连续词段、重叠和无效编号均被拒绝', () => {
  const { timeline, captions, editing, speech } = fixture();
  const words = semanticWords(speech, captions);
  const rejects = (requests, message) => assert.throws(() => planSemanticEdits(timeline, editing, words, requests), error => {
    assert.ok(error instanceof SemanticEditError, String(error));
    assert.equal(error.code, 'invalid_input');
    assert.match(error.message, message);
    return true;
  });
  rejects([{ reason: 'filler', wordIds: ['w7'] }], /数字/);
  rejects([{ reason: 'filler', wordIds: ['w5'] }], /否定/);
  rejects([{ reason: 'filler', wordIds: ['w1', 'w3'] }], /连续/);
  rejects([{ reason: 'filler', wordIds: ['w1'] }, { reason: 'retake', wordIds: ['w1'] }], /重复/);
  rejects([{ reason: 'filler', wordIds: ['w99'] }], /不属于/);
  rejects([{ reason: 'filler', wordIds: ['w1', 'w2'] }, { reason: 'retake', wordIds: ['w2'] }], /重复/);
  rejects([{ reason: 'unknown', wordIds: ['w1'] }], /原因/);
  rejects([{ reason: 'filler', wordIds: [] }], /原因/);
});

test('整句级时码、未归属字幕或帧边界不足时不伪造词级切点', () => {
  const { timeline, captions, editing, speech } = fixture();
  const segmentWords = speech.words.map((word, index) => index === 0 ? { ...word, level: 'segment' } : word);
  assert.throws(() => planSemanticEdits(timeline, editing, semanticWords({ ...speech, words: segmentWords }, captions), [
    { reason: 'filler', wordIds: ['w1'] },
  ]), error => error instanceof SemanticEditError && error.code === 'not_ready');
  const tight = speech.words.map((word, index) => index === 2 ? { ...word, start: 0.5, end: 0.52 } : word);
  assert.throws(() => planSemanticEdits(timeline, editing, semanticWords({ ...speech, words: tight }, captions), [
    { reason: 'filler', wordIds: ['w3'] },
  ]), error => error instanceof SemanticEditError && error.code === 'not_ready');
  const edited = normalizeEditing({ captions: captions.map((caption, index) => index === 0 ? { ...caption, text: '改过的台词' } : caption) });
  assert.throws(() => planSemanticEdits(timeline, edited, semanticWords(speech, edited.captions), [
    { reason: 'filler', wordIds: ['w1'] },
  ]), error => error instanceof SemanticEditError && error.code === 'not_ready');
});

test('时码待核对区间不能进入词级候选', () => {
  const { timeline, captions, editing, speech } = fixture();
  assert.throws(() => planSemanticEdits(timeline, editing, semanticWords(speech, captions), [
    { reason: 'filler', wordIds: ['w3'] },
  ], [{ start: 36, end: 40 }]), error => error instanceof SemanticEditError && error.code === 'not_ready' && /待核对/.test(error.message));
});

test('不选择任何词段时保持原工程', () => {
  const { timeline, captions, editing, speech } = fixture();
  const result = planSemanticEdits(timeline, editing, semanticWords(speech, captions), []);
  assert.deepEqual(result.timeline.clips, timeline.clips);
  assert.deepEqual(result.editing.captions, editing.captions);
  assert.equal(result.frames, 300);
  assert.equal(result.cuts.length, 0);
});
