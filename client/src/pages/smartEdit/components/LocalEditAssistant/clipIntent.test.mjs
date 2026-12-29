// 在内存工程里验证右键意图的选段边界、候选预览与重新勾选。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const suffix = name.endsWith('/runtime') ? '.ts' : '/index.ts';
    return { shortCircuit: true, url: new URL(name.slice(2) + suffix, source).href };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');
const { transcriptSource } = await import('@/domain/multitrack');
const { captureTimeline } = await import('@/pages/smartEdit/lib/editProposal');
const { cursorSteps } = await import('@/pages/smartEdit/lib/editCursors');
const { planSelectedChanges } =
  await import('@/pages/smartEdit/components/LocalEditAssistant/lib/editCandidate');
const {
  openIntent,
  captionDraft,
  inspectIntent,
  captureIntent,
  resolveProposal,
  planAssistantChanges,
  requestEdit,
} = await import('@/pages/smartEdit/components/LocalEditAssistant/lib/clipIntent');
const selection = { kind: 'clip', id: 'middle' };
const intent = (kind, ...clipIds) => ({
  id: crypto.randomUUID(),
  kind,
  clipIds: clipIds.length ? clipIds : ['middle'],
});

function fixture() {
  const assets = {
    main: {
      name: '原声.mp4',
      path: '/main.mp4',
      asset_id: 'recording',
      kind: 'video',
      duration: 30,
      has_audio: true,
    },
    song: { name: '配乐.wav', path: '/song.wav', asset_id: 'music', kind: 'audio', duration: 12 },
    photo: { name: '海边.jpg', path: '/photo.jpg', asset_id: 'photo', kind: 'image' },
  };
  const timeline = emptyTimeline();
  const base = { track: 'v1', asset: 'main', in: 0, volume_db: 0, fade_in: 0, fade_out: 0 };
  timeline.clips = [
    { ...base, id: 'first', start: 0, duration: 90 },
    { ...base, id: 'middle', start: 90, duration: 150, in: 300 },
    { ...base, id: 'last', start: 240, duration: 120, in: 450 },
    { ...base, id: 'bed', start: 0, duration: 360, track: 'a1', asset: 'song' },
  ];
  timeline.markers = [{ id: 'end', frame: 300, label: '尾声', color: '#137343' }];
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const editing = {
    captions: [
      { id: 'before', start: 1, end: 2, text: '第一段' },
      { id: 'filler', start: 4, end: 5, text: '重复句' },
      { id: 'words', start: 6, end: 7, text: '保留这句' },
      { id: 'after', start: 8, end: 9, text: '片尾' },
    ],
    automation: {
      version: 1,
      points: [
        { at: 0, gain: 1, speed: 1 },
        { at: 9, gain: 0.5, speed: 1 },
      ],
    },
  };
  return { editorRevision: 'r1', timeline, assets, editing, subtitles: true, canTranscribe: true };
}

function proposal(snapshot, ...changes) {
  return { kind: 'timeline', contextId: snapshot.context.id, changes };
}

test('右键精剪只在本段内收拢音画和字幕，后续片段、锁定配乐、标记与全局曲线原位保留', () => {
  const app = fixture();
  app.timeline.tracks[0].locked = true;
  const original = structuredClone(app);
  const snapshot = { ...captureTimeline(app, crypto.randomUUID(), 112, selection), isolatedClip: true };
  const changes = proposal(
    snapshot,
    { type: 'cut', captionId: 's2' },
    { type: 'caption', captionId: 's3', text: '保留' }
  );
  const { plan, tracks } = planSelectedChanges(app, snapshot, changes, []);
  assert.deepEqual(tracks, ['视频 1', '字幕']);
  assert.deepEqual(
    plan.timeline.clips.map(({ start, duration, in: offset }) => [start, duration, offset]),
    [
      [0, 90, 0],
      [90, 30, 300],
      [120, 90, 360],
      [240, 120, 450],
      [0, 360, 0],
    ]
  );
  assert.deepEqual(plan.editing.captions, [
    original.editing.captions[0],
    { id: 'words', start: 5, end: 6, text: '保留' },
    original.editing.captions[3],
  ]);
  assert.deepEqual(plan.editing.automation, original.editing.automation);
  assert.deepEqual(plan.timeline.markers, original.timeline.markers);
  assert.equal(plan.sourceDuration, 12);
  assert.equal(plan.timeline.transcriptSource, transcriptSource(plan.timeline, app.assets));
  assert.deepEqual(planSelectedChanges(app, snapshot, changes, [0]).plan.timeline, original.timeline);
  assert.deepEqual(app, original);
});

test('选段剪掉台词不能拆散叠化、已分离的音画或跨边界字幕，锁轨后不能重勾', () => {
  for (const change of [
    (app) => {
      app.timeline.clips[0].duration += 10;
      app.timeline.clips[1].fade_in = 10;
    },
    (app) => {
      app.timeline.clips[1].audioDetached = true;
    },
    (app) => {
      app.editing.captions[3].start = 7.9;
    },
    (app) => {
      app.timeline.tracks[1].locked = true;
    },
  ]) {
    const app = fixture();
    const snapshot = { ...captureTimeline(app, crypto.randomUUID(), 112, selection), isolatedClip: true };
    change(app);
    const cut = proposal(snapshot, { type: 'cut', captionId: 's2' });
    assert.throws(() => planSelectedChanges(app, snapshot, cut, []), /叠化|分离|跨|解锁|锁定/);
  }
});

test('普通助手仍沿用工程删句规则，不改变原有候选和自动化契约', () => {
  const app = fixture();
  const snapshot = captureTimeline(app, crypto.randomUUID(), 112, selection);
  const cut = proposal(snapshot, { type: 'cut', captionId: 's2' });
  const { plan } = planSelectedChanges(app, snapshot, cut, []);
  assert.equal(plan.sourceDuration, 11);
  assert.equal(plan.timeline.clips.find((clip) => clip.id === 'last').start, 210);
  assert.equal(plan.editing.captions.at(-1).start, 7);
});

test('自由变速与预设曲线一样保护剪点和实录，仍可单独调色，效果旁路沿用原声时钟', () => {
  const app = fixture();
  const effects = {
    ramp: 'normal',
    speedRamp: [
      { at: 0, speed: 1 },
      { at: 1, speed: 2 },
    ],
  };
  app.timeline.clips[1].effects = effects;
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const snapshot = captureTimeline(app, crypto.randomUUID(), 112, { kind: 'all' });
  const cut = proposal(snapshot, { type: 'cut', captionId: 's2' });
  assert.throws(() => planSelectedChanges(app, snapshot, cut, []), /变速/);
  for (const kind of ['polish', 'transcribe', 'broll'])
    assert.match(inspectIntent(app, selection, intent(kind)), /变速/);
  const selected = captureIntent(app, crypto.randomUUID(), 112, selection, intent('prompt'));
  assert.deepEqual(selected.context.captions, []);
  assert.ok(!selected.actions.includes('cut'));
  const reply = proposal(selected, { type: 'grade', clipId: 'c3', look: 'warm', intensity: 45 });
  const { plan } = planAssistantChanges(app, selected, resolveProposal(selected, reply), []);
  assert.deepEqual(plan.timeline.clips[1].effects.speedRamp, effects.speedRamp);
  effects.disabled = true;
  assert.match(inspectIntent(app, selection, intent('transcribe')), /核对/);
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  assert.equal(typeof inspectIntent(app, selection, intent('transcribe')), 'object');
});

test('选段剪句与本轮打点、加标题可组合，新增图文随剪点收拢，既有图文和后段原位保留', () => {
  const app = fixture();
  app.timeline.graphics = [
    {
      id: 'old',
      kind: 'shape',
      shape: 'rectangle',
      start: 250,
      duration: 30,
      x: 50,
      y: 50,
      width: 50,
      height: 30,
      opacity: 100,
      color: '#FFFFFF',
    },
  ];
  const original = structuredClone(app);
  const snapshot = captureIntent(app, crypto.randomUUID(), 112, selection, intent('prompt'));
  const reply = proposal(
    snapshot,
    { type: 'cut', captionId: 's2' },
    { type: 'title', clipId: 'c3', text: '新标题', preset: 'title' },
    { type: 'keyframe', clipId: 'c3', channel: 'x', frame: 90, value: 12 }
  );
  const { plan } = planAssistantChanges(app, snapshot, resolveProposal(snapshot, reply), []);
  assert.deepEqual(plan.timeline.graphics[0], app.timeline.graphics[0]);
  assert.equal(plan.timeline.graphics[1].duration, 60);
  const right = plan.timeline.clips.find((clip) => clip.start === 120);
  assert.equal(right.effects.keyframes.x[0].frame - right.effects.keyframeOffset, 30);
  assert.equal(plan.timeline.clips.find((clip) => clip.id === 'last').start, 240);
  assert.deepEqual(app, original);
});

test('自由变速只阻止关联段落匹配空镜，其他已核对片段仍能提出建议', () => {
  const app = fixture();
  app.timeline.clips[0].effects = {
    reverse: true,
    speedRamp: [
      { at: 0, speed: 1 },
      { at: 1, speed: 2 },
    ],
  };
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const selected = captureIntent(app, crypto.randomUUID(), 120, selection, intent('broll'));
  assert.deepEqual([...selected.captions.values()], ['filler', 'words']);
  const all = captureTimeline(app, crypto.randomUUID(), 120, { kind: 'all' }, 100, undefined, {
    id: 'broll',
    version: 1,
    options: { maxCount: 3 },
  });
  assert.equal(all.skippedCaptions, 1);
  assert.deepEqual([...all.captions.values()], ['filler', 'words', 'after']);
});

test('右键只填一次，重复渲染不覆盖编辑内容，退出选段可回到原草稿', () => {
  const original = { text: '先别发送这句话' };
  const action = intent('audio');
  const draft = openIntent(original, action);
  assert.match(draft.text, /音量/);
  assert.equal(draft.previous, original);
  const edited = { ...draft, text: '降低到 -2 dB' };
  assert.equal(openIntent(edited, { ...action }), edited);
  assert.equal(openIntent(edited, intent('polish')).previous, edited);
  assert.equal(openIntent(draft, intent('prompt')).previous, original);
});

test('空选、多选、换选、离线、禁用、锁定与不支持的转写目标在请求前被拒绝', () => {
  const app = fixture();
  assert.match(inspectIntent(app, selection, { ...intent('polish'), clipIds: [] }), /一个/);
  assert.match(inspectIntent(app, selection, intent('audio', 'middle', 'bed')), /多选|一个/);
  assert.match(inspectIntent(app, { kind: 'all' }, intent('prompt')), /选区/);
  assert.match(inspectIntent(app, { kind: 'clip', id: 'last' }, intent('broll')), /选区/);
  assert.match(inspectIntent(app, { kind: 'clip', id: 'bed' }, intent('polish', 'bed')), /主轨/);
  for (const mutate of [
    (app) => {
      app.timeline.tracks[1].locked = true;
    },
    (app) => {
      app.timeline.clips[1].disabled = true;
    },
    (app) => {
      app.timeline.clips[1].audioMuted = true;
    },
    (app) => {
      app.timeline.clips[1].audioDetached = true;
    },
    (app) => {
      app.assets.main.missing = true;
    },
    (app) => {
      delete app.assets.main.duration;
    },
    (app) => {
      app.assets.main.has_audio = false;
    },
  ]) {
    const unavailable = fixture();
    mutate(unavailable);
    for (const kind of ['audio', 'transcribe'])
      assert.equal(typeof inspectIntent(unavailable, selection, intent(kind)), 'string');
  }
  app.timeline.clips[1].effects = { ramp: 'slowMiddle' };
  assert.match(inspectIntent(app, selection, intent('transcribe')), /变速/);
});

test('优化声音只允许调整原声或独立音频的本段电平，不读字幕、不改源时间，拒绝越权和无效回复', () => {
  for (const [id, temporary] of [
    ['middle', 'c3'],
    ['bed', 'c2'],
  ]) {
    const app = fixture();
    app.timeline.transcriptSource = '变更过主轨';
    const original = structuredClone(app);
    const snapshot = captureIntent(app, crypto.randomUUID(), 7, { kind: 'clip', id }, intent('audio', id));
    assert.deepEqual(
      snapshot.context.clips.map((clip) => clip.id),
      [temporary]
    );
    assert.equal(snapshot.context.assets.length, 1);
    assert.deepEqual(snapshot.context.captions, []);
    assert.doesNotMatch(JSON.stringify(snapshot.context), /recording|middle|\/main|保留这句|海边/);
    const volume = { type: 'volume', clipId: temporary, volumeDb: -3 };
    const reply = resolveProposal(snapshot, proposal(snapshot, volume));
    const { plan } = planAssistantChanges(app, snapshot, reply, []);
    const expected = structuredClone(original);
    expected.timeline.clips.find((clip) => clip.id === id).volume_db = -3;
    assert.deepEqual(plan.timeline, expected.timeline);
    assert.deepEqual(plan.editing, expected.editing);
    assert.deepEqual(app, original);
    for (const change of [
      { type: 'caption', captionId: 's2', text: '违规' },
      { ...volume, clipId: 'c1' },
      { ...volume, volumeDb: 0 },
    ])
      assert.throws(() => resolveProposal(snapshot, proposal(snapshot, change)));
    assert.throws(() => resolveProposal(snapshot, { ...reply, contextId: crypto.randomUUID() }), /过期|变化/);
    app.timeline.tracks.find(
      (track) => track.id === app.timeline.clips.find((clip) => clip.id === id).track
    ).locked = true;
    assert.throws(() => planAssistantChanges(app, snapshot, reply, []), /锁/);
  }
});

test('空镜只能使用选段完整台词和其他可用画面素材，通用提问与精剪也不能改到片外', () => {
  const app = fixture();
  app.editing.captions[0].start = 2.99;
  app.editing.captions[0].end = 3.3;
  for (const kind of ['broll', 'polish', 'prompt']) {
    const snapshot = captureIntent(app, crypto.randomUUID(), 8, selection, intent(kind));
    assert.equal(snapshot.isolatedClip, true);
    assert.deepEqual(
      snapshot.context.captions.map((caption) => caption.id),
      ['s2', 's3']
    );
    assert.deepEqual([...snapshot.clips], [['c3', 'middle']]);
    assert.throws(() => resolveProposal(snapshot, proposal(snapshot, { type: 'cut', captionId: 's4' })));
    assert.throws(() =>
      resolveProposal(snapshot, proposal(snapshot, { type: 'volume', clipId: 'c2', volumeDb: -8 }))
    );
    const overlay = { type: 'overlay', captionId: 's2', assetId: 'a3' };
    if (kind === 'polish') {
      assert.throws(() => resolveProposal(snapshot, proposal(snapshot, overlay)));
      continue;
    }
    if (kind === 'broll') {
      assert.throws(() =>
        resolveProposal(snapshot, proposal(snapshot, { type: 'caption', captionId: 's2', text: '改写' }))
      );
      assert.throws(() => resolveProposal(snapshot, proposal(snapshot, { ...overlay, assetId: 'a1' })));
    }
    const reply = resolveProposal(snapshot, proposal(snapshot, overlay));
    const { plan, tracks } = planAssistantChanges(app, snapshot, reply, []);
    assert.deepEqual(tracks, ['空镜']);
    assert.deepEqual(plan.timeline.clips.slice(0, 4), app.timeline.clips);
    const added = plan.timeline.clips.at(-1);
    assert.deepEqual([added.start, added.duration, added.asset], [120, 30, 'photo']);
  }
});

function sourceSpeech() {
  return {
    captions: [
      { id: 'speech_0_0', start: 0, end: 1, text: '不应插入' },
      { id: 'speech_1_1', start: 10, end: 11, text: '本段实录' },
      { id: 'speech_1_2', start: 14, end: 16, text: '留下剪掉' },
    ],
    words: [
      { level: 'token', start: 10, end: 11, text: '本段实录' },
      { level: 'token', start: 14.2, end: 14.9, text: '留下' },
      { level: 'token', start: 15.1, end: 15.8, text: '剪掉' },
    ],
    silence: [],
  };
}

test('选段本地实录按词切开连续素材，整组替换只在确认候选里出现，段外原句和词时间保留', () => {
  const app = fixture();
  app.editing.captions[0].word_timing = {
    start: 1,
    end: 2,
    words: [{ level: 'token', text: '第一段', start: 1, end: 2 }],
  };
  const before = structuredClone(app);
  const snapshot = captureIntent(
    app,
    crypto.randomUUID(),
    8,
    selection,
    intent('transcribe'),
    sourceSpeech()
  );
  const local = resolveProposal(snapshot);
  assert.equal(local.changes.length, 1);
  assert.deepEqual(
    snapshot.context.captions.map((item) => item.text),
    ['本段实录', '留下']
  );
  assert.doesNotMatch(JSON.stringify(snapshot.context), /第一段|不应插入|剪掉|片尾/);
  const { plan, tracks, hint } = planAssistantChanges(app, snapshot, local, []);
  assert.deepEqual(tracks, ['字幕']);
  assert.deepEqual(
    cursorSteps(app, plan, hint).map((step) => step.kind),
    ['transcript']
  );
  assert.deepEqual(plan.timeline, before.timeline);
  assert.deepEqual(
    plan.editing.captions.map(({ text, start, end }) => [text, start, end]),
    [
      ['第一段', 1, 2],
      ['本段实录', 3, 4],
      ['留下', 7, 8],
      ['片尾', 8, 9],
    ]
  );
  assert.deepEqual(plan.editing.captions[0], before.editing.captions[0]);
  assert.deepEqual(plan.editing.captions.at(-1), before.editing.captions.at(-1));
  assert.deepEqual(planAssistantChanges(app, snapshot, local, [0]), { plan: undefined, tracks: [] });
  assert.deepEqual(app, before);
  const revision = { ...app, editorRevision: 'r2' };
  assert.throws(() => planAssistantChanges(revision, snapshot, local, []), /变化|过期/);
  assert.throws(() => resolveProposal(snapshot, proposal(snapshot, { type: 'cut', captionId: 's1' })));
  const correction = resolveProposal(
    snapshot,
    proposal(snapshot, { type: 'caption', captionId: 's2', text: '留下。' })
  );
  assert.equal(planAssistantChanges(app, snapshot, correction, []).plan.editing.captions[2].text, '留下。');
});

test('叠化按中点归属，不能把另一段原声、未核对的段外字幕或未拆分旧句一起替换', () => {
  const app = fixture();
  app.timeline.clips[0].duration = 105;
  app.timeline.clips[1].fade_in = 15;
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const speech = sourceSpeech();
  speech.captions = [
    { id: 'older', start: 10, end: 308 / 30, text: '前段原声' },
    { id: 'new', start: 308 / 30, end: 11, text: '本段原声' },
  ];
  const capture = () => captureIntent(app, crypto.randomUUID(), 8, selection, intent('transcribe'), speech);
  const snapshot = capture();
  const { plan } = planAssistantChanges(app, snapshot, resolveProposal(snapshot), []);
  assert.deepEqual(
    plan.editing.captions.map((line) => line.text),
    ['第一段', '本段原声', '片尾']
  );
  app.timeline.transcriptSource = 'outdated';
  assert.throws(capture, /核对/);
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  app.editing.captions[0].end = 3.5;
  assert.throws(capture, /跨/);
  app.editing.captions = [];
  speech.captions = [speech.captions[0]];
  assert.throws(capture, /没有|识别/);
  speech.captions = [{ id: 'partial', start: 14.3, end: 16, text: '半句话' }];
  speech.words = [];
  assert.throws(capture, /逐词|切点/);
});

function mediaApp() {
  return {
    ...fixture(),
    editorProject: { workspaceId: 'current' },
    withLocalFiles: async (action) => action(),
    closePreview: async () => {},
  };
}

test('默认识别仅在发送时请求所选素材，不调用模型，换选后不能继续发出校对请求', async () => {
  const calls = [];
  const app = mediaApp();
  const options = {
    app,
    id: crypto.randomUUID(),
    playheadFrame: 39,
    selection,
    referencedAssets: [],
    draft: openIntent({ text: '' }, intent('transcribe')),
    current: () => true,
    transcribeAsset: async (job) => {
      calls.push(job);
      return sourceSpeech();
    },
    complete: async () => assert.fail('不应请求模型'),
  };
  assert.deepEqual(calls, []);
  const candidate = await requestEdit(options);
  assert.deepEqual(calls, [
    {
      kind: 'transcribe',
      workspaceId: 'current',
      asset: { asset_id: 'recording', kind: 'video', path: '/main.mp4' },
    },
  ]);
  assert.equal(candidate.proposal.kind, 'transcribe');
  assert.equal(candidate.plan.editing.captions[1].text, '本段实录');
  let current = true;
  const cancelled = await requestEdit({
    ...options,
    draft: { ...options.draft, text: '只加句号' },
    current: () => current,
    transcribeAsset: async () => {
      current = false;
      return sourceSpeech();
    },
  });
  assert.equal(cancelled, undefined);
  await assert.rejects(requestEdit({ ...options, selection: { kind: 'all' } }), /选区/);
  assert.equal(calls.length, 1);
});

test('独立音频和已分离原声按各自入点投影，片外内容不入模，校对只替换候选中的本段字幕', async () => {
  for (const detached of [false, true]) {
    const app = mediaApp();
    app.canTranscribe = false;
    const audio = app.timeline.clips[3];
    Object.assign(audio, { in: 300, start: 90, duration: 150 });
    app.assets.song.duration = 30;
    if (detached) {
      app.timeline.clips[1].audioDetached = true;
      Object.assign(audio, { asset: 'main', detachedFrom: 'middle' });
    }
    const id = crypto.randomUUID();
    const draft = openIntent({ text: '' }, intent('transcribe', 'bed'));
    const jobs = [];
    const result = await requestEdit({
      app,
      id,
      playheadFrame: 90,
      referencedAssets: [],
      selection: { kind: 'clip', id: 'bed' },
      draft: { ...draft, text: '加标点' },
      current: () => true,
      transcribeAsset: async (job) => {
        jobs.push(job);
        return sourceSpeech();
      },
      complete: async (messages) => {
        const context = JSON.parse(messages[0].content.split('时间线上下文：').at(-1));
        assert.deepEqual(
          context.captions.map((line) => [line.startFrame, line.endFrame, line.text]),
          [
            [90, 120, '本段实录'],
            [210, 240, '留下'],
          ]
        );
        assert.doesNotMatch(JSON.stringify(messages), /不应插入|剪掉|片尾|原稿|\/main|\/song/);
        return {
          content: JSON.stringify({
            kind: 'timeline',
            contextId: id,
            changes: [{ type: 'caption', captionId: 's2', text: '留下。' }],
          }),
        };
      },
    });
    assert.deepEqual(
      jobs.map(({ asset }) => [asset.kind, asset.asset_id]),
      [detached ? ['video', 'recording'] : ['audio', 'music']]
    );
    assert.deepEqual(result.plan.timeline.clips, app.timeline.clips);
    assert.deepEqual(
      result.plan.editing.captions.map((line) => line.text),
      ['第一段', '本段实录', '留下。', '片尾']
    );
  }
});

test('字幕菜单只沿用当前字幕选择，解除旧片段绑定并保留之前未发送的输入', async () => {
  const original = { text: '只改这一句' };
  const forClip = openIntent(original, intent('audio'));
  assert.equal(captionDraft(forClip), original);
  const custom = { ...forClip, text: '本段音量要求' };
  const draft = captionDraft(custom);
  assert.equal(draft.intent, undefined);
  assert.equal(draft.previous, custom);
  const app = fixture();
  const id = crypto.randomUUID();
  const { plan } = await requestEdit({
    app,
    id,
    playheadFrame: 0,
    referencedAssets: [],
    selection: { kind: 'captions', ids: ['after'] },
    draft: { ...draft, text: '校对这句' },
    current: () => true,
    complete: async (messages) => {
      assert.doesNotMatch(JSON.stringify(messages), /本段音量要求|保留这句|重复句/);
      return {
        content: JSON.stringify({
          kind: 'timeline',
          contextId: id,
          changes: [{ type: 'caption', captionId: 's4', text: '片尾。' }],
        }),
      };
    },
  });
  assert.equal(plan.editing.captions.at(-1).text, '片尾。');
  assert.equal(plan.timeline.clips[1].volume_db, 0);
});

test('模型请求只包含选段临时编号，离开选段后丢弃响应，错误内容不能当作成功', async () => {
  const id = crypto.randomUUID();
  const app = fixture();
  const options = {
    app,
    id,
    playheadFrame: 171,
    selection,
    referencedAssets: ['photo'],
    draft: openIntent({ text: '不能随本次发送' }, intent('audio')),
    current: () => true,
  };
  const complete = async (messages) => {
    assert.equal(messages[1].content, options.draft.text);
    assert.doesNotMatch(
      JSON.stringify(messages),
      /不能随本次发送|海边|用户明确引用素材编号|片尾|配乐|middle|保留这句|\/main/
    );
    return {
      content: JSON.stringify({
        kind: 'timeline',
        contextId: id,
        changes: [{ type: 'volume', clipId: 'c3', volumeDb: -5 }],
      }),
    };
  };
  const { plan } = await requestEdit({ ...options, complete });
  assert.equal(plan.timeline.clips[1].volume_db, -5);
  assert.equal(app.timeline.clips[1].volume_db, 0);
  let current = true;
  const late = await requestEdit({
    ...options,
    current: () => current,
    complete: async (messages) => {
      current = false;
      return complete(messages);
    },
  });
  assert.equal(late, undefined);
  await assert.rejects(requestEdit({ ...options, complete: async () => ({ content: 'oops' }) }), /重试/);
});

test('无声图片也能按选段生成视觉候选，只发送临时编号，改选或锁轨后不能沿用候选', async () => {
  const app = fixture();
  app.timeline.clips[1].asset = 'photo';
  app.assets.photo.name = '/private/素材/海边.jpg';
  app.assets.photo.sha256 = 'private-digest';
  app.editorProject = { workspaceId: 'private-workspace' };
  const original = structuredClone(app);
  const id = crypto.randomUUID();
  const changes = [
    { type: 'grade', clipId: 'c3', look: 'cool', intensity: 60 },
    { type: 'title', clipId: 'c3', preset: 'title', text: '夏日' },
    { type: 'keyframe', clipId: 'c3', channel: 'opacity', frame: 149, value: 0 },
  ];
  const result = await requestEdit({
    app,
    id,
    playheadFrame: 100,
    selection,
    referencedAssets: [],
    draft: { text: '加标题，片尾淡出', intent: intent('prompt') },
    current: () => true,
    complete: async (messages) => {
      const body = JSON.stringify(messages);
      assert.doesNotMatch(body, /private|middle|\/photo|recording|配乐|片尾原文|重复句/);
      const prompt = messages[0].content;
      for (const change of changes) assert.ok(prompt.includes('"type":"' + change.type + '"'));
      assert.doesNotMatch(prompt, /"type":"(?:volume|cut|overlay|caption)"/);
      return { content: JSON.stringify({ kind: 'timeline', contextId: id, changes }) };
    },
  });
  const { snapshot, proposal: reply, plan } = result;
  assert.deepEqual([...snapshot.clips], [['c3', 'middle']]);
  assert.equal(plan.timeline.graphics[0].start, 90);
  assert.equal(plan.timeline.clips[1].effects.look, 'cool');
  assert.deepEqual(plan.timeline.clips[1].effects.keyframes.opacity, [{ frame: 149, value: 0 }]);
  assert.deepEqual(app, original);
  assert.throws(() => resolveProposal(snapshot, proposal(snapshot, { ...changes[0], clipId: 'c1' })), /选区/);
  app.timeline.tracks[1].locked = true;
  assert.throws(() => planAssistantChanges(app, snapshot, reply, [1]), /锁/);
});

test('视觉动作只在普通画面要求中开放，不能借声音、字幕、空镜或精剪请求修改画面', async () => {
  const app = fixture();
  const grade = { type: 'grade', clipId: 'c3', look: 'warm', intensity: 35 };
  for (const kind of ['audio', 'broll', 'polish']) {
    const snapshot = captureIntent(app, crypto.randomUUID(), 0, selection, intent(kind));
    assert.throws(() => resolveProposal(snapshot, proposal(snapshot, grade)), /之外/);
  }
  const id = crypto.randomUUID();
  const options = {
    app,
    id,
    playheadFrame: 100,
    referencedAssets: [],
    current: () => true,
    draft: { text: '画面调暖一点，加转场' },
  };
  const { plan } = await requestEdit({
    ...options,
    selection: { kind: 'all' },
    complete: async ([message]) => {
      assert.match(message.content, /"type":"transition"/);
      assert.doesNotMatch(message.content, /middle|recording|\/main|\/song/);
      return {
        content: JSON.stringify({
          kind: 'timeline',
          contextId: id,
          changes: [grade, { type: 'transition', clipId: 'c3', style: 'dissolve', frames: 15 }],
        }),
      };
    },
  });
  assert.equal(plan.timeline.clips[1].fade_in, 15);
  assert.equal(plan.timeline.clips[1].effects.look, 'warm');
  await assert.rejects(
    requestEdit({
      ...options,
      selection: { kind: 'captions', ids: ['filler'] },
      complete: async ([message]) => {
        assert.doesNotMatch(message.content, /"type":"(?:grade|title|transition|keyframe)"/);
        return { content: JSON.stringify({ kind: 'timeline', contextId: id, changes: [grade] }) };
      },
    }),
    /选区|之外/
  );
});

test('跨界旧字幕和未核对的段外字幕在本地识别之前拦截；缓存实录不再启动媒体任务', async () => {
  const app = mediaApp();
  const options = {
    app,
    id: crypto.randomUUID(),
    selection,
    playheadFrame: 87,
    referencedAssets: [],
    draft: openIntent({ text: '' }, intent('transcribe')),
    current: () => true,
    transcribeAsset: async () => assert.fail('不应启动媒体任务'),
    complete: async () => assert.fail('不应请求模型'),
  };
  app.editing.captions[0].end = 3.2;
  await assert.rejects(requestEdit(options), /跨/);
  app.editing.captions[0].end = 2;
  app.timeline.transcriptSource = undefined;
  await assert.rejects(requestEdit(options), /核对/);
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  app.editorProject.speechSources = new Map([['recording', sourceSpeech()]]);
  assert.equal((await requestEdit(options)).plan.editing.captions[1].text, '本段实录');
});

test('选段识别与字幕改写不能使片外原本隐藏的字幕全片出现；首次识别可以开启字幕', () => {
  const app = fixture();
  app.subtitles = false;
  const local = () => {
    const snapshot = captureIntent(
      app,
      crypto.randomUUID(),
      8,
      selection,
      intent('transcribe'),
      sourceSpeech()
    );
    return planAssistantChanges(app, snapshot, resolveProposal(snapshot), []).plan;
  };
  assert.equal(local().subtitles, false);
  const snapshot = captureIntent(app, crypto.randomUUID(), 8, selection, intent('polish'));
  const reply = proposal(snapshot, { type: 'caption', captionId: 's2', text: '改写' });
  assert.equal(
    planAssistantChanges(app, snapshot, resolveProposal(snapshot, reply), []).plan.subtitles,
    false
  );
  app.editing.captions = [];
  assert.equal(local().subtitles, true);
});
