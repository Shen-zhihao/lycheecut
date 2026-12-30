// 用合成的标签快照核对批量导出组合、独立时钟和队列任务隔离。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const path = '../src/' + name.slice(2);
    const file = new URL(path + '.ts', import.meta.url);
    return next(existsSync(file) ? file.href : new URL(path + '/index.ts', import.meta.url).href, context);
  },
});
const [
  { planBatch, composeBatch },
  { defaults, recipes, presetOptions, encoding },
  { emptyTimeline },
  { createTimeMap },
  { transcriptSource },
] = await Promise.all([
  import('@/pages/smartEdit/components/BatchExport/lib/batchPlan'),
  import('@/pages/smartEdit/components/DeliveryControls/data/encoding'),
  import('@/domain/timeline'),
  import('@/pages/smartEdit/lib/timelineInteraction/runtime'),
  import('@/domain/multitrack'),
]).finally(() => hooks.deregister());

function fixture() {
  const assets = {
    main: { kind: 'video', path: 'sample.mp4', asset_id: 'media', sha256: 'a'.repeat(64), has_audio: true },
  };
  const clip = {
    id: 'shot',
    track: 'v1',
    asset: 'main',
    in: 0,
    start: 0,
    duration: 300,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  };
  const timeline = {
    ...emptyTimeline(),
    width: 1920,
    height: 1080,
    inFrame: 30,
    outFrame: 180,
    clips: [clip],
  };
  const editing = { automation: { version: 1, points: [{ at: 0, speed: 1, gain: 1 }] }, captions: [] };
  const draft = {
    timeline: {
      ...emptyTimeline(),
      width: 720,
      height: 1280,
      inFrame: 60,
      outFrame: 120,
      clips: [{ ...clip, id: 'short', duration: 150 }],
    },
    editing: {
      ...editing,
      automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] },
      captions: [{ id: 'line', start: 2, end: 3, text: '你好' }],
    },
    subtitles: true,
  };
  draft.timeline.transcriptSource = transcriptSource(draft.timeline, assets);
  const calls = [];
  const app = {
    timelineActive: true,
    timeline,
    editing,
    subtitles: false,
    assets,
    timeMap: createTimeMap(editing.automation, 10),
    captionProblem: '',
    timelineBook: {
      activeId: 'main',
      tabs: [
        { id: 'main', name: '主剪辑' },
        { id: 'other', name: '短片', draft },
      ],
    },
    compose(...args) {
      calls.push(args);
      const content = args[1] ?? app;
      const { inFrame, outFrame, transcriptSource, ...source } = content.timeline;
      return {
        schema_version: 1,
        kind: 'timeline',
        timeline: source,
        editing: content.editing,
        subtitles: content.subtitles,
        assets,
        output: { path: args[0] ?? '' },
      };
    },
  };
  const state = { settings: { ...defaults }, options: { rangeOnly: false, offset: 0.5 } };
  return { app, state, draft, calls };
}

const both = ['main', 'other'];
test('仅含嵌套实例的批量交付会检查引用的子素材和时长，不误报空时间线', () => {
  const { app, state, draft } = fixture();
  draft.timeline.clips = [];
  draft.timeline.nested = [{ id: 'shot', sourceId: 'main', start: 0, in: 0, duration: 90 }];
  draft.subtitles = false;
  const plan = () => planBatch(app, state, ['other'], ['current']);
  assert.equal(plan().problem, '');
  assert.equal(plan().tasks[0].frames.end, 45);
  app.assets.main.missing = true;
  assert.match(plan().problem, /素材/);
  app.assets.main.missing = false;
  draft.timeline.nested[0].in = 260;
  assert.match(plan().problem, /范围|片尾/);
});
test('当前设置遵循前台默认值，不附加交付参数，确认前不合成', () => {
  const { app, state, calls } = fixture();
  const plan = planBatch(app, state, ['main'], ['current']);
  assert.equal(plan.problem, '');
  assert.equal(calls.length, 0);
  const [item] = composeBatch(app, plan.tasks);
  assert.deepEqual(calls, [[]]);
  assert.match(item.label, /主剪辑.*当前导出设置/);
  assert.equal('delivery' in item.job, false);
  assert.deepEqual(item.job.output, { path: '' });
  assert.equal(item.job.assets.main.asset_id, 'media');
});

test('每条时间线只合成一次，平台交叉组合各自冻结，保留标签的字幕状态和真实素材字段', () => {
  const { app, state, draft, calls } = fixture();
  const original = structuredClone({
    timeline: app.timeline,
    book: app.timelineBook,
    state,
    assets: app.assets,
  });
  const plan = planBatch(app, state, both, ['vertical', 'channels', 'portrait', 'wide', 'master']);
  assert.equal(plan.problem, '');
  const items = composeBatch(app, plan.tasks);
  assert.equal(items.length, 10);
  assert.deepEqual(calls, [[], ['', draft]]);
  assert.equal(calls[1][1], draft);
  assert.equal(new Set(items.map((item) => item.label)).size, 10);
  assert.ok(items.every(({ job }) => job.output.path === '' && job.schema_version === 1));
  assert.equal(items[0].job.subtitles, false);
  assert.deepEqual(items[0].job.delivery, { width: 1080, height: 1920, x: 0.5, y: 0.5, start: 0, end: 300 });
  assert.equal(items[1].job.delivery.profile.bitrateKbps, 8000);
  assert.equal(items[2].job.delivery.height, 1440);
  assert.equal(items[3].job.delivery.profile.bitrateKbps, 15552);
  assert.equal(items[5].job.subtitles, true);
  assert.equal(items[5].job.delivery.end, 75);
  assert.deepEqual(items[9].job.delivery.profile, {
    kind: 'video',
    codec: 'prores',
    container: 'mov',
    fps: 30,
    encoder: 'cpu',
    audio: 'pcm',
  });
  items[5].job.assets.main.sha256 = 'changed';
  items[5].job.timeline.clips[0].duration = 11;
  items[5].job.editing.captions[0].text = '改动';
  assert.equal(items[6].job.timeline.clips[0].duration, 150);
  assert.equal(items[6].job.editing.captions[0].text, '你好');
  assert.equal(items[6].job.assets.main.sha256, 'a'.repeat(64));
  assert.deepEqual({ timeline: app.timeline, book: app.timelineBook, state, assets: app.assets }, original);
});

test('透明母版沿用工程帧率，批量当前设置和独立预设分别保留音轨与画幅', () => {
  const { app, state, draft } = fixture();
  const { settings } = presetOptions('transparent', 25);
  const profile = {
    kind: 'video',
    codec: 'prores4444',
    container: 'mov',
    encoder: 'cpu',
    fps: 25,
    audio: 'pcm',
  };
  assert.deepEqual(encoding(settings, 320, 180, 2, 25), { profile });
  state.settings = { ...settings, audio: 'none', quality: 'rate', rate: '9000' };
  state.options = { ...state.options, size: { width: 640, height: 360 }, loudness: -16 };
  draft.timeline.fps = 50;
  draft.timeline.transcriptSource = transcriptSource(draft.timeline, app.assets);
  const plan = planBatch(app, state, both, ['current', 'transparent']);
  assert.equal(plan.problem, '');
  const items = composeBatch(app, plan.tasks);
  assert.deepEqual(
    items.map(({ job }) => job.delivery.profile),
    [
      { ...profile, audio: 'none' },
      { ...profile, fps: 30 },
      { ...profile, audio: 'none' },
      { ...profile, fps: 50 },
    ]
  );
  assert.deepEqual(
    items.map(({ job }) => [job.delivery.width, job.delivery.loudness, job.subtitles]),
    [
      [640, undefined, false],
      [1920, -16, false],
      [640, undefined, true],
      [720, -16, true],
    ]
  );
  assert.match(items[1].label, /透明母版/);
});

test('每个标签按自己的变速曲线与出入点规划，保留自定义取景、响度和按时长重算的目标码率', () => {
  const { app, state } = fixture();
  state.options = { offset: 0.25, loudness: -16, rangeOnly: true };
  Object.assign(state.settings, {
    custom: true,
    width: '800',
    height: '800',
    quality: 'size',
    targetMB: '2',
    fps: 60,
    codec: 'hevc',
  });
  const plan = planBatch(app, state, both, ['current', 'vertical']);
  assert.equal(plan.problem, '');
  const deliveries = composeBatch(app, plan.tasks).map(({ job }) => job.delivery);
  assert.deepEqual(
    deliveries.map((d) => [d.start, d.end, d.x, d.y, d.loudness]),
    [
      [30, 180, 0.25, 0.5, -16],
      [30, 180, 0.5, 0.5, -16],
      [30, 60, 0.5, 0.25, -16],
      [30, 60, 0.5, 0.5, -16],
    ]
  );
  assert.deepEqual(
    deliveries.filter((d) => d.profile).map((d) => [d.width, d.height, d.profile.fps, d.profile.bitrateKbps]),
    [
      [800, 800, 60, 2960],
      [800, 800, 60, 15571],
    ]
  );
});

test('选区失效、素材离线、空标签或预设失效时整批拦截，不退回全片', () => {
  for (const changes of [{ outFrame: undefined }, { outFrame: 151 }, { inFrame: 60.5 }, { outFrame: 20 }]) {
    const { app, state, draft } = fixture();
    state.options.rangeOnly = true;
    Object.assign(draft.timeline, changes);
    const plan = planBatch(app, state, both, ['vertical']);
    assert.match(plan.problem, /短片.*入点/);
    assert.equal(plan.tasks.length, 0);
  }
  const { app, state, draft } = fixture();
  assert.match(planBatch(app, state, ['gone'], ['current']).problem, /时间线/);
  assert.match(planBatch(app, state, both, ['unknown']).problem, /预设/);
  state.settings.quality = 'rate';
  state.settings.rate = '';
  assert.match(planBatch(app, state, both, ['current']).problem, /码率/);
  assert.equal(planBatch(app, state, both, ['master']).problem, '');
  app.assets.main.missing = true;
  assert.match(planBatch(app, state, both, ['master']).problem, /素材/);
  app.assets.main.missing = false;
  draft.timeline.clips = [];
  assert.match(planBatch(app, state, both, ['master']).problem, /短片.*片段/);
});

test('独立字幕需要有效字幕，视频检查烧录状态，纯音频跳过字幕核对且不烧录', () => {
  const { app, state, draft } = fixture();
  state.settings.kind = 'subtitles';
  state.settings.format = 'ass';
  assert.match(planBatch(app, state, both, ['current']).problem, /主剪辑.*字幕/);
  const plan = planBatch(app, state, ['other'], ['current']);
  assert.equal(plan.problem, '');
  const [{ job }] = composeBatch(app, plan.tasks);
  assert.deepEqual(job.delivery.profile, { kind: 'subtitles', format: 'ass' });
  assert.equal(job.subtitles, false);
  draft.timeline.transcriptSource = 'outdated';
  assert.match(planBatch(app, state, ['other'], ['current']).problem, /短片.*字幕/);
  assert.match(planBatch(app, state, ['other'], ['vertical']).problem, /短片.*字幕/);
  state.settings.kind = 'audio';
  state.settings.audioFormat = 'wav';
  const sound = planBatch(app, state, ['other'], ['current']);
  assert.equal(sound.problem, '');
  const [{ job: audio }] = composeBatch(app, sound.tasks);
  assert.equal(audio.subtitles, false);
  assert.deepEqual(audio.delivery.profile, { kind: 'audio', codec: 'wav' });
  app.captionProblem = '字幕需要复核';
  app.subtitles = true;
  assert.match(planBatch(app, state, ['main'], ['master']).problem, /字幕需要复核/);
});

test('空选择、重复选项和上限，24 项允许，超过时不合成', () => {
  const { app, state, draft, calls } = fixture();
  assert.match(planBatch(app, state, [], ['current']).problem, /时间线/);
  assert.match(planBatch(app, state, both, []).problem, /预设/);
  assert.equal(planBatch(app, state, ['main', 'main'], ['current', 'current']).tasks.length, 1);
  for (const id of ['third', 'fourth']) app.timelineBook.tabs.push({ id, name: id, draft });
  const presets = ['current', ...recipes.map((recipe) => recipe.value)].slice(0, 8);
  assert.equal(planBatch(app, state, [...both, 'third'], presets).tasks.length, 24);
  const plan = planBatch(app, state, [...both, 'third', 'fourth'], presets);
  assert.match(plan.problem, /24/);
  assert.deepEqual(plan.tasks, []);
  assert.equal(calls.length, 0);
});

test('独立字幕选区按当前标签的变速后实际显示帧校验，区间内无字幕禁止整批提交', () => {
  const { app, state, draft } = fixture();
  state.options.rangeOnly = true;
  state.settings.kind = 'subtitles';
  Object.assign(draft.timeline, { inFrame: 90, outFrame: 150 });
  const result = planBatch(app, state, ['other'], ['current', 'wide']);
  assert.match(result.problem, /短片.*字幕/);
  assert.equal(result.tasks.length, 0);
  draft.timeline.inFrame = 88;
  assert.equal(planBatch(app, state, ['other'], ['current']).problem, '');
  draft.timeline.inFrame = 90;
  assert.equal(planBatch(app, state, ['other'], ['wide']).problem, '');
});

test('时间线长名称按字符数限制保留预设，标签不写回工程，完整选区仍给界面提供原出入点', () => {
  const { app, state } = fixture();
  const name = '试剪\n' + '📷'.repeat(140);
  app.timelineBook.tabs[0].name = name;
  state.options.rangeOnly = true;
  Object.assign(app.timeline, { inFrame: 0, outFrame: 300 });
  const [task] = planBatch(app, state, ['main'], ['current']).tasks;
  assert.ok(Array.from(task.label).length <= 120);
  assert.doesNotMatch(task.label, /\n|\uFFFD/);
  assert.match(task.label, /当前导出设置$/);
  assert.equal(app.timelineBook.tabs[0].name, name);
  assert.deepEqual(task.frames, { start: 0, end: 300 });
  assert.equal(task.delivery, undefined);
});

test('非多轨返回和合成失败不会交付半批任务，输出位置始终由主窗口决定', () => {
  const { app, state } = fixture();
  const { tasks } = planBatch(app, state, both, ['current']);
  const compose = app.compose;
  const input = compose();
  input.output.path = 'picked-before.mp4';
  app.compose = () => input;
  assert.equal(composeBatch(app, tasks)[0].job.output.path, '');
  assert.equal(input.output.path, 'picked-before.mp4');
  app.compose = (_, draft) => (draft ? { template_id: 'title' } : input);
  assert.throws(() => composeBatch(app, tasks), /多轨/);
  app.compose = (_, draft) => {
    if (draft) throw Error('合成失败');
    return input;
  };
  assert.throws(() => composeBatch(app, tasks), /合成失败/);
});

test('已托管的素材按素材编号交给队列，既无编号又无路径时拦截', () => {
  const { app, state } = fixture();
  app.assets.main.path = '';
  const plan = planBatch(app, state, ['main'], ['current']);
  assert.equal(plan.problem, '');
  assert.equal(composeBatch(app, plan.tasks)[0].job.assets.main.asset_id, 'media');
  delete app.assets.main.asset_id;
  assert.match(planBatch(app, state, ['main'], ['current']).problem, /素材/);
});

test('逐词显现的首词尚未出现时 ASS 选区为空，SRT 按整句原时码保留', () => {
  const { app, state, draft } = fixture();
  state.options.rangeOnly = true;
  Object.assign(state.settings, { kind: 'subtitles', format: 'ass' });
  draft.timeline.outFrame = 72;
  draft.editing.caption_style = { word_mode: 'reveal' };
  draft.editing.captions[0].word_timing = {
    start: 2,
    end: 3,
    words: [{ text: '你好', level: 'token', start: 2.4, end: 3 }],
  };
  assert.match(planBatch(app, state, ['other'], ['current']).problem, /选区内没有字幕/);
  state.settings.format = 'srt';
  assert.equal(planBatch(app, state, ['other'], ['current']).problem, '');
});

test('跟随轨迹仅供当前时间线的当前画幅，其他时间线、平台预设不继承轨迹', () => {
  const { app, state } = fixture();
  const follow = {
    axis: 'x',
    points: [
      { frame: 0, offset: 0.2 },
      { frame: 90, offset: 0.7 },
    ],
  };
  state.options = { ...state.options, offset: 0.2, size: { width: 720, height: 1280 }, follow };
  const plan = planBatch(app, state, both, ['current', recipes[0].value]);
  assert.equal(plan.problem, '');
  assert.equal(plan.tasks.length, 4);
  assert.deepEqual(
    plan.tasks.filter((row) => row.delivery?.follow).map((row) => row.tab.id),
    ['main']
  );
  assert.deepEqual(plan.tasks[0].delivery.follow, follow);
});

test('附加语言轨分轨交付按选中语言核对，某条时间线缺轨不得回退为主轨', () => {
  const { app, state } = fixture();
  app.editing.caption_tracks = [
    {
      id: 'english',
      label: 'English',
      language: 'en',
      enabled: false,
      captions: [{ id: 'hello', start: 1, end: 2, text: 'Hello' }],
    },
  ];
  app.captionProblem = '主轨需要复核';
  state.settings = { ...state.settings, kind: 'subtitles', format: 'srt', trackId: 'english' };
  const plan = planBatch(app, state, ['main'], ['current']);
  assert.equal(plan.problem, '');
  assert.deepEqual(plan.tasks[0].delivery.profile, { kind: 'subtitles', format: 'srt', trackId: 'english' });
  assert.match(planBatch(app, state, ['main', 'other'], ['current']).problem, /所选.*字幕|字幕轨/);
});
test('批量导出按图文片尾计时并校验图片引用，支持纯图文时间线', () => {
  const { app, state, draft } = fixture();
  draft.timeline.graphics = [
    {
      id: 'endcard',
      kind: 'shape',
      shape: 'rectangle',
      color: '#112233',
      start: 150,
      duration: 150,
      x: 50,
      y: 50,
      width: 60,
      height: 10,
      opacity: 90,
    },
  ];
  draft.timeline.clips = [];
  draft.subtitles = false;
  const plan = planBatch(app, state, ['other'], ['current']);
  assert.equal(plan.problem, '');
  assert.equal(plan.tasks[0].frames.end, 150);
  draft.timeline.graphics = [{ ...draft.timeline.graphics[0], kind: 'image', asset: 'lib_unknown' }];
  assert.match(planBatch(app, state, ['other'], ['current']).problem, /素材/);
});
