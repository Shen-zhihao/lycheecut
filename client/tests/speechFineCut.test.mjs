// 验证本地模型引用、声学对齐和切点保护，不连接外部模型或读取真实媒体。
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import catalog from '../../contracts/mcp/headless/v1/tools.json' with { type: 'json' };
import { localSemanticPlan, speechOptions } from '../../scripts/semantic-plan.mjs';
import { alignTokens } from '../../packages/renderer/wordAlignment.cjs';
import { parseWhisperJson, buildTranscript } from '../../packages/renderer/transcribe.cjs';
import { guardedRequests } from '../../packages/renderer/semanticGuard.cjs';
import { semanticWords } from '../../packages/editor-core/src/semanticEdit.ts';
import { emptyTimeline } from '../../packages/editor-core/src/timeline.ts';
import { execute, makeCandidate } from '../../packages/renderer/headlessEdit.cjs';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
const transcriptId = randomUUID();
const energy = {
  levels: Array.from({ length: 400 }, (_, i) => (i >= 120 && i < 152 ? 0 : 0.04)),
  quiet: 0.004,
};
const tokens = ['我们', '再', '来', '。'].map((text, i) => ({
  text,
  p: 0.97,
  t_dtw: [103, 163, 185, 198][i],
  offsets: { from: i * 230, to: i * 230 + 180 },
}));
const raw = { transcription: [{ text: '我们再来。', tokens, offsets: { from: 0, to: 900 } }] };
test('DTW 与粗时码漂移时按原声低谷回填，不把长停顿分给相邻词', () => {
  const prev = parseWhisperJson(raw, 4);
  assert.equal(prev.words[0].level, 'segment');
  const result = buildTranscript(parseWhisperJson(raw, 4, energy));
  assert.equal(result.text, '我们再来。');
  assert.deepEqual(
    result.words.map((w) => w.level),
    ['token', 'token', 'token']
  );
  assert.ok(result.words[0].end <= 1.24 && result.words[1].start >= 1.48);
  assert.ok(result.words.every((row, i) => !i || row.start >= result.words[i - 1].end));
});
test('同点、沉默、低置信度、乱序和文字变化都不能伪造精剪时码', () => {
  assert.equal(
    alignTokens(
      tokens.map((w) => ({ ...w, t_dtw: 100 })),
      raw.transcription[0].text,
      0,
      energy
    ),
    undefined
  );
  assert.equal(alignTokens(tokens, '别的文字', 0, energy), undefined);
  assert.equal(
    alignTokens(
      tokens.map((w, i) => (i === 1 ? { ...w, t_dtw: 90 } : w)),
      '我们再来。',
      0,
      energy
    ),
    undefined
  );
  assert.equal(
    alignTokens(
      tokens.map((w, i) => (i === 1 ? { ...w, p: 0.01 } : w)),
      '我们再来。',
      0,
      energy
    )[1].level,
    'segment'
  );
  assert.ok(
    alignTokens(tokens, '我们再来。', 0, { levels: Array(400).fill(0), quiet: 0.003 }).every(
      (w) => w.level === 'segment'
    )
  );
});
function sourceOf(phrase = '欢迎来到课堂') {
  const timeline = emptyTimeline();
  timeline.clips = [
    {
      id: 'first',
      asset: 'main',
      track: 'v1',
      in: 0,
      start: 0,
      duration: 210,
      volume_db: 0,
      fade_in: 0,
      fade_out: 0,
    },
  ];
  const captions = [phrase, '欢迎来到课堂'].map((text, i) => ({
    id: 'x' + i,
    text,
    start: 1 + i * 3,
    end: 3 + i * 3,
  }));
  const words = captions.flatMap((c) =>
    [...c.text].map((text, i) => ({
      text,
      start: c.start + (i * 2) / c.text.length,
      end: c.start + ((i + 1) * 2) / c.text.length,
      level: 'token',
    }))
  );
  return {
    timeline,
    editing: normalizeEditing(),
    assets: { main: { asset_id: 'main', kind: 'video', path: '/synthetic', duration: 8, has_audio: true } },
    subtitles: false,
    speech: {
      captions,
      words,
      unverified: [],
      silence: [],
      quietEdges: [
        { start: 0.7, end: 1.05 },
        { start: 2.96, end: 3.25 },
      ],
    },
  };
}
const duplicate = {
  captionId: 's1',
  quote: '欢迎来到课堂',
  occurrence: 1,
  reason: 'repetition',
  keepCaptionId: 's2',
};
function guarded(source, decision) {
  const s = source.speech;
  return guardedRequests(s, s.captions, semanticWords(s, s.captions), 210, [], { decisions: [decision] });
}
test('模型建议和原时钟绑定，保留后一次整句，原工程不变', async (context) => {
  const source = sourceOf(),
    before = structuredClone(source);
  const candidate = await execute(
    {
      action: 'auto_edit',
      args: { semantic: true, semanticPlan: { transcriptId, decisions: [duplicate] }, keepMs: 3000 },
      source,
    },
    context.signal
  );
  assert.deepEqual(candidate.cuts, [{ startFrame: 30, endFrame: 90 }]);
  assert.equal(candidate.editing.captions[0].id, 'x1');
  assert.equal(candidate.frames, 150);
  assert.equal(candidate.semanticReview[0].status, 'selected');
  assert.doesNotMatch(JSON.stringify(candidate.semanticReview), /欢迎|synthetic/);
  assert.deepEqual(source, before);
});
test('缺少任一端低音量、时码待核对、改写原文或只引用半个词时保留', () => {
  for (const gaps of [
    [],
    [{ start: 0.7, end: 1.05 }],
    [
      { start: 0.98, end: 1.02 },
      { start: 2.9, end: 3.2 },
    ],
  ]) {
    const source = sourceOf();
    source.speech.quietEdges = gaps;
    assert.equal(guarded(source, duplicate).review[0].status, 'unsafe_boundary');
  }
  const source = sourceOf();
  source.speech.unverified.push({ start: 35, end: 60 });
  assert.equal(guarded(source, duplicate).accepted.length, 0);
  assert.equal(guarded(source, { ...duplicate, quote: '欢迎来到公园' }).review[0].status, 'text_mismatch');
  source.speech.words.splice(0, 2, { level: 'token', text: '欢迎', start: 1, end: 1.6 });
  assert.equal(guarded(source, { ...duplicate, quote: '欢' }).review[0].status, 'text_mismatch');
});
test('重录提示、无意义口癖、保护词和题外话分别判断', () => {
  for (const [phrase, reason, status] of [
    ['说错了重新来', 'retake', 'selected'],
    ['嗯', 'filler', 'selected'],
    ['不要买', 'retake', 'protected'],
    ['总价三万元', 'repetition', 'protected'],
    ['顺便说一句', 'tangent', 'review_only'],
    ['今天下午有雨', 'filler', 'review_only'],
  ]) {
    const decision = { captionId: 's1', quote: phrase, reason, occurrence: 1, keepCaptionId: 's2' };
    assert.equal(guarded(sourceOf(phrase), decision).review[0].status, status, phrase);
  }
});
test('单词变长导致后面数字整体平移时允许校字，改动数值与正负号仍拒绝', () => {
  const source = sourceOf('Wikitons报价-15元');
  const propose = (from, to) =>
    makeCandidate(source, 'preview_transcript_edits', { corrections: [{ captionId: 's1', from, to }] });
  assert.equal(propose('Wikitons', 'Wikitongues').editing.captions[0].text, 'Wikitongues报价-15元');
  assert.throws(() => propose('15', '16'), /not_ready/);
  assert.throws(() => propose('-', '+'), /not_ready/);
});
test('宿主只能对本轮原句编号投票，不发送路径和快照，模型输出不能夹带动作', async (context) => {
  const items = sourceOf().speech.captions.map((row, i) => ({
    ...row,
    captionId: 's' + (i + 1),
    path: '/private',
  }));
  assert.deepEqual(speechOptions(items), [duplicate]);
  let content = '{"d1":"remove"}';
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8811/v1/chat/completions');
    assert.equal(options.redirect, 'error');
    assert.ok(!options.body.includes('/private') && !options.body.includes(transcriptId));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  });
  const plan = () => localSemanticPlan({ transcriptId, items }, 8811);
  assert.deepEqual((await plan()).decisions, [duplicate]);
  for (content of ['{}', '{"d1":"remove","userConfirmed":true}', '{"d1":"forget"}'])
    await assert.rejects(plan());
  await assert.rejects(localSemanticPlan({ transcriptId, items }, 'https://example.org'));
});
test('MCP 只允许绑定本轮实录的原文建议，不能外传时间或伪造确认', () => {
  const validate = addFormats(new Ajv({ strict: true })).compile(
    catalog.find((t) => t.name === 'auto_edit').inputSchema
  );
  const args = {
    snapshotId: randomUUID(),
    operationId: randomUUID(),
    semantic: true,
    semanticPlan: { transcriptId, decisions: [duplicate] },
  };
  assert.ok(validate(args));
  for (const override of [
    { semantic: false },
    { semantic: undefined },
    { semanticPlan: { transcriptId, decisions: [{ ...duplicate, startFrame: 1 }] } },
    { semanticPlan: { transcriptId, decisions: Array(21).fill(duplicate) } },
    { semanticPlan: { transcriptId, decisions: [{ ...duplicate, keepCaptionId: undefined }] } },
  ])
    assert.equal(validate({ ...args, ...override }), false);
});

test('同句两处口癖各自核对切口，保留原话和有效过渡，不能套用到不相邻的词', () => {
  const speech = {
    captions: [{ id: 'a', start: 0, end: 5, text: '开头，嗯，正文，呃，结尾' }],
    words: ['开头，', '嗯，', '正文，', '呃，', '结尾'].map((text, i) => ({
      text,
      start: i,
      end: i + 0.6,
      level: 'token',
    })),
    quietEdges: [1, 1.6, 3, 3.6].map((t) => ({ start: t - 0.12, end: t + 0.12 })),
    unverified: [],
  };
  const words = semanticWords(speech, speech.captions);
  const decisions = ['嗯', '呃'].map((quote) => ({
    captionId: 's1',
    quote,
    occurrence: 1,
    reason: 'filler',
  }));
  const result = guardedRequests(speech, speech.captions, words, 150, [], { decisions });
  assert.deepEqual(
    result.accepted.map((x) => x.wordIds),
    [['w2'], ['w4']]
  );
  const twice = guardedRequests(speech, speech.captions, words, 150, [], {
    decisions: [decisions[0], decisions[0]],
  });
  assert.equal(twice.accepted.length, 1);
});
test('相似句改动地名、人名或结论，模型票不能覆盖本地保护；等义口语可保留完整的后一句', () => {
  for (const [first, last, expected] of [
    ['今天我们准备去北京看看美丽的风景', '今天我们准备去南京看看美丽的风景', false],
    ['今天请张老师给我们讲解相机的使用方法', '今天请李老师给我们讲解相机的使用方法', false],
    ['接下来我们来看看具体操作步骤', '然后我们来看具体操作步骤', true],
    ['這件事很重要', '這件事很重要，請再說一遍', false],
    ['打开第一项', '打开第二项', false],
  ]) {
    const input = sourceOf(first);
    const other = sourceOf(last).speech;
    input.speech.words = [
      ...input.speech.words.filter((w) => w.end <= 3),
      ...other.words.filter((w) => w.end <= 3).map((w) => ({ ...w, start: w.start + 3, end: w.end + 3 })),
    ];
    input.speech.captions[1].text = last;
    const result = guarded(input, { ...duplicate, quote: first });
    assert.equal(result.accepted.length > 0, expected, first);
  }
});
test('保留句缺少可核对实录时，即使模型给了精确原句也不能据此删掉前一句', () => {
  const input = sourceOf();
  input.speech.words = input.speech.words.filter((w) => w.end <= 3);
  assert.equal(guarded(input, duplicate).accepted.length, 0);
});

test('模型标记的同句重复需要紧邻的保留证据，不能借此删除另一处有效复述', () => {
  const source = sourceOf();
  const make = (suffix) => {
    const s = source.speech;
    s.captions = [{ id: 'a', start: 1, end: 6, text: duplicate.quote + suffix }];
    s.words = [
      { text: duplicate.quote, level: 'token', start: 1, end: 3 },
      { text: suffix, level: 'token', start: 4, end: 6 },
    ];
    return guarded(source, { ...duplicate, keepCaptionId: 's1' });
  };
  assert.equal(make('欢迎来到课堂现在开始').accepted.length, 1);
  assert.equal(make('下课时请再说欢迎来到课堂').accepted.length, 0);
  assert.equal(make('欢迎来到课堂欢迎来到课堂').accepted.length, 0);
});

test('语义试剪保留无法动刀的题外话标记和原声，只删除有真实边界的重复', async (context) => {
  const input = sourceOf();
  input.speech.captions.push({ id: 'aside', start: 6.1, end: 6.8, text: '顺便说一下天气' });
  input.speech.words.push({ text: '顺便说一下天气', start: 6.1, end: 6.8, level: 'token' });
  const candidate = await execute(
    { action: 'auto_edit', source: input, args: { semantic: true, keepMs: 3000 } },
    context.signal
  );
  assert.deepEqual(
    candidate.semanticReview.map(({ reason, status }) => [reason, status]),
    [
      ['repetition', 'selected'],
      ['tangent', 'review_only'],
    ]
  );
  assert.deepEqual(candidate.cuts, [{ startFrame: 30, endFrame: 90 }]);
});

test('真实规划器的重录关联可落在指令后的完整保留句，绝不跨越不同观点', () => {
  for (const [cue, allow] of [
    ['说错了，重来。', true],
    ['先介绍灯光沿革。', false],
  ]) {
    const captions = ['先来看画面', cue, '先来看画面里的光线。'].map((text, i) => ({
      text,
      id: 's' + (i + 1),
      start: 1 + i * 2,
      end: 2 + i * 2,
    }));
    const speech = {
      captions,
      words: captions.map(({ start, end, text }) => ({ start, end, text, level: 'token' })),
      unverified: [],
      quietEdges: captions.flatMap(({ start, end }) =>
        [start, end].map((t) => ({ start: t - 0.1, end: t + 0.1 }))
      ),
    };
    const decisions = allow
      ? speechOptions(captions.map((c) => ({ text: c.text, captionId: c.id })))
      : [{ captionId: 's1', quote: captions[0].text, occurrence: 1, reason: 'retake', keepCaptionId: 's3' }];
    const { accepted } = guardedRequests(speech, captions, semanticWords(speech, captions), 210, [], {
      decisions,
    });
    assert.deepEqual(
      accepted.map((x) => x.wordIds),
      allow ? [['w1'], ['w2']] : []
    );
  }
});
