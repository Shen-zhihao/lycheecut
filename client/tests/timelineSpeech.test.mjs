// 同一源只分析一次，区分实录证据与可编辑字幕。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { buildTranscript, parseWhisperJson, whisperArgs } from '../../packages/renderer/transcribe.cjs';
import { WHISPER_MODEL, MEDIUM_MODEL } from '../../packages/renderer/whisper-model.cjs';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@/native') return { shortCircuit: true, url: import.meta.url };
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href,
    };
  },
});
after(() => hooks.deregister());
const { emptyTimeline } = await import('@/domain/timeline');
const { speechSources, projectSpeech, readSpeech, pauseCandidates, templateWordUpdate } =
  await import('@/domain/timelineSpeech');
const assets = {
  one: { kind: 'video', asset_id: 'a', path: '/a', has_audio: true, duration: 5 },
  alias: { kind: 'video', asset_id: 'a', path: '/a', has_audio: true, duration: 5 },
  two: { kind: 'video', asset_id: 'b', path: '/b', has_audio: true, duration: 5 },
  silent: { kind: 'video', asset_id: 'c', path: '/c', has_audio: false, duration: 5 },
};
function clip(asset, start, length = 90, offset = 0) {
  return {
    id: asset + start,
    track: 'v1',
    start,
    duration: length,
    in: offset,
    asset,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
  };
}
const timeline = {
  ...emptyTimeline(),
  clips: [clip('one', 0, 90, 30), clip('two', 90), clip('alias', 180, 90, 30)],
};
function speech(text, start, end, silence, level = 'token') {
  return readSpeech({ words: [{ start, end, text, level }], captions: [{ start, end, text }], silence });
}
const samples = new Map([
  [
    'a',
    speech('甲', 1.2, 3.4, [
      { start: 1, end: 1.2 },
      { start: 3.4, end: 4 },
    ]),
  ],
  [
    'b',
    speech('乙', 0.6, 2.4, [
      { start: 0, end: 0.6 },
      { start: 2.4, end: 3 },
    ]),
  ],
]);
test('按主轨实际使用的有声视频去重，跳过空镜、无声和静音轨道', () => {
  const input = {
    ...timeline,
    clips: [...timeline.clips, clip('silent', 270), { ...clip('other', 0), track: 'v2' }],
  };
  assert.deepEqual([...speechSources(input, assets).keys()], ['a', 'b']);
  assert.equal(
    speechSources({ ...input, tracks: input.tracks.map((track) => ({ ...track, muted: true })) }, assets)
      .size,
    0
  );
});
test('有效的无语音回执跳过该素材，后段保留原位置，空白段不能证明可剪', () => {
  const empty = buildTranscript(parseWhisperJson({ transcription: [] }));
  const sources = new Map(samples);
  sources.set('b', readSpeech({ ...empty, silence: [{ start: 0, end: 3 }] }));
  const result = projectSpeech(timeline, assets, sources);
  assert.equal(result.skipped, 1);
  assert.deepEqual(
    result.captions.map((item) => [item.text, Math.round(item.start * 30)]),
    [
      ['甲', 6],
      ['甲', 186],
    ]
  );
  assert.equal(pauseCandidates(result.captions, createTimeMap(undefined, 9), result)[0].measured, false);
});
test('缺失识别结果、无效分段和不一致的空回执均不能当作无语音', () => {
  for (const raw of [
    {},
    { transcription: [{}] },
    { transcription: [{ text: '异常', offsets: { from: 500, to: 20 } }] },
  ]) {
    assert.throws(() => buildTranscript(parseWhisperJson(raw)));
  }
  assert.throws(() => readSpeech({ words: [], captions: [], silence: [] }));
  assert.throws(() => readSpeech({ ...samples.get('a'), noSpeech: true }));
  assert.throws(() =>
    readSpeech({ noSpeech: true, words: [], captions: [], silence: [{ start: 2, end: 1 }] })
  );
});
test('逐词模板即使没有完整字幕，也保护强调词和未写完的行，替换时保留样式', () => {
  for (const words of ['0.10 0.20 原词 *', '0.10 未写完']) {
    const update = templateWordUpdate(JSON.stringify({ words, max_words: 4 }), samples.get('a'));
    assert.equal(update.replacesWords, true);
    assert.deepEqual(JSON.parse(update.paramsText), {
      words: '1.20 3.40 甲',
      max_words: 4,
      subtitles_enabled: true,
    });
  }
  assert.equal(templateWordUpdate('{"words":"  "}', samples.get('a')).replacesWords, false);
  for (const text of ['{', 'null', '{"words":42}'])
    assert.throws(() => templateWordUpdate(text, samples.get('a')));
});
test('按入点映射重复上轨的词和字幕，按成片时间筛选停顿，原始词时间不改动', () => {
  const result = projectSpeech(timeline, assets, samples);
  assert.deepEqual(
    result.captions.map((item) => item.text),
    ['甲', '乙', '甲']
  );
  assert.deepEqual(
    result.words.map((word) => [word.asset, word.sourceStart, Math.round(word.start * 30)]),
    [
      ['one', 1.2, 6],
      ['two', 0.6, 108],
      ['alias', 1.2, 186],
    ]
  );
  assert.equal(new Set(result.captions.map((item) => item.id)).size, 3);
  const pauses = pauseCandidates(result.captions, createTimeMap(undefined, 9), result);
  assert.deepEqual(
    pauses.map((pause) => [pause.index, Math.round(pause.duration * 30), pause.measured]),
    [
      [0, 36, true],
      [1, 24, true],
    ]
  );
  const fast = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] }, 9);
  assert.deepEqual(
    pauseCandidates(result.captions, fast, result).map((item) => item.index),
    [0]
  );
  assert.equal(samples.get('a').words[0].start, 1.2);
});
test('叠化按中点交接，重叠原声和无声素材均不能冒充已验证的停顿', () => {
  const input = { ...timeline, clips: [clip('one', 0, 90, 30), { ...clip('two', 75), fade_in: 15 }] };
  const merged = projectSpeech(input, assets, samples);
  assert.ok(merged.captions[0].end <= 83 / 30 && merged.captions[1].start >= 83 / 30);
  assert.ok(
    !pauseCandidates(merged.captions, createTimeMap(undefined, 6), merged).some((item) => item.measured)
  );
  const partial = projectSpeech(
    { ...timeline, clips: [clip('one', 0), clip('silent', 90), clip('two', 180)] },
    assets,
    samples
  );
  assert.equal(partial.skipped, 1);
  assert.equal(pauseCandidates(partial.captions, createTimeMap(undefined, 9), partial)[0].measured, false);
});
test('无 token、零时长、单个整句 token 保持粗定位，异常时码拒绝回填', () => {
  for (const tokens of [undefined, [], [{ text: '整句话', offsets: { from: 0, to: 1000 } }]]) {
    const parsed = parseWhisperJson({
      transcription: [{ text: '整句话', offsets: { from: 0, to: 1000 }, tokens }],
    });
    assert.equal(parsed.words[0].level, 'segment');
    assert.equal(parsed.words[0].text, '整句话');
  }
  const parsed = parseWhisperJson({
    transcription: [
      {
        tokens: [
          { text: '你', offsets: { from: 10, to: 10 } },
          { text: '好', offsets: { from: 20, to: 510 } },
        ],
      },
    ],
  });
  assert.deepEqual(
    parsed.words.map((item) => item.level),
    ['segment', 'token']
  );
  assert.throws(() => readSpeech({ words: [{ start: -1, end: 2, text: '假' }], captions: [], silence: [] }));
  assert.throws(() => readSpeech({ words: [], captions: [{ start: 1, end: 0, text: '假' }], silence: [] }));
});
test('本地转写启用与模型匹配的声学对齐，保留自动语言识别', () => {
  const args = whisperArgs({ model: WHISPER_MODEL.name, audio: 'voice.wav', prefix: 'speech' });
  assert.ok(args.includes('-nfa') && args.includes('-dtw'));
  assert.equal(args[args.indexOf('-dtw') + 1], 'small');
  assert.equal(args[args.indexOf('-l') + 1], 'auto');
});

test('小模型缺少 DTW 时退回原词时码，不使用放大模型的时间点', () => {
  const args = whisperArgs({ model: 'ggml-base.bin', audio: 'voice.wav', prefix: 'speech' });
  assert.ok(!args.includes('-dtw') && !args.includes('-nfa'));
  const result = buildTranscript(
    parseWhisperJson(
      {
        transcription: [
          {
            text: '你好',
            offsets: { from: 1000, to: 1800 },
            tokens: [{ text: '你好', offsets: { from: 1000, to: 1800 }, t_dtw: 3600 }],
          },
        ],
      },
      5
    )
  );
  assert.equal(result.captions[0].start, 1);
  assert.equal(result.captions[0].end, 1.8);
});

test('长片头后按声学位置回填整句，保留标点，第二个识别窗口沿用绝对时间', () => {
  const first = {
    text: '你好！',
    offsets: { from: 0, to: 1000 },
    tokens: [
      { text: '你', offsets: { from: 20, to: 500 }, t_dtw: 996 },
      { text: '好', offsets: { from: 500, to: 900 }, t_dtw: 1030 },
      { text: '！', offsets: { from: 900, to: 1000 }, t_dtw: -1 },
    ],
  };
  const second = {
    text: '再见',
    offsets: { from: 30000, to: 31000 },
    tokens: [
      { text: '再', offsets: { from: 30000, to: 30500 }, t_dtw: 3980 },
      { text: '见', offsets: { from: 30500, to: 31000 }, t_dtw: 4020 },
    ],
  };
  const result = buildTranscript(parseWhisperJson({ transcription: [first, second] }));
  assert.deepEqual(
    result.captions.map((row) => row.text),
    ['你好！', '再见']
  );
  assert.ok(result.captions[0].start >= 9.7 && result.captions[0].end < 11);
  assert.ok(result.captions[1].start >= 39.5 && result.captions[1].end < 41);
  assert.ok(result.words.every((word) => word.level === 'segment'));
});

test('孤立的极低置信片尾和卡在文件终点的重复时间不能生成新停顿', () => {
  const line = {
    text: '好',
    offsets: { from: 100, to: 500 },
    tokens: [{ text: '好', offsets: { from: 100, to: 500 }, t_dtw: 25, p: 0.99 }],
  };
  for (const tail of [
    {
      text: '误',
      offsets: { from: 24900, to: 25560 },
      tokens: [{ text: '误', offsets: { from: 24900, to: 25560 }, t_dtw: 2554, p: 0.01 }],
    },
    {
      text: '重复',
      offsets: { from: 29720, to: 30020 },
      tokens: [
        { text: '重', offsets: { from: 29720, to: 29800 }, t_dtw: 3000, p: 0.01 },
        { text: '复', offsets: { from: 29800, to: 30020 }, t_dtw: 3000, p: 0.98 },
      ],
    },
  ]) {
    const result = buildTranscript(parseWhisperJson({ transcription: [line, tail] }, 30.02));
    assert.equal(result.captions.length, 1);
    assert.equal(result.text, '好');
    assert.equal(result.reviewRanges.length, 1);
    assert.ok(result.reviewRanges[0].start >= 24 && result.reviewRanges[0].end <= 30.02);
  }
});

test('同点堆叠的词只按句定位，待核对区间跟随源入点且不能作为停顿', () => {
  const raw = {
    transcription: [
      {
        text: '一起说',
        offsets: { from: 1100, to: 1900 },
        tokens: ['一', '起', '说'].map((text) => ({ text, offsets: { from: 1100, to: 1900 }, t_dtw: 270 })),
      },
    ],
  };
  const result = buildTranscript(parseWhisperJson(raw, 5));
  assert.deepEqual(result.words, [{ start: 1.1, end: 1.9, text: '一起说', level: 'segment' }]);
  const source = readSpeech({ ...result, silence: [] });
  const projected = projectSpeech(
    { ...timeline, clips: [clip('one', 0, 90, 30)] },
    assets,
    new Map([['a', source]])
  );
  assert.equal(projected.unverified[0].reason, 'alignment_unchecked');
  assert.ok(projected.unverified[0].start <= 3 && projected.unverified[0].end >= 51);
  assert.equal(projected.skipped, 0);
});

test('前句对齐后，后句的词区间反向时仍使用有效声学位置', () => {
  const raw = {
    transcription: [
      {
        text: '开始',
        offsets: { from: 0, to: 1000 },
        tokens: [
          { text: '开', offsets: { from: 0, to: 500 }, t_dtw: 900 },
          { text: '始', offsets: { from: 500, to: 1000 }, t_dtw: 950 },
        ],
      },
      {
        text: '继续',
        offsets: { from: 4000, to: 7000 },
        tokens: [
          { text: '继', offsets: { from: 4000, to: 3530 }, t_dtw: 1300 },
          { text: '续', offsets: { from: 5000, to: 7000 }, t_dtw: 1518 },
        ],
      },
    ],
  };
  const result = buildTranscript(parseWhisperJson(raw, 28));
  assert.equal(result.captions.length, 2);
  assert.ok(result.captions[1].start > 12.5 && result.captions[1].end > 15);
  assert.equal(result.words[1].level, 'segment');
  assert.doesNotThrow(() => readSpeech({ ...result, silence: [] }));
});

test('时码待核对区间不会作为已测静音供自动试剪', () => {
  const source = readSpeech({
    captions: [
      { start: 0, end: 1, text: '前句' },
      { start: 2, end: 3, text: '后句' },
    ],
    words: [
      { start: 0, end: 1, text: '前句', level: 'token' },
      { start: 2, end: 3, text: '后句', level: 'token' },
    ],
    silence: [{ start: 1, end: 2 }],
    reviewRanges: [{ start: 1.4, end: 1.8 }],
  });
  const result = projectSpeech(
    { ...timeline, clips: [clip('one', 0, 90)] },
    assets,
    new Map([['a', source]])
  );
  assert.deepEqual(
    result.unverified.map((span) => [span.reason, span.start, span.end]),
    [['alignment_unchecked', 42, 54]]
  );
  assert.equal(result.skipped, 0);
  const pauses = pauseCandidates(result.captions, createTimeMap(undefined, 3), result);
  assert.equal(pauses[0].measured, false);
  assert.equal(pauseCandidates(result.captions, createTimeMap(undefined, 3)).length, 1);
});

test('缺少实测或仅有整句证据的间隔只能试听，重算不篡改原文', () => {
  const fallback = new Map(samples);
  fallback.set('b', speech('乙', 0.6, 2.4, [], 'segment'));
  const result = projectSpeech(timeline, assets, fallback);
  assert.ok(
    pauseCandidates(result.captions, createTimeMap(undefined, 9), result).every((item) => !item.measured)
  );
  const manual = result.captions.map((item) => ({ ...item, text: '已校对' }));
  pauseCandidates(manual, createTimeMap(undefined, 9), result);
  assert.equal(manual[0].text, '已校对');
  assert.equal(result.captions[0].text, '甲');
});

test('裁去片头后只显示实际在用的词，跨剪点的词不能带来确定的静音证据', () => {
  const source = readSpeech({
    captions: [{ start: 0, end: 3, text: '昨天今天明天' }],
    words: [
      { start: 0, end: 0.8, text: '昨天', level: 'token' },
      { start: 0.95, end: 1.4, text: '今天', level: 'token' },
      { start: 1.6, end: 2.8, text: '明天', level: 'token' },
    ],
    silence: [],
  });
  const result = projectSpeech(
    { ...timeline, clips: [clip('one', 0, 60, 30)] },
    assets,
    new Map([['a', source]])
  );
  assert.deepEqual(
    result.captions.map((item) => item.text),
    ['今天明天']
  );
  assert.equal(result.words[0].sourceStart, 0.95);
  assert.equal(result.words[0].start, 0);
  assert.equal(result.words[0].level, 'segment');
  assert.equal(result.words[1].level, 'token');
});

test('跨素材叠化的字幕按中点换句，同一素材连续分割不重复整句', () => {
  const first = speech('第一句', 0, 3, [], 'segment');
  const second = speech('第二句', 0, 3, [], 'segment');
  const input = { ...timeline, clips: [clip('one', 0), { ...clip('two', 75), fade_in: 15 }] };
  const result = projectSpeech(
    input,
    assets,
    new Map([
      ['a', first],
      ['b', second],
    ])
  );
  assert.equal(Math.round(result.captions[0].end * 30), 83);
  assert.equal(Math.round(result.captions[1].start * 30), 83);
  assert.equal(result.captions[0].end, result.captions[1].start);
  const split = { ...timeline, clips: [clip('one', 0, 40), clip('one', 40, 50, 40)] };
  assert.equal(projectSpeech(split, assets, new Map([['a', first]])).captions.length, 1);
});

export function invoke(command, args) {
  return window.__TAURI__.core.invoke(command, args);
}

test('桌面回执按本次请求与任务归属隔离，取消后忽略迟到结果并释放订阅', async () => {
  const { runScopedMedia } = await import('@/lib/scopedMedia');
  let unlisten = 0;
  const commands = [];
  let onEvent, requestId;
  const controller = new AbortController();
  const job = { kind: 'transcribe', workspaceId: 'fixture', asset: { kind: 'video', asset_id: 'one' } };
  globalThis.window = {
    __TAURI__: {
      event: {
        listen: async (name, handler) => {
          assert.ok(name.startsWith('transcript-'));
          onEvent = handler;
          return () => unlisten++;
        },
      },
      core: {
        invoke: async (name, args) => {
          commands.push(name);
          if (name === 'cancel_render') {
            assert.equal(args.requestId, requestId);
            onEvent({ payload: { requestId, task_id: 'task', type: 'transcript', text: '过期结果' } });
            return;
          }
          requestId = args.job.requestId;
          onEvent({
            payload: { requestId: 'foreign', task_id: 'task', type: 'transcript', text: '其他窗口' },
          });
          if (commands.length === 1) {
            onEvent({ payload: { requestId, task_id: 'task', type: 'transcript', text: '本人' } });
          } else if (commands.length === 2) {
            controller.abort();
          } else {
            onEvent({ payload: { requestId, task_id: 'wrong', type: 'transcript' } });
          }
          return 'task';
        },
      },
    },
  };
  try {
    assert.equal((await runScopedMedia(job, controller.signal, () => {})).text, '本人');
    assert.equal(await runScopedMedia(job, controller.signal, () => {}), undefined);
    await assert.rejects(
      runScopedMedia(job, new AbortController().signal, () => {}),
      /转写未完成/
    );
    assert.deepEqual(commands, ['start_render', 'start_render', 'cancel_render', 'start_render']);
    assert.equal(unlisten, 3);
  } finally {
    delete globalThis.window;
  }
});

test('仅为当前转写回执显示模型下载、校验或磁盘提示，不转发原始错误', async () => {
  const { runScopedMedia } = await import('@/lib/scopedMedia');
  const job = { kind: 'transcribe', workspaceId: 'fixture', asset: { kind: 'video', asset_id: 'one' } };
  let onEvent;
  try {
    for (const [task, reason, expected] of [
      ['task', 'download', /检查网络.*组件管理/],
      ['task', 'integrity', /校验失败.*组件管理/],
      ['task', 'storage', /磁盘空间/],
      ['task', 'unknown', /本地转写未完成/],
      ['other', 'download', /本地转写未完成/],
    ]) {
      globalThis.window = {
        __TAURI__: {
          event: {
            listen: async (_, handler) => {
              onEvent = handler;
              return () => {
                onEvent = undefined;
              };
            },
          },
          core: {
            invoke: async (_, { job }) => {
              onEvent({
                payload: {
                  requestId: job.requestId,
                  task_id: task,
                  type: 'error',
                  modelError: reason,
                  message: 'private',
                },
              });
              return 'task';
            },
          },
        },
      };
      await assert.rejects(
        runScopedMedia(job, new AbortController().signal, () => {}),
        (error) => {
          assert.match(error.message, expected);
          assert.doesNotMatch(error.message, /private/);
          return true;
        }
      );
      assert.equal(onEvent, undefined);
    }
  } finally {
    delete globalThis.window;
  }
});

test('正常分段不能掩盖损坏分段，缺失和反向词时码不伪造零秒字幕', () => {
  const valid = { text: '第一句', offsets: { from: 0, to: 400 } };
  for (const broken of [
    { text: '第二句', offsets: { from: 500, to: 20 } },
    { tokens: [{ text: '第二句' }] },
    { tokens: [{ text: '第二句', offsets: { from: 500, to: 20 } }] },
    { tokens: [{ text: '第二句', offsets: { from: -1, to: 300 } }] },
    { tokens: [{ text: '第二句', offsets: { from: null, to: 300 } }] },
  ])
    assert.throws(() => buildTranscript(parseWhisperJson({ transcription: [valid, broken] })));
  const coarse = parseWhisperJson({ transcription: [{ ...valid, tokens: [{ text: '第一句' }] }] });
  assert.deepEqual(coarse.words, [{ text: '第一句', start: 0, end: 0.4, level: 'segment' }]);
});

test('原稿只认对应片段的素材和源入点，连续分割可合并，换版、裁字和重复使用需复核', async () => {
  const { reviewLines } = await import('@/domain/editReview');
  const media = { ...assets, one: { ...assets.one, sha256: 'a'.repeat(64) } };
  const input = {
    ...timeline,
    clips: [clip('one', 0, 30, 30), clip('one', 30, 60, 60)],
    originals: [
      {
        number: 1,
        slot: 'one',
        sha256: media.one.sha256,
        projectId: 'p',
        segmentId: 's',
        versionId: 'v',
        text: '三十元',
        start: 30,
        end: 120,
      },
    ],
  };
  const review = () => {
    const speech = projectSpeech(input, media, new Map([['a'.repeat(64), samples.get('a')]]));
    return reviewLines(input, media, speech.captions, speech, false).segments[0];
  };
  assert.equal(review().kind, 'script_number_difference');
  input.clips[0].in++;
  assert.equal(review().kind, 'script_unchecked');
  input.clips[0].in--;
  input.clips.push(clip('one', 90, 90, 30));
  assert.equal(review().kind, 'script_unchecked');
  input.clips.pop();
  media.one.sha256 = 'c'.repeat(64);
  assert.equal(review().kind, 'script_unchecked');
});

test('叠化分段按中点归属台词，原稿仍逐段核对而不放宽到相邻段', async () => {
  const { reviewLines } = await import('@/domain/editReview');
  const media = {
    one: { ...assets.one, sha256: 'a'.repeat(64) },
    two: { ...assets.two, sha256: 'b'.repeat(64) },
  };
  const input = {
    ...timeline,
    clips: [clip('one', 0, 120, 0), { ...clip('two', 114, 120, 0), fade_in: 6 }],
    originals: [
      {
        number: 1,
        slot: 'one',
        sha256: media.one.sha256,
        projectId: 'p',
        segmentId: 's1',
        versionId: 'v',
        text: '甲',
        start: 0,
        end: 120,
      },
      {
        number: 2,
        slot: 'two',
        sha256: media.two.sha256,
        projectId: 'p',
        segmentId: 's2',
        versionId: 'v',
        text: '乙',
        start: 0,
        end: 120,
      },
    ],
  };
  const sources = new Map([
    ['a'.repeat(64), samples.get('a')],
    ['b'.repeat(64), samples.get('b')],
  ]);
  const captions = [
    { id: 'segment_1', start: 0, end: 3.9, text: '甲' },
    { id: 'segment_2', start: 3.9, end: 7.8, text: '乙' },
  ];
  const review = () =>
    reviewLines(input, media, captions, projectSpeech(input, media, sources), false).segments;
  assert.deepEqual(
    review().map((row) => [row.linked, row.kind, row.spoken]),
    [
      [true, undefined, '甲'],
      [true, undefined, '乙'],
    ]
  );
  assert.deepEqual(
    review().map((row) => row.subtitles),
    [[captions[0]], [captions[1]]]
  );
  input.originals[0].text = '乙';
  assert.equal(review()[0].kind, 'script_wording_difference');
  input.originals[0].text = '三十元';
  sources.set(media.one.sha256, speech('十三元', 0.5, 2, []));
  sources.delete(media.two.sha256);
  assert.deepEqual(
    review().map((row) => row.kind),
    ['script_number_difference', 'script_unchecked']
  );
  sources.set(media.two.sha256, samples.get('b'));
  sources.set(media.one.sha256, readSpeech({ noSpeech: true, words: [], captions: [], silence: [] }));
  assert.deepEqual(
    review().map((row) => row.kind),
    ['script_unchecked', undefined]
  );
  input.clips[1].fade_in = 0;
  assert.deepEqual(
    review().map((row) => row.kind),
    ['script_unchecked', 'script_unchecked']
  );
});

test('口播数量按常用省略读法折算，一百五等于 150 而不是 105', async () => {
  const { reviewLines } = await import('@/domain/editReview');
  const sha256 = 'a'.repeat(64);
  const media = { one: { kind: 'video', asset_id: 'a', path: '/a', has_audio: true, duration: 5, sha256 } };
  const review = (script, heard) => {
    const input = {
      ...emptyTimeline(),
      clips: [clip('one', 0, 90, 0)],
      originals: [
        {
          number: 1,
          slot: 'one',
          sha256,
          projectId: 'p',
          segmentId: 's',
          versionId: 'v',
          text: script,
          start: 0,
          end: 90,
        },
      ],
    };
    const speech = {
      captions: [{ id: 'speech_0_0', start: 1, end: 2, text: heard }],
      words: [],
      silence: [],
      skipped: 0,
      unverified: [],
    };
    return reviewLines(input, media, [], speech, false).segments[0].kind;
  };
  assert.equal(review('150', '一百五'), undefined);
  assert.equal(review('一千五', '1500'), undefined);
  assert.equal(review('105', '一百五'), 'script_number_difference');
  assert.equal(review('一百五十', '150'), undefined);
});

test('原稿和字幕独立核对负号、百分号、零位、小数、万和亿', async () => {
  const { reviewLines } = await import('@/domain/editReview');
  const sha256 = 'a'.repeat(64);
  const media = { one: { ...assets.one, sha256 } };
  const compare = (text, heard) => {
    const input = {
      ...emptyTimeline(),
      clips: [clip('one', 0)],
      originals: [{ slot: 'one', sha256, start: 0, end: 90, text }],
    };
    const projected = projectSpeech(input, media, new Map([[sha256, speech(heard, 0.5, 2, [])]]));
    const result = reviewLines(input, media, [{ ...projected.captions[0], text }], projected, false);
    return [result.segments[0].kind, result.lines[0].kind];
  };
  for (const pair of [
    ['-5度', '5度'],
    ['上涨30％', '上涨30'],
    ['一万', '一千'],
    ['-0.5', '0.5'],
    ['- 5', '5'],
    ['30 %', '30'],
    ['一百零五', '一百五'],
  ]) {
    assert.deepEqual(compare(...pair), ['script_number_difference', 'number_difference'], pair.join(' / '));
  }
  for (const pair of [
    ['三十点五元', '30.5元'],
    ['一百零五', '105'],
    ['一千零五十', '1050'],
    ['一万', '10000'],
    ['一万五', '15000'],
    ['一万零五', '10005'],
    ['两亿零三万', '200030000'],
    ['负五度', '−5度'],
    ['百分之十三', '13%'],
    ['２０２６年', '二〇二六年'],
  ]) {
    assert.deepEqual(compare(...pair), [undefined, undefined], pair.join(' / '));
  }
  assert.deepEqual(compare('增长30%', '减少30%'), ['script_wording_difference', 'wording_difference']);
});

test('同段试听按实际切口投影，包含前刀累计缩短、保留和片尾边界', async () => {
  const { comparisonRange } = await import('@/domain/editReview');
  const result = {
    sourceFrames: 240,
    frames: 200,
    rows: [
      { status: 'passed', attempts: [{ start: 10, end: 30 }] },
      { status: 'preserved', attempts: [{ start: 80, end: 90 }] },
      {
        status: 'repaired',
        attempts: [
          { start: 180, end: 220 },
          { start: 190, end: 210 },
        ],
      },
    ],
  };
  assert.deepEqual(comparisonRange(result, 0, 42), { original: [0, 42], candidate: [0, 22] });
  assert.deepEqual(comparisonRange(result, 62, 108), { original: [62, 108], candidate: [42, 88] });
  assert.deepEqual(comparisonRange(result, 165, 257), { original: [165, 240], candidate: [145, 200] });
});

test('重开工程只恢复绑定素材的完整实录，缺失或损坏不影响原稿和手改字幕', async () => {
  const { restoredSpeech } = await import('@/domain/timelineSpeech');
  const { readOriginals } = await import('@/domain/editReview');
  const sha256 = 'c'.repeat(64),
    files = { one: { ...assets.one, sha256 } };
  const original = {
    slot: 'asset_1',
    projectId: 'p',
    versionId: 'version1',
    number: 1,
    segmentId: 's',
    start: 0,
    end: 90,
    text: '单价三十元',
    sha256,
  };
  const snapshot = JSON.parse(
    JSON.stringify({
      originals: [original],
      captions: [{ text: '手改字幕' }],
      speech: { [sha256]: samples.get('a') },
    })
  );
  assert.deepEqual(readOriginals(snapshot.originals), [original]);
  assert.throws(() => readOriginals([original, original]));
  assert.throws(() => readOriginals([{ ...original, start: -1 }]));
  assert.equal(readOriginals(undefined), undefined);
  assert.deepEqual(restoredSpeech(snapshot.speech, files).sources.get(sha256), samples.get('a'));
  for (const bad of [{}, { [sha256]: {} }, { ['b'.repeat(64)]: samples.get('a') }]) {
    assert.equal(restoredSpeech(bad, files).sources.size, 0);
    assert.equal(snapshot.captions[0].text, '手改字幕');
    assert.equal(snapshot.originals[0].text, original.text);
  }
});

test('Medium 转写使用对应时码对齐和用户的本机术语，不接受重复或空白', () => {
  const options = { model: MEDIUM_MODEL.name, audio: 'local.wav', prefix: 'out', language: 'zh' };
  const args = whisperArgs({ ...options, terms: ['河南省', '方言'] });
  assert.equal(args[args.indexOf('-dtw') + 1], 'medium');
  assert.equal(args[args.indexOf('--prompt') + 1], '河南省、方言');
  assert.ok(args.includes('--carry-initial-prompt'));
  for (const terms of [[''], ['词', '词'], ['a'.repeat(25)], ['a\nb']])
    assert.throws(() => whisperArgs({ ...options, terms }));
});

test('方言提示只增强本机转写提示，不切换模型，并限制提示长度', () => {
  const options = { model: MEDIUM_MODEL.name, audio: 'local.wav', prefix: 'out', language: 'zh' };
  const args = whisperArgs({ ...options, dialect: '河南', terms: ['南阳市', '唐河县'] });
  const prompt = args[args.indexOf('--prompt') + 1];
  assert.match(prompt, /河南口音/);
  assert.match(prompt, /南阳市，唐河县/);
  assert.ok(args.includes('--carry-initial-prompt'));
  assert.equal(args[args.indexOf('-dtw') + 1], 'medium');
  assert.throws(() => whisperArgs({ ...options, dialect: ' 河南' }));
  assert.throws(() => whisperArgs({ ...options, dialect: '河'.repeat(25) }));
  assert.ok(whisperArgs({ ...options, terms: Array.from({ length: 24 }, (_, index) => '词' + index) }));
});

test('精剪保留逐词低能量证据，按入点、复用与剪辑偏移投影，缺失证据时不借用普通静音', () => {
  const a = readSpeech({
    ...samples.get('a'),
    quietEdges: [
      { start: 0.8, end: 1.15 },
      { start: 2, end: 2.4 },
    ],
  });
  const source = new Map([
    ['a', a],
    ['b', samples.get('b')],
  ]);
  const result = projectSpeech(timeline, assets, source);
  assert.deepEqual(
    result.quietEdges.map((gap) => [Math.round(gap.start * 100), Math.round(gap.end * 100)]),
    [
      [0, 15],
      [100, 140],
      [600, 615],
      [700, 740],
    ]
  );
  assert.deepEqual(projectSpeech(timeline, assets, samples).quietEdges, undefined);
  assert.deepEqual(result.silence, projectSpeech(timeline, assets, samples).silence);
  for (const quietEdges of [
    true,
    [{ start: 0, end: 0 }],
    [
      { start: 1, end: 2 },
      { start: 1.8, end: 3 },
    ],
    [{ start: 1, end: Infinity }],
  ])
    assert.throws(() => readSpeech({ ...samples.get('a'), quietEdges }));
});

test('源片不连续时，不能把剪点两边的短暂低能量拼成足够长的静音证据', () => {
  const a = readSpeech({ ...samples.get('a'), quietEdges: [{ start: 3.94, end: 4 }] });
  const b = readSpeech({ ...samples.get('b'), quietEdges: [{ start: 0, end: 0.05 }] });
  const result = projectSpeech(
    { ...timeline, clips: timeline.clips.slice(0, 2) },
    assets,
    new Map([
      ['a', a],
      ['b', b],
    ])
  );
  assert.equal(result.quietEdges.length, 2);
  assert.equal(result.quietEdges[0].end, 3);
  assert.equal(result.quietEdges[1].start, 3);
});

test('口播字幕达到长度限制时优先在逗号、呼吸停顿和转折处换行，不改变实录或词级边界', async () => {
  const { buildCaptions } = await import('../../packages/renderer/transcribe.cjs');
  const phrases = ['我们先介绍主轨，', '接下来检查字幕'];
  const samples = Array.from(phrases.join(''), (text, i) => ({
    text,
    start: i * 0.2,
    end: i * 0.2 + 0.18,
    level: 'token',
  }));
  const before = structuredClone(samples);
  const captions = buildCaptions(samples, { maxChars: 10 });
  assert.deepEqual(
    captions.map((x) => x.text),
    phrases
  );
  assert.equal(captions[1].start, samples[phrases[0].length].start);
  assert.deepEqual(samples, before);
  const speech = samples
    .filter((w) => w.text !== '，')
    .map((w, i) => ({ ...w, start: w.start + (i >= 7 ? 0.16 : 0), end: w.end + (i >= 7 ? 0.16 : 0) }));
  assert.deepEqual(
    buildCaptions(speech, { maxChars: 10 }).map((x) => x.text),
    ['我们先介绍主轨', '接下来检查字幕']
  );
  const continuous = Array.from('這是主畫面但是我們還要檢查聲音', (text, i) => ({
    text,
    start: i * 0.2,
    end: (i + 1) * 0.2,
    level: 'token',
  }));
  assert.deepEqual(
    buildCaptions(continuous, { maxChars: 10 }).map((x) => x.text),
    ['這是主畫面', '但是我們還要檢查聲音']
  );
});

test('时长限制回退时不截断数字和量词，不拆多字符词，不在逐词层添加不存在的字', async () => {
  const { buildCaptions } = await import('../../packages/renderer/transcribe.cjs');
  const words = ['本次', '一共', '需要', '1', '2', '0', '秒', '时间'].map((text, i) => ({
    text,
    start: i * 0.4,
    end: i * 0.4 + 0.38,
    level: 'token',
  }));
  const result = buildCaptions(words, { maxChars: 8 });
  // 逐个报数时原转写在数字之间留空格，不能自行改写数值或将单位挤到下一句。
  assert.deepEqual(
    result.map((x) => x.text),
    ['本次一共需要', '1 2 0秒时间']
  );
  assert.equal(result[1].start, words[3].start);
  const byDuration = buildCaptions(words, { maxSeconds: 1.9 });
  assert.ok(byDuration.some((c) => c.text.includes('1 2 0秒')));
});

test('快速列举中的顿号不抢走后面的换气点，保持同组名词连续', async () => {
  const { buildCaptions } = await import('../../packages/renderer/transcribe.cjs');
  const words = ['今天', '介绍', '灯光、', '录音、', '剪辑', '然后', '开始'].map((text, i) => ({
    text,
    start: i + (i >= 5 ? 0.34 : 0),
    end: i + 1 + (i >= 5 ? 0.34 : 0),
  }));
  assert.deepEqual(
    buildCaptions(words, { maxChars: 14, maxSeconds: 10 }).map((x) => x.text),
    ['今天介绍灯光、录音、剪辑', '然后开始']
  );
});
