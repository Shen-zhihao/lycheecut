// 独立审片只处理当前工程或候选，不创建试剪、不触发云端，也不把时码失效当成审片通过。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { mltRuntime } from '../../packages/renderer/media-encoding.cjs';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { transcriptSource } from '../src/domain/multitrack/index.ts';
import { measureMovie } from '../../packages/renderer/wholeReview.cjs';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@/native') return { shortCircuit: true, url: import.meta.url };
    if (!name.startsWith('@/')) return next(name, context);
    const base = '../src/' + name.slice(2);
    const module = new URL(base + '.ts', import.meta.url);
    return next(
      existsSync(module) ? module.href : new URL(base + '/index.ts', import.meta.url).href,
      context
    );
  },
});
after(() => hooks.deregister());
export function invoke(name, args) {
  return window.__TAURI__.core.invoke(name, args);
}

const clip = {
  id: 'clip',
  track: 'v1',
  asset: 'main',
  in: 0,
  start: 0,
  duration: 90,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
const root = fileURLToPath(new URL('../../', import.meta.url));
const binary = (name) => {
  const file = join(root, 'client/build/resources/bin', name + (process.platform === 'win32' ? '.exe' : ''));
  return existsSync(file) ? file : name;
};
const ffmpeg = process.env.LIKEAI_FFMPEG || binary('ffmpeg');
const ffprobe = process.env.LIKEAI_FFPROBE || binary('ffprobe');
let unavailable;
try {
  mltRuntime();
  for (const file of [ffmpeg, ffprobe]) execFileSync(file, ['-version'], { stdio: 'ignore' });
} catch (reason) {
  if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1') throw reason;
  unavailable = '缺少本机媒体组件';
}
function fixture() {
  const assets = {
    main: { kind: 'video', path: 'sample.mp4', sha256: 'a'.repeat(64), duration: 3, has_audio: true },
  };
  const timeline = { ...emptyTimeline(), width: 160, height: 90, clips: [{ ...clip }] };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const captions = [
    { id: 'first', start: 0, end: 1, text: '三十元' },
    { id: 'second', start: 1, end: 2, text: '结论' },
  ];
  const speech = {
    captions: [{ ...captions[0], text: '十三元' }, captions[1]],
    words: [],
    silence: [],
    unverified: [],
  };
  timeline.originals = [
    {
      number: 1,
      slot: 'main',
      sha256: assets.main.sha256,
      projectId: 'p',
      segmentId: 's',
      versionId: 'v',
      text: '三十元结论',
      start: 0,
      end: 90,
    },
  ];
  return {
    timeline,
    assets,
    editing: normalizeEditing({ captions }),
    speech,
    timeMap: createTimeMap(undefined, 3),
    editorRevision: 'rev',
    editorProject: { workspaceId: 'ws' },
    compose(_, version) {
      const target = version ?? this;
      return { kind: 'timeline', timeline: target.timeline, editing: target.editing, assets: this.assets };
    },
  };
}
const evidence = {
  frames: 90,
  audioSamples: 144000,
  visual: [],
  visualTruncated: false,
  quiet: [],
  quietTruncated: false,
};
const all = { kind: 'all' };
const load = () => import('@/pages/smartEdit/lib/skillReview');

const provider = {
  id: 'test',
  name: '已选模型',
  model: 'example-chat',
  enabled: true,
  has_api_key: true,
  base_url: 'https://example.invalid/v1',
  provider_type: 'openai-compatible',
};

function modelBridge(context) {
  const calls = [];
  const bridge = { providers: [provider], reply: { ok: true, content: '["r1"]' }, calls };
  globalThis.window = {
    dispatchEvent() {},
    __TAURI__: {
      core: {
        async invoke(name, args) {
          if (name === 'list_llm_providers') return bridge.providers;
          assert.equal(name, 'complete_llm_edit');
          calls.push(args.input);
          return bridge.reply;
        },
      },
    },
  };
  context.after(() => {
    delete globalThis.window;
  });
  return bridge;
}

test('AI 复核未获授权、模型停用、确认时换连接或报告失效都不得发请求', async (context) => {
  const bridge = modelBridge(context);
  const { prepareReview, readReview, requestReviewPriority } = await load();
  const report = readReview(prepareReview(fixture(), undefined, all), evidence);
  const task = new AbortController();
  const request = (confirm) => requestReviewPriority(report, confirm, task.signal, () => {});
  assert.equal(typeof requestReviewPriority, 'function');
  assert.equal((await request(async () => false)).phase, 'cancelled');
  for (const providers of [[], [{ ...provider, enabled: false }], [{ ...provider, has_api_key: false }]]) {
    bridge.providers = providers;
    assert.equal((await request(async () => true)).phase, 'unavailable');
  }
  bridge.providers = [provider];
  const changed = await request(async () => {
    bridge.providers = [{ ...provider, base_url: 'https://changed.invalid/v1' }];
    return true;
  });
  assert.equal(changed.phase, 'unavailable');
  await assert.rejects(
    request(async () => {
      task.abort();
      return true;
    }),
    { name: 'AbortError' }
  );
  assert.equal(bridge.calls.length, 0);
});

test('AI 复核只发送本轮临时编号、问题枚举和时长，保留原报告及本地分级', async (context) => {
  const bridge = modelBridge(context);
  const { prepareReview, readReview, requestReviewPriority } = await load();
  const report = readReview(prepareReview(fixture(), undefined, all), {
    ...evidence,
    visual: [{ kind: 'scene_change', startFrame: 8, endFrame: 9 }],
  });
  const before = structuredClone(report);
  const result = await requestReviewPriority(
    report,
    async (message) => {
      assert.match(message, /example-chat/);
      assert.match(message, /编号.*类型.*时长/);
      assert.match(message, /费用|计费/);
      assert.doesNotMatch(message, /十三元|三十元|结论/);
      assert.equal(bridge.calls.length, 0);
      return true;
    },
    context.signal,
    () => {}
  );
  assert.equal(result.phase, 'done');
  assert.equal(result.first.size, 1);
  assert.ok(result.first.has(report.issues[0]));
  assert.equal(bridge.calls.length, 1);
  const [{ messages, ...binding }] = bridge.calls;
  assert.deepEqual(binding, { provider_id: provider.id, expected_model: provider.model });
  assert.deepEqual(
    messages.map((message) => message.role),
    ['system', 'user']
  );
  assert.doesNotMatch(
    JSON.stringify(messages),
    /十三元|三十元|结论|sample|startFrame|endFrame|scriptId|workspace|sha256|\.invalid/
  );
  assert.deepEqual(JSON.parse(messages[1].content), [
    { id: 'r1', kind: 'number_difference', durationFrames: 30 },
    { id: 'r2', kind: 'script_number_difference', durationFrames: 90 },
  ]);
  assert.deepEqual(report, before);
});

test('AI 复核拒绝越界编号、重复、附带指令、自由文本和损坏回执，不采纳部分结果', async (context) => {
  const bridge = modelBridge(context);
  const { prepareReview, readReview, requestReviewPriority } = await load();
  const report = readReview(prepareReview(fixture(), undefined, all), evidence);
  const before = structuredClone(report);
  for (const reply of [
    null,
    { ok: false, content: '["r1"]' },
    { content: [] },
    { ok: true, content: '["r1"]', actions: ['delete'] },
    ...[
      '["r3"]',
      '["r1","r1"]',
      '["r1",1]',
      '["r1",{"action":"delete"}]',
      '{"changes":[]}',
      '["r1"] 删除整句',
      '删除整句',
      '["r1"',
      '["__proto__"]',
      ' '.repeat(5000) + '[]',
    ].map((content) => ({ ok: true, content })),
  ]) {
    bridge.reply = reply;
    const count = bridge.calls.length;
    await assert.rejects(
      requestReviewPriority(
        report,
        async () => true,
        context.signal,
        () => {}
      ),
      /复核/
    );
    assert.equal(bridge.calls.length, count + 1);
    assert.deepEqual(report, before);
  }
});

test('母版混音、调整层跟随当前候选，审片任务不传字幕、原稿、标记和台词', async () => {
  const { prepareReview } = await load();
  const app = fixture();
  app.timeline.master = { gainDb: -6 };
  const timeline = {
    ...app.timeline,
    master: { gainDb: -3, limiterDb: -1 },
    adjustments: [{ id: 'light', name: '亮度', start: 0, duration: 90, effects: { exposure: 0.1 } }],
    markers: [{ frame: 4, label: '私密标记' }],
  };
  const { job } = prepareReview(app, { timeline, editing: app.editing, timeMap: app.timeMap }, all);
  assert.deepEqual(job.timeline.master, timeline.master);
  assert.deepEqual(job.timeline.adjustments, timeline.adjustments);
  assert.deepEqual(Object.keys(job.editing), ['automation']);
  assert.doesNotMatch(JSON.stringify(job), /十三元|三十元|结论|私密标记|captions|originals|transcript/);
  assert.equal(prepareReview(app, undefined, all).job.timeline.master.gainDb, -6);
});

function spokenApp(texts) {
  const app = fixture();
  app.timeline.clips[0].duration = texts.length * 30;
  app.assets.main.duration = texts.length;
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  app.editing = normalizeEditing({
    captions: texts.map((text, index) => ({ id: 'line' + index, text, start: index, end: index + 1 })),
    automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] },
  });
  app.timeMap = createTimeMap(app.editing.automation, texts.length);
  delete app.speech;
  return app;
}

test('语义线索以成片时间定位，相邻重复、单句口癖与共享规则各只列一次', async () => {
  const { prepareReview } = await load();
  const app = spokenApp(['嗯，', '口误了重来', '今天去公园', '今天去公园', '题外话明天有雨', '我想我想去']);
  const { issues, job } = prepareReview(app, undefined, all);
  assert.deepEqual(
    issues.map(({ kind, startFrame, endFrame }) => [kind, startFrame, endFrame]),
    [
      ['possible_filler', 0, 15],
      ['possible_retake', 15, 30],
      ['possible_repeat', 45, 60],
      ['possible_tangent', 60, 75],
      ['possible_repeat', 75, 90],
    ]
  );
  assert.doesNotMatch(JSON.stringify(job), /公园|明天有雨|口误/);
});

test('语义线索不能借用选区外的下句、被跳过的字幕或失效时码', async () => {
  const { prepareReview } = await load();
  const app = spokenApp(['接下来我们要', '接下来我们要出发', '接下来我们要出发', '嗯', '今天今天下雨']);
  const select = (...ids) => ({ kind: 'captions', ids });
  const find = (scope) =>
    prepareReview(app, undefined, scope).issues.filter((item) => item.kind.startsWith('possible_'));
  assert.deepEqual(
    find(select('line0', 'line2', 'line4')).map((item) => [item.kind, item.startFrame]),
    [['possible_repeat', 60]]
  );
  assert.ok(find(select('line0', 'line1')).some((item) => item.kind === 'possible_retake'));
  app.timeline.clips = [
    { ...clip, duration: 15 },
    { ...clip, id: 'tail', in: 15, start: 15, duration: 135 },
  ];
  app.editing.captions[0].text = '嗯';
  assert.deepEqual(find({ kind: 'clip', id: 'clip' }), []);
  app.timeline.transcriptSource = 'old';
  assert.deepEqual(find(all), []);
});

test('同一源帧起句的不同字幕不能相互借用时长，完全相同的语义提示只列一次', async () => {
  const { prepareReview, readReview } = await load();
  const app = spokenApp(['嗯', '这里有额外说明', '今天今天下雨', '今天今天下雨']);
  app.editing.captions[1].start = 0.02;
  const report = readReview(prepareReview(app, undefined, all), {
    ...evidence,
    frames: 60,
    audioSamples: 96000,
  });
  assert.deepEqual(
    report.issues.filter((row) => row.kind === 'possible_filler').map((row) => row.endFrame),
    [15]
  );
  assert.equal(
    report.issues.filter((row) => row.kind === 'possible_repeat' && row.startFrame === 45).length,
    1
  );
});

const quality = {
  version: 1,
  score: 83,
  frames: 90,
  fps: 30,
  offset: 0,
  checks: ['picture', 'audio', 'sync', 'repeat'],
  truncated: true,
  issues: [
    { kind: 'black_frames', startFrame: 12, endFrame: 23, severity: 'warning' },
    { kind: 'long_silence', startFrame: 28, endFrame: 89, severity: 'review' },
    { kind: 'av_offset', startFrame: 0, endFrame: 4, severity: 'warning' },
    { kind: 'repeat_picture', startFrame: 41, endFrame: 48, severity: 'review' },
  ],
};

test('全片底片质检合并相交疑点并分级，普通静止和场景变化仅供参考', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  const visual = [
    { kind: 'black_frames', startFrame: 10, endFrame: 22 },
    { kind: 'static_picture', startFrame: 24, endFrame: 86 },
    { kind: 'scene_change', startFrame: 23, endFrame: 24 },
  ];
  const report = readReview(prepareReview(app, undefined, all), {
    ...evidence,
    visual: [...visual, visual[0]],
    quiet: [{ startFrame: 28, endFrame: 90 }],
    quality,
  });
  assert.deepEqual(report.quality.checks, ['picture', 'audio', 'sync', 'repeat']);
  assert.equal(report.quality.truncated, true);
  assert.equal(report.summary.coveredFrames, 90);
  const risks = report.issues.filter((item) => item.kind === 'black_frames');
  assert.deepEqual(
    risks.map((item) => [item.startFrame, item.endFrame, item.priority]),
    [[10, 23, 'urgent']]
  );
  assert.equal(report.issues.filter((item) => ['long_silence', 'quiet'].includes(item.kind)).length, 1);
  assert.deepEqual(
    report.issues.filter((item) => item.priority === 'info').map((item) => item.kind),
    ['scene_change', 'static_picture']
  );
  assert.ok(report.issues.some((item) => item.kind === 'av_offset' && item.priority === 'urgent'));
  assert.ok(report.issues.some((item) => item.kind === 'repeat_picture'));
  assert.ok(report.issues.every((item) => /[一-龥]/.test(item.advice)));
  assert.equal(report.summary.info, 2);
  assert.equal(report.summary.urgent + report.summary.review + report.summary.info, report.issues.length);
});

test('质检仅采纳本轮全片 30 帧零偏移摘要，局部审片不能带出全片分数或风险', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  for (const scope of [
    { kind: 'clip', id: 'clip' },
    { kind: 'captions', ids: ['first'] },
  ]) {
    const input = prepareReview(app, undefined, scope);
    const report = readReview(input, { ...evidence, quality });
    assert.equal(report.quality, undefined);
    assert.ok(!report.issues.some((item) => item.kind === 'av_offset'));
    assert.equal(report.summary.coveredFrames, scope.kind === 'clip' ? 90 : 30);
  }
  const input = prepareReview(app, undefined, all);
  const baseline = readReview(input, evidence);
  assert.equal(baseline.quality, undefined);
  for (const patch of [
    { frames: 91 },
    { offset: 1 },
    { fps: 60 },
    { checks: [] },
    { issues: [{ ...quality.issues[0], endFrame: 91 }] },
    { checks: ['picture', 'picture'] },
  ]) {
    const report = readReview(input, { ...evidence, quality: { ...quality, ...patch } });
    assert.equal(report.quality, undefined);
    assert.deepEqual(report.issues, baseline.issues);
    assert.match(report.unchecked.join(), /质检/);
  }
  assert.throws(() => readReview(input, { ...evidence, reviewKey: 'foreign' }), /版本|审片/);
});

test('同一音量骤降与普通留白合并，切点跳变不再重复列成镜头切换', async () => {
  const { prepareReview, readReview } = await load();
  const report = readReview(prepareReview(fixture(), undefined, all), {
    ...evidence,
    quiet: [{ startFrame: 30, endFrame: 37 }],
    visual: [
      { kind: 'scene_change', startFrame: 30, endFrame: 31 },
      { kind: 'cut_jump', startFrame: 29, endFrame: 31 },
      { kind: 'scene_change', startFrame: 72, endFrame: 73 },
    ],
    quality: {
      ...quality,
      issues: [{ kind: 'audio_drop', startFrame: 30, endFrame: 37, severity: 'review' }],
    },
  });
  assert.deepEqual(
    report.issues.filter((issue) => issue.startFrame >= 29).map((issue) => issue.kind),
    ['cut_jump', 'audio_drop', 'scene_change']
  );
});

test('变速后半句边界恰好落在同一输出帧，也不能展示片段外的原文', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  app.timeline.clips = [
    { ...clip, duration: 15 },
    { ...clip, id: 'rest', in: 15, start: 15, duration: 75 },
  ];
  app.editing.captions[0].end = 16 / 30;
  app.speech.captions[0].end = 16 / 30;
  app.editing.automation = { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] };
  app.timeMap = createTimeMap(app.editing.automation, 3);
  const input = prepareReview(app, undefined, { kind: 'clip', id: 'clip' });
  const report = readReview(input, { ...evidence, frames: 45, audioSamples: 72000 });
  assert.doesNotMatch(JSON.stringify(report), /十三元|三十元/);
});

test('没有停顿也单独比对实录、字幕和原稿，修字幕不能掩盖说错的数字', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  const before = JSON.stringify(app);
  const input = prepareReview(app, undefined, all);
  assert.equal(input.job.kind, 'review-timeline');
  assert.equal(input.job.schema_version, 1);
  assert.equal(input.job.output, undefined);
  assert.doesNotMatch(JSON.stringify(input.job), /十三元|三十元|结论/);
  const report = readReview(input, evidence);
  assert.equal(report.version, '工程');
  assert.deepEqual(report.coverage, [{ startFrame: 0, endFrame: 90 }]);
  assert.ok(report.issues.some((issue) => issue.kind === 'number_difference'));
  assert.ok(report.issues.some((issue) => issue.kind === 'script_number_difference'));
  assert.equal(JSON.stringify(app), before);
  app.editing.captions[0].text = '十三元';
  const updated = readReview(prepareReview(app, undefined, all), evidence);
  assert.equal(
    updated.issues.some((issue) => issue.kind === 'number_difference'),
    false
  );
  assert.ok(updated.issues.some((issue) => issue.kind === 'script_number_difference'));
});

test('已剪候选只用自己的画面和重投影实录，不能借用原版时码或扩大失效选区', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  const timeline = { ...app.timeline, clips: [{ ...clip, in: 30, duration: 60 }] };
  timeline.transcriptSource = transcriptSource(timeline, app.assets);
  const candidate = {
    timeline,
    editing: normalizeEditing({ captions: [{ id: 'second', start: 0, end: 1, text: '结论' }] }),
    timeMap: createTimeMap(undefined, 2),
  };
  const input = prepareReview(app, candidate, all);
  assert.equal(input.job.timeline.clips[0].in, 30);
  const result = readReview(input, { ...evidence, frames: 60, audioSamples: 96000 });
  assert.equal(result.version, '候选');
  assert.ok(result.unchecked.join().includes('实录'));
  assert.ok(!result.issues.some((issue) => issue.kind === 'number_difference'));
  assert.throws(() => prepareReview(app, candidate, { kind: 'captions', ids: ['first'] }), /选中|选区/);
  assert.throws(() => prepareReview(app, undefined, { kind: 'clip', id: 'other' }), /选中|选区/);
  assert.throws(() => readReview(input, evidence), /审片/);
});

test('不连续选句按成片帧限定，字幕越界和时码变化只提示，保留原文和时码', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  app.editing.captions.push({ id: 'third', start: 2, end: 3.4, text: '最后' });
  app.editing.automation = { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] };
  app.timeMap = createTimeMap(app.editing.automation, 3);
  const input = prepareReview(app, undefined, { kind: 'captions', ids: ['first', 'third'] });
  assert.deepEqual(input.job.coverage, [
    { startFrame: 0, endFrame: 15 },
    { startFrame: 30, endFrame: 45 },
  ]);
  const result = readReview(input, {
    ...evidence,
    frames: 45,
    audioSamples: 72000,
    visual: [{ kind: 'black_frames', startFrame: 15, endFrame: 30 }],
    quiet: [{ startFrame: 0, endFrame: 45 }],
  });
  assert.ok(!result.issues.some((issue) => issue.kind === 'black_frames'));
  assert.ok(result.issues.some((issue) => issue.kind === 'caption_bounds'));
  assert.deepEqual(
    result.issues.filter((item) => item.kind === 'quiet').map((item) => [item.startFrame, item.endFrame]),
    [
      [0, 15],
      [30, 45],
    ]
  );
  assert.equal(app.editing.captions[2].end, 3.4);
  app.editing.captions.pop();
  app.timeline.clips[0].duration = 88;
  app.timeMap = createTimeMap(app.editing.automation, 88 / 30);
  const changed = prepareReview(app, undefined, all);
  assert.throws(() => readReview(changed, { ...evidence, frames: 45, audioSamples: 72000 }), /审片/);
  assert.ok(
    readReview(changed, { ...evidence, frames: 44, audioSamples: 70400 })
      .unchecked.join()
      .includes('时码')
  );
});

test('无字幕、无实录、无声和空回执分别处理，损坏或越界的证据不得通过', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  app.editing.captions = [];
  assert.ok(
    readReview(prepareReview(app, undefined, all), evidence).issues.some(
      (row) => row.kind === 'missing_caption'
    )
  );
  delete app.speech;
  delete app.timeline.originals;
  app.assets.main.has_audio = false;
  const input = prepareReview(app, undefined, all);
  const report = readReview(input, { ...evidence, audioSamples: null });
  for (const item of ['原稿', '实录', '声音', '字幕']) assert.ok(report.unchecked.join().includes(item));
  for (const invalid of [
    null,
    {},
    { ...evidence, visualTruncated: true },
    { ...evidence, audioSamples: 0 },
    { ...evidence, visual: [{ kind: 'black_frames', startFrame: 3, endFrame: 91 }] },
    { ...evidence, quiet: [{ startFrame: 1.2, endFrame: 12 }] },
    { ...evidence, audioSamples: null, quiet: [{ startFrame: 1, endFrame: 12 }] },
  ])
    assert.throws(() => readReview(input, invalid), /审片/);
});

test('审片与试剪事件隔离，取消使用本轮编号，迟到的成功回执无效', async (context) => {
  const { prepareReview, reviewTimeline } = await load();
  const app = fixture();
  const input = prepareReview(app, undefined, all);
  let handler,
    unsubscribed = false;
  const controller = new AbortController();
  const stages = [];
  const calls = [];
  globalThis.window = {
    __TAURI__: {
      event: {
        async listen(name, callback) {
          assert.equal(name, 'review-timeline-' + input.job.reviewKey);
          handler = callback;
          return () => {
            unsubscribed = true;
          };
        },
      },
      core: {
        async invoke(name, args) {
          calls.push(name);
          if (name === 'start_render') {
            assert.equal(args.preview, false);
            assert.equal(args.job.output, undefined);
            const payload = { reviewKey: args.job.reviewKey, task_id: 'local', ...evidence };
            handler({
              payload: { ...payload, type: 'progress', stage: 'verify-decode', reviewKey: 'foreign' },
            });
            handler({ payload: { ...payload, type: 'pause-trial' } });
            setTimeout(() => controller.abort(), 10);
            return 'local';
          }
          assert.deepEqual(args, { reviewKey: input.job.reviewKey });
          handler({
            payload: { type: 'review-timeline', reviewKey: args.reviewKey, task_id: 'local', ...evidence },
          });
        },
      },
    },
  };
  context.after(() => {
    delete globalThis.window;
  });
  await assert.rejects(
    reviewTimeline(input, controller.signal, (stage) => stages.push(stage)),
    { name: 'AbortError' }
  );
  assert.deepEqual(calls, ['start_render', 'cancel_render']);
  assert.deepEqual(stages, []);
  assert.ok(unsubscribed);
});

for (const audio of [false, true])
  test(
    '实际审片不依赖停顿，不写成片，核对' + (audio ? '混音留白与切点' : '无音轨画面'),
    { skip: unavailable },
    async (context) => {
      const directory = mkdtempSync(join(realpathSync(tmpdir()), 'timeline-review-'));
      context.after(() => rmSync(directory, { recursive: true, force: true }));
      const input = join(directory, 'input.mp4');
      const work = join(directory, 'work');
      const spec = join(directory, 'job.json');
      const options = {
        env: {
          ...process.env,
          LIKEAI_FFMPEG: ffmpeg,
          LIKEAI_FFPROBE: ffprobe,
          LIKEAI_WORK_DIR: work,
          LIKEAI_MEDIA_CACHE_DIR: join(directory, 'cache'),
        },
        encoding: 'utf8',
        input: '',
        timeout: 60000,
      };
      execFileSync(ffmpeg, [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        "color=white:s=160x90:r=30:d=3,negate=enable='gte(n,30)'",
        ...(audio
          ? [
              '-f',
              'lavfi',
              '-i',
              "aevalsrc='0.2*sin(440*2*PI*t)*(lt(t,1)+gte(t,2))':s=48000:d=3",
              '-c:a',
              'aac',
            ]
          : []),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        input,
      ]);
      const before = readFileSync(input);
      const timeline = {
        ...emptyTimeline(),
        width: 160,
        height: 90,
        clips: [
          { ...clip, duration: 30 },
          { ...clip, id: 'next', start: 30, in: 30, duration: 60 },
        ],
      };
      const job = {
        schema_version: 1,
        kind: 'review-timeline',
        reviewKey: crypto.randomUUID(),
        timeline,
        assets: { main: { kind: 'video', path: input, duration: 3, has_audio: audio } },
        coverage: [{ startFrame: 0, endFrame: 90 }],
        editing: normalizeEditing(),
      };
      if (!audio) {
        const movie = await measureMovie(input, timeline, 90, new AbortController().signal, undefined, {
          audio: false,
        });
        assert.equal(movie.samples, null);
        await assert.rejects(measureMovie(input, timeline, 90, new AbortController().signal), /音轨/);
      }
      writeFileSync(spec, JSON.stringify(job));
      const run = () =>
        execFileSync(process.execPath, [join(root, 'packages/renderer/cli.cjs'), '--job', spec], options);
      const output = run();
      const result = JSON.parse(output.trim().split('\n').at(-1));
      assert.equal(result.type, 'review-timeline');
      assert.equal(result.frames, 90);
      assert.equal(result.audioSamples === null, !audio);
      assert.equal(result.quiet.length, audio ? 1 : 0);
      assert.ok(result.visual.some((item) => item.kind === 'cut_jump' && item.startFrame === 29));
      assert.ok(result.visual.some((item) => item.kind === 'black_frames'));
      if (result.quality) {
        const { prepareReview, readReview } = await load();
        const app = fixture();
        app.assets = job.assets;
        app.timeline = timeline;
        app.editing = job.editing;
        const review = readReview(prepareReview(app, undefined, all), result);
        assert.deepEqual(review.quality.checks, result.quality.checks);
        assert.equal(review.quality.checks.includes('audio'), audio);
        assert.equal(review.issues.filter((row) => row.kind === 'black_frames').length, 1);
      }
      assert.doesNotMatch(output, /input\.mp4|output_path/);
      assert.deepEqual(readFileSync(input), before);
      assert.deepEqual(readdirSync(work), []);
      writeFileSync(spec, JSON.stringify({ ...job, output: { path: join(directory, 'forbidden.mp4') } }));
      assert.throws(run);
      assert.ok(!existsSync(join(directory, 'forbidden.mp4')));
    }
  );

test('跨越当前片段边界的实录只提示核对，不展示选区外的整句', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  app.timeline.clips = [
    { ...clip, duration: 15 },
    { ...clip, id: 'rest', in: 15, start: 15, duration: 75 },
  ];
  const input = prepareReview(app, undefined, { kind: 'clip', id: 'clip' });
  const report = readReview(input, evidence);
  assert.deepEqual(report.coverage, [{ startFrame: 0, endFrame: 15 }]);
  assert.doesNotMatch(JSON.stringify(report), /十三元|三十元/);
  assert.ok(report.unchecked.join().includes('跨越选区'));
});

test('候选用素材入点重算台词位置，数字提示只出现在候选时间', async () => {
  const { prepareReview, readReview } = await load();
  const app = fixture();
  app.editorProject.speechSources = new Map([[app.assets.main.sha256, app.speech]]);
  const timeline = { ...app.timeline, clips: [{ ...clip, in: 30, duration: 60 }] };
  timeline.transcriptSource = transcriptSource(timeline, app.assets);
  const candidate = {
    timeline,
    editing: normalizeEditing({ captions: [{ id: 'second', start: 0, end: 1, text: '结论四十元' }] }),
    timeMap: createTimeMap(undefined, 2),
  };
  const report = readReview(prepareReview(app, candidate, all), {
    ...evidence,
    frames: 60,
    audioSamples: 96000,
  });
  const issue = report.issues.find((item) => item.kind === 'number_difference');
  assert.equal(issue.startFrame, 0);
  assert.equal(issue.endFrame, 30);
  assert.match(issue.detail, /结论四十元/);
  assert.doesNotMatch(issue.detail, /十三元/);
});
