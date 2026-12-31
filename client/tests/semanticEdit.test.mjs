// 验证可靠词时码、保护词、词级时间映射和多轨联动。
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/'))
      return next(new URL('../src/' + specifier.slice(2) + '/index.ts', import.meta.url).href, context);
    return next(specifier, context);
  },
});
const [
  { emptyTimeline },
  { planSemanticEdits, safeSpeechRange, semanticComparisonRange, semanticWords, SemanticEditError },
] = await Promise.all([import('@/domain/timeline'), import('@/domain/semanticEdit')]).finally(() =>
  hooks.deregister()
);

const { normalizeEditing } = await import('../../packages/renderer/runtime/editing.js');

function fixture() {
  const timeline = {
    ...emptyTimeline(),
    clips: [
      {
        id: 'voice',
        asset: 'main',
        track: 'v1',
        start: 0,
        in: 0,
        duration: 300,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      },
      {
        id: 'music',
        asset: 'music',
        track: 'a1',
        start: 0,
        in: 0,
        duration: 300,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      },
    ],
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

function boundaryFixture() {
  const captions = [{ id: 'line', start: 0, end: 4, text: '先说重来再说' }];
  const speech = {
    unverified: [],
    quietEdges: [
      { start: 0.7, end: 1.05 },
      { start: 2.96, end: 3.25 },
    ],
    words: [
      { start: 0, end: 0.6, text: '先说', level: 'token' },
      { start: 1, end: 2, text: '重', level: 'token' },
      { start: 2, end: 3, text: '来', level: 'token' },
      { start: 3.4, end: 4, text: '再说', level: 'token' },
    ],
  };
  const words = semanticWords(speech, captions);
  return { words, selected: words.slice(1, 3), speech, captions };
}

test('切点已有两侧低能量证据时保留 30–90 帧，片头片尾只需内侧证据', () => {
  const { words, selected, speech } = boundaryFixture();
  assert.equal(typeof safeSpeechRange, 'function');
  assert.deepEqual(safeSpeechRange(words, selected, speech, 120), { start: 30, end: 90 });
  assert.deepEqual(
    safeSpeechRange(
      words,
      words.slice(0, 3),
      {
        unverified: [],
        quietEdges: [speech.quietEdges[1]],
      },
      120
    ),
    { start: 0, end: 90 }
  );
  assert.deepEqual(
    safeSpeechRange(
      words,
      words.slice(1),
      {
        unverified: [],
        quietEdges: [speech.quietEdges[0]],
      },
      120
    ),
    { start: 30, end: 120 }
  );
  assert.equal(safeSpeechRange(words, words.slice(1), speech, 121), undefined);
});

test('词外五帧内优先低能量段内部，两端各留至少一帧且避开保留词', () => {
  const { words, selected, speech } = boundaryFixture();
  speech.quietEdges = [
    { start: 22 / 30, end: 1 },
    { start: 3, end: 98 / 30 },
  ];
  assert.deepEqual(safeSpeechRange(words, selected, speech, 120), { start: 26, end: 94 });
  words[0].end = 28 / 30;
  words[3].start = 92 / 30;
  assert.deepEqual(safeSpeechRange(words, selected, speech, 120), { start: 29, end: 91 });
  speech.quietEdges[0].end = 29 / 30;
  assert.equal(safeSpeechRange(words, selected, speech, 120), undefined);
});

test('缺证据、短促气声、离词过远或整段静音均不能硬切', () => {
  const { words, selected, speech } = boundaryFixture();
  const [left, right] = speech.quietEdges;
  for (const quietEdges of [
    undefined,
    [],
    [left],
    [right],
    [{ start: 29 / 30, end: 31 / 30 }, right],
    [left, { start: 89 / 30, end: 91 / 30 }],
    [{ start: 0.5, end: 25 / 30 }, right],
    [left, { start: 95 / 30, end: 3.5 }],
    [{ start: 0.7, end: 3.3 }],
    [{ start: NaN, end: 1.1 }, right],
  ])
    assert.equal(safeSpeechRange(words, selected, { unverified: [], quietEdges }, 120), undefined);
  assert.equal(safeSpeechRange(words, selected, { quietEdges: speech.quietEdges }, 120), undefined);
  assert.equal(safeSpeechRange(words, words, { unverified: [], quietEdges: [] }, 120), undefined);
  words[1].end = 31 / 30;
  speech.quietEdges[1] = { start: 1.04, end: 1.25 };
  assert.equal(safeSpeechRange(words, [words[1]], speech, 120), undefined);
});

test('贴着低置信邻词、气声、待核对区或重叠词时放弃，远处的待核对区不影响本次切点', () => {
  for (const [index, change] of [
    [0, { end: 0.95, level: 'segment' }],
    [3, { start: 3.05, level: 'segment' }],
    [0, { start: 0.91, end: 0.95 }],
    [3, { start: 3.05, end: 3.09 }],
    [0, { end: 1.01 }],
    [3, { start: 2.99 }],
    [1, { end: 2.01 }],
    [1, { level: 'segment' }],
    [2, { captionId: undefined }],
  ]) {
    const { words, selected, speech } = boundaryFixture();
    Object.assign(words[index], change);
    assert.equal(safeSpeechRange(words, selected, speech, 120), undefined, JSON.stringify(change));
  }
  const { words, selected, speech } = boundaryFixture();
  for (const span of [
    { start: 20, end: 30 },
    { start: 90, end: 96 },
    { start: 50, end: 51 },
  ]) {
    assert.equal(safeSpeechRange(words, selected, { ...speech, unverified: [span] }, 120), undefined);
  }
  speech.unverified = [{ start: 0, end: 10 }];
  assert.deepEqual(safeSpeechRange(words, selected, speech, 120), { start: 30, end: 90 });
});

test('选词必须来自同轮连续实录，不得跳词、重复或替换原时码', () => {
  const { words, selected, speech } = boundaryFixture();
  for (const selection of [
    [],
    [words[0], words[2]],
    [words[1], ...selected],
    [...selected].reverse(),
    [{ ...words[1], start: 0.99 }, words[2]],
  ])
    assert.equal(safeSpeechRange(words, selection, speech, 120), undefined);
  assert.equal(safeSpeechRange(words, selected, speech, NaN), undefined);
});

test('词时码看似够长但两段低能量间只剩一帧气声，不作为可删词段', () => {
  const { words, speech } = boundaryFixture();
  words[1].end = 1.2;
  speech.quietEdges = [
    { start: 0.8, end: 32 / 30 },
    { start: 33 / 30, end: 1.4 },
  ];
  assert.equal(safeSpeechRange(words, [words[1]], speech, 120), undefined);
});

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
  assert.equal(result.timeline.clips.filter((clip) => clip.track === 'v1').length, 3);
  assert.equal(result.timeline.clips.filter((clip) => clip.track === 'a1').length, 3);
  const comparison = semanticComparisonRange(result.sourceFrames, result.frames, result.cuts, 0, 30);
  assert.deepEqual(comparison.original, [0, 30]);
  assert.deepEqual(comparison.candidate, [0, 21]);
});

function timedFixture() {
  const { timeline, speech, captions } = fixture();
  const editing = normalizeEditing({
    captions: [
      {
        ...captions[0],
        text: '嗯，我们，去吃饭！',
        word_timing: {
          start: 0.1,
          end: 2.2,
          words: [
            { start: 0.2, end: 0.5, text: '嗯，', level: 'token' },
            { start: 0.7, end: 0.9, text: '我们，', level: 'token' },
            { start: 1.2, end: 1.4, text: '去', level: 'token' },
            { start: 1.6, end: 1.8, text: '吃', level: 'token' },
            { start: 1.8, end: 2, text: '饭！', level: 'token' },
          ],
        },
      },
      {
        ...captions[1],
        text: '这是\n手校句。',
        word_timing: {
          start: 3,
          end: 5,
          words: [
            { start: 3.1, end: 3.4, text: '这是', level: 'token' },
            { start: 3.9, end: 4.7, text: '\n手校句。', level: 'token' },
          ],
        },
      },
    ],
  });
  const words = semanticWords(speech, editing.captions);
  const requests = [
    { index: 7, reason: 'retake', wordIds: ['w3'] },
    { index: 2, reason: 'filler', wordIds: ['w1'] },
  ];
  const ranges = new Map([
    [7, { start: 35, end: 44 }],
    [2, { start: 4, end: 16 }],
  ]);
  return { timeline, editing, words, requests, ranges };
}

test('已切句只移除完整词，按两处原片切口保留手校分词、标点与各自的时间', () => {
  const { timeline, editing, words, requests, ranges } = timedFixture();
  const before = structuredClone({ timeline, editing });
  const result = planSemanticEdits(timeline, editing, words, requests, [], ranges);
  assert.deepEqual(result.editing.captions[0], {
    id: 'c1',
    start: 0.3,
    end: 1.3,
    text: '我们，吃饭！',
    word_timing: {
      start: 0.3,
      end: 1.3,
      words: [
        { start: 0.3, end: 0.5, text: '我们，', level: 'token' },
        { start: 0.9, end: 1.1, text: '吃', level: 'token' },
        { start: 1.1, end: 1.3, text: '饭！', level: 'token' },
      ],
    },
  });
  assert.deepEqual({ timeline, editing }, before);
});

test('后句手校字词与原音画一起前移 21 帧，不按实录重写后句', () => {
  const { timeline, editing, words, requests, ranges } = timedFixture();
  const result = planSemanticEdits(timeline, editing, words, requests, [], ranges);
  assert.equal(result.frames, 279);
  assert.deepEqual(
    result.cuts.map((cut) => cut.outputFrame),
    [4, 23]
  );
  for (const track of ['v1', 'a1']) {
    assert.deepEqual(
      result.timeline.clips
        .filter((clip) => clip.track === track)
        .map((clip) => [clip.start, clip.in, clip.duration]),
      [
        [0, 0, 4],
        [4, 16, 19],
        [23, 44, 256],
      ]
    );
  }
  assert.deepEqual(result.editing.captions[1], {
    id: 'c2',
    start: 2.3,
    end: 4.3,
    text: '这是\n手校句。',
    word_timing: {
      start: 2.3,
      end: 4.3,
      words: [
        { start: 2.4, end: 2.7, text: '这是', level: 'token' },
        { start: 3.2, end: 4, text: '\n手校句。', level: 'token' },
      ],
    },
  });
  assert.deepEqual(normalizeEditing(result.editing), result.editing);
});

test('没有逐词表时保留手工标点，失效的后句词表也不能借平移复活', () => {
  const { timeline, editing, words, requests, ranges } = timedFixture();
  delete editing.captions[0].word_timing;
  editing.captions[1].word_timing.start = 2.3;
  const result = planSemanticEdits(timeline, editing, words, requests, [], ranges);
  assert.equal(result.editing.captions[0].text, '我们，吃饭！');
  assert.equal(result.editing.captions[0].word_timing, undefined);
  assert.equal(result.editing.captions[1].word_timing, undefined);
});

test('只清理切口处多余的分隔符，前文的省略号和手工间距原样保留', () => {
  const { timeline, editing, speech } = fixture();
  editing.captions[0].text = '……嗯  我们，去，吃饭！';
  const words = semanticWords(speech, editing.captions);
  const result = planSemanticEdits(timeline, editing, words, [{ reason: 'retake', wordIds: ['w3'] }]);
  assert.equal(result.editing.captions[0].text, '……嗯  我们，吃饭！');
});

test('重新勾选也要避开贴着原声切口的待核对区', () => {
  const { timeline, editing, words, requests, ranges } = timedFixture();
  for (const span of [
    { start: 1, end: 4 },
    { start: 44, end: 46 },
  ]) {
    assert.throws(() => planSemanticEdits(timeline, editing, words, requests, [span], ranges), {
      code: 'not_ready',
    });
  }
});

test('切口横穿手校词或缺少一端声学边界时拒绝，不能截短词或回退到硬切', () => {
  const { timeline, editing, words, requests, ranges } = timedFixture();
  const plan = () => planSemanticEdits(timeline, editing, words, requests, [], ranges);
  editing.captions[0].word_timing.words[1].start = 0.51;
  assert.throws(plan, { code: 'not_ready' });
  editing.captions[0].word_timing.words[1].start = 0.7;
  ranges.set(2, { start: 4 });
  assert.throws(plan, { code: 'not_ready' });
  ranges.delete(2);
  assert.throws(plan, { code: 'not_ready' });
  ranges.set(2, { start: 0, end: 16 });
  assert.throws(plan, { code: 'not_ready' });
});

test('逐词表按原稿编号绑定，按时间输出时仍对应各自的手校字幕', () => {
  const { timeline, editing, requests, ranges } = timedFixture();
  editing.captions.reverse();
  const words = semanticWords(fixture().speech, editing.captions);
  const result = planSemanticEdits(timeline, editing, words, requests, [], ranges);
  assert.deepEqual(
    result.editing.captions.map((line) => [line.id, line.word_timing.words[0].text]),
    [
      ['c1', '我们，'],
      ['c2', '这是'],
    ]
  );
});

test('手动选词与保留词重叠时不把半个词当整词剪掉，选区内部重叠也拒绝', () => {
  const { timeline, speech, editing } = fixture();
  speech.words[1].end = 1.25;
  const words = semanticWords(speech, editing.captions);
  for (const wordIds of [['w3'], ['w2'], ['w2', 'w3']]) {
    assert.throws(() => planSemanticEdits(timeline, editing, words, [{ reason: 'filler', wordIds }]), {
      code: 'not_ready',
    });
  }
});

test('删除尾段不能额外吞掉前方空档，音画净时长与切口不符时拒绝', () => {
  const { timeline } = fixture();
  const { words, captions } = boundaryFixture();
  const clip = timeline.clips[0];
  timeline.clips = [
    { ...clip, duration: 90 },
    { ...clip, id: 'tail', start: 102, in: 102, duration: 18 },
  ];
  const editing = normalizeEditing({ captions });
  assert.throws(() => planSemanticEdits(timeline, editing, words, [{ reason: 'retake', wordIds: ['w4'] }]), {
    code: 'not_ready',
  });
});

test('控制点按相同删减区间平移', () => {
  const { timeline, captions, editing, speech } = fixture();
  const points = {
    version: 1,
    points: [
      { at: 0, speed: 1, gain: 1 },
      { at: 3, speed: 1.5, gain: 1 },
      { at: 5, speed: 1.5, gain: 1 },
    ],
  };
  const result = planSemanticEdits(
    timeline,
    { ...editing, automation: points },
    semanticWords(speech, captions),
    [{ reason: 'filler', wordIds: ['w3'] }]
  );
  assert.equal(result.editing.automation.points.at(-1).at, 5 - 6 / 30);
});

test('受保护词、不连续词段、重叠和无效编号均被拒绝', () => {
  const { timeline, captions, editing, speech } = fixture();
  const words = semanticWords(speech, captions);
  const rejects = (requests, message) =>
    assert.throws(
      () => planSemanticEdits(timeline, editing, words, requests),
      (error) => {
        assert.ok(error instanceof SemanticEditError, String(error));
        assert.equal(error.code, 'invalid_input');
        assert.match(error.message, message);
        return true;
      }
    );
  rejects([{ reason: 'filler', wordIds: ['w7'] }], /数字/);
  rejects([{ reason: 'filler', wordIds: ['w5'] }], /否定/);
  rejects([{ reason: 'filler', wordIds: ['w1', 'w3'] }], /连续/);
  rejects(
    [
      { reason: 'filler', wordIds: ['w1'] },
      { reason: 'retake', wordIds: ['w1'] },
    ],
    /重复/
  );
  rejects([{ reason: 'filler', wordIds: ['w99'] }], /不属于/);
  rejects(
    [
      { reason: 'filler', wordIds: ['w1', 'w2'] },
      { reason: 'retake', wordIds: ['w2'] },
    ],
    /重复/
  );
  rejects([{ reason: 'unknown', wordIds: ['w1'] }], /原因/);
  rejects([{ reason: 'filler', wordIds: [] }], /原因/);
});

test('整句级时码、未归属字幕或帧边界不足时不伪造词级切点', () => {
  const { timeline, captions, editing, speech } = fixture();
  const segmentWords = speech.words.map((word, index) =>
    index === 0 ? { ...word, level: 'segment' } : word
  );
  assert.throws(
    () =>
      planSemanticEdits(timeline, editing, semanticWords({ ...speech, words: segmentWords }, captions), [
        { reason: 'filler', wordIds: ['w1'] },
      ]),
    (error) => error instanceof SemanticEditError && error.code === 'not_ready'
  );
  const tight = speech.words.map((word, index) => (index === 2 ? { ...word, start: 0.5, end: 0.52 } : word));
  assert.throws(
    () =>
      planSemanticEdits(timeline, editing, semanticWords({ ...speech, words: tight }, captions), [
        { reason: 'filler', wordIds: ['w3'] },
      ]),
    (error) => error instanceof SemanticEditError && error.code === 'not_ready'
  );
  const edited = normalizeEditing({
    captions: captions.map((caption, index) => (index === 0 ? { ...caption, text: '改过的台词' } : caption)),
  });
  assert.throws(
    () =>
      planSemanticEdits(timeline, edited, semanticWords(speech, edited.captions), [
        { reason: 'filler', wordIds: ['w1'] },
      ]),
    (error) => error instanceof SemanticEditError && error.code === 'not_ready'
  );
});

test('时码待核对区间不能进入词级候选', () => {
  const { timeline, captions, editing, speech } = fixture();
  assert.throws(
    () =>
      planSemanticEdits(
        timeline,
        editing,
        semanticWords(speech, captions),
        [{ reason: 'filler', wordIds: ['w3'] }],
        [{ start: 36, end: 40 }]
      ),
    (error) =>
      error instanceof SemanticEditError && error.code === 'not_ready' && /待核对/.test(error.message)
  );
});

test('不选择任何词段时保持原工程', () => {
  const { timeline, captions, editing, speech } = fixture();
  const result = planSemanticEdits(timeline, editing, semanticWords(speech, captions), []);
  assert.deepEqual(result.timeline.clips, timeline.clips);
  assert.deepEqual(result.editing.captions, editing.captions);
  assert.equal(result.frames, 300);
  assert.equal(result.cuts.length, 0);
});

test('语义剪辑多个切口的标记和选区共用原时间线帧号，不会留在旧片尾', () => {
  const { timeline, editing, speech, captions } = fixture();
  timeline.inFrame = 12;
  timeline.outFrame = 300;
  timeline.markers = [3, 9, 40, 299].map((frame) => ({
    id: 'm' + frame,
    frame,
    label: 'test',
    color: '#abcdef',
  }));
  const original = structuredClone(timeline);
  const result = planSemanticEdits(timeline, editing, semanticWords(speech, captions), [
    { reason: 'filler', wordIds: ['w3'] },
    { reason: 'filler', wordIds: ['w1'] },
  ]);
  assert.deepEqual(
    result.timeline.markers.map((row) => row.frame),
    [3, 6, 27, 284]
  );
  assert.deepEqual([result.timeline.inFrame, result.timeline.outFrame], [6, 285]);
  assert.deepEqual(original, timeline);
});
