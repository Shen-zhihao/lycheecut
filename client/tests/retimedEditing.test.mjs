// 用实际剪切和选区快照验证高级片段不会扩大文稿、助手及 MCP 修改范围。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { cutSentences, cutTimelineRanges, transcriptSource } from '../src/domain/multitrack/index.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { captureMcpSelection } from '../src/pages/smartEdit/lib/mcpSelection/index.ts';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === './script') return next('./script.ts', context);
    if (!name.startsWith('@/')) return next(name, context);
    const suffix = name.endsWith('/runtime') ? '.ts' : '/index.ts';
    return { shortCircuit: true, url: new URL('../src/' + name.slice(2) + suffix, import.meta.url).href };
  },
});
after(() => hooks.deregister());
const { captureTimeline, planTimeline } = await import('@/pages/smartEdit/lib/editProposal');
const { createEditingSession } = await import('../src/pages/smartEdit/lib/wholeEdit/commands.ts');
const { planRipple } = await import('@/pages/smartEdit/lib/timelineInteraction');
const { captureIntent, inspectIntent, openIntent, requestEdit } =
  await import('@/pages/smartEdit/components/LocalEditAssistant/lib/clipIntent');

const base = {
  id: 'take',
  asset: 'cam',
  track: 'v1',
  start: 0,
  in: 60,
  duration: 180,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const selection = { kind: 'clip', id: 'take' };
test('专业混音跟随整段删减，主轨、总线和母带保留前后两侧的原始增益', () => {
  const { timeline, editing } = project();
  const points = [
    { frame: 0, gainDb: -18, pan: -90 },
    { frame: 120, gainDb: 6, pan: 30 },
  ];
  timeline.tracks[0].mixAutomation = points;
  timeline.master = {
    mixAutomation: points,
    buses: [{ id: 'bus_voice', name: '对白', mixAutomation: points }],
  };
  const result = cutTimelineRanges(timeline, editing.automation, [{ start: 30, end: 60 }]);
  for (const channel of [result.tracks[0], result.master, result.master.buses[0]]) {
    const values = channel.mixAutomation;
    assert.deepEqual(
      values.map((point) => point.frame),
      [0, 29, 30, 90]
    );
    assert.equal(values[2].gainDb, -6);
    assert.equal(values[2].pan, -30);
    assert.equal(values[1].curve, 'hold');
  }
  assert.equal(points[1].frame, 120);
});
test('静音总线使桌面共享选区保持静音，主轨转写不误用被关闭的声音', () => {
  const app = project();
  app.timeline.master = { buses: [{ id: 'bus_voice', name: '对白', muted: true }] };
  app.timeline.tracks.find((track) => track.id === 'v1').busId = 'bus_voice';
  assert.equal(captureMcpSelection(app, selection).clips[0].muted, true);
  assert.equal(transcriptSource(app.timeline, app.assets), '[]');
});
test('MCP 和助手不把嵌套序列漏报为普通片段或空工程', () => {
  const app = project();
  app.timeline.nested = [{ id: 'preview', sourceId: 'scene', start: 0, in: 4, duration: 40 }];
  for (const clips of [app.timeline.clips, []]) {
    app.timeline.clips = clips;
    assert.throws(() => captureMcpSelection(app, { kind: 'all' }), /子序列/);
    assert.throws(() => captureTimeline(app, 'capture', 0, { kind: 'all' }), /子序列/);
  }
});
const intent = (kind) => ({ id: crypto.randomUUID(), kind, clipIds: ['take'] });
const layer = (id, start, duration) => ({ id, name: id, start, duration, effects: { grain: 18 } });
const automation = normalizeEditing().automation;
const points = [
  { frame: 12, value: 85, curve: 'bezier', ease: [0.25, 0.1, 0.25, 1] },
  { frame: 150, value: 120 },
];
function project(patch = {}) {
  const timeline = { ...emptyTimeline(), clips: [{ ...base, ...patch }] };
  const assets = {
    cam: { kind: 'video', name: '原片', asset_id: 'movie', path: '/fixture', duration: 30, has_audio: true },
    still: { kind: 'image', name: '空镜', asset_id: 'img', path: '/still' },
  };
  const editing = normalizeEditing({
    captions: [
      { id: 'one', start: 1, end: 2, text: '第一句' },
      { id: 'two', start: 3, end: 4, text: '第二句' },
    ],
  });
  timeline.transcriptSource = transcriptSource(timeline, assets);
  return { timeline, assets, editing, editorRevision: 'version', subtitles: true, captionProblem: '' };
}

test('文稿剪切按实际素材帧保留正反向两侧，右片关键帧偏移按时间线帧累计', () => {
  for (const reverse of [false, true]) {
    const { timeline, editing } = project({
      sourceDuration: 360,
      keepPitch: false,
      effects: { reverse, keyframes: { scale: points }, keyframeOffset: 4 },
    });
    const before = structuredClone(timeline);
    const result = cutSentences(timeline, editing, ['one', 'two']);
    assert.deepEqual(
      result.timeline.clips.map((clip) => [
        clip.start,
        clip.duration,
        clip.sourceDuration,
        clip.in,
        clip.effects.keyframeOffset,
      ]),
      [
        [0, 30, 60, reverse ? 360 : 60, 4],
        [30, 30, 60, reverse ? 240 : 180, 64],
        [60, 60, 120, reverse ? 60 : 300, 124],
      ]
    );
    assert.ok(
      result.timeline.clips.every((clip) => !clip.keepPitch && clip.effects.keyframes.scale === points)
    );
    assert.deepEqual(timeline, before);
  }
});

test('不能精确切到素材帧、片内曲线、定格、组或联动成员时拒绝整次剪切', () => {
  for (const patch of [
    { sourceDuration: 91 },
    { effects: { ramp: 'slowMiddle' } },
    { effects: { freeze: 43 } },
    { groupId: 'g' },
    { compoundId: 'compound' },
    { splitLinked: true, detachedFrom: 'mate' },
  ]) {
    const { timeline, editing } = project(patch);
    const original = structuredClone(timeline);
    assert.throws(() => cutSentences(timeline, editing, ['one']), /变速|素材帧|定格|编组|复合|联动/);
    assert.deepEqual(timeline, original);
  }
  const grouped = {
    ...emptyTimeline(),
    clips: [
      { ...base, duration: 30, groupId: 'g' },
      { ...base, id: 'next', start: 90, duration: 30, groupId: 'g' },
    ],
  };
  assert.throws(() => cutTimelineRanges(grouped, automation, [{ start: 30, end: 60 }]), /编组/);
  const move = cutTimelineRanges(
    { ...grouped, clips: grouped.clips.map((clip) => ({ ...clip, start: clip.start + 60 })) },
    automation,
    [{ start: 0, end: 30 }]
  );
  assert.deepEqual(
    move.clips.map((clip) => clip.start),
    [30, 120]
  );
});

test('多刀压缩同步重映射调整层两端，保留禁用标记，删空的区间移除，原对象不写入', () => {
  const { timeline, editing } = project();
  timeline.adjustments = [
    layer('before', 0, 25),
    layer('lost', 31, 17),
    layer('tail', 19, 27),
    layer('bridge', 20, 112),
    { ...layer('after', 120, 60), disabled: true },
    layer('head', 45, 36),
  ];
  const original = structuredClone(timeline);
  const ranges = [
    { start: 90, end: 120 },
    { start: 30, end: 60 },
  ];
  const expected = [
    layer('before', 0, 25),
    layer('tail', 19, 11),
    layer('bridge', 20, 52),
    { ...layer('after', 60, 60), disabled: true },
    layer('head', 30, 21),
  ];
  assert.deepEqual(cutTimelineRanges(timeline, automation, ranges).adjustments, expected);
  assert.deepEqual(cutSentences(timeline, editing, ['one', 'two']).timeline.adjustments, expected);
  assert.deepEqual(timeline, original);
});

test('MCP 拒绝无法按一比一映射的素材区间，选其他普通段仍只授权普通段', () => {
  for (const patch of [
    { sourceDuration: 360 },
    { sourceDuration: 90 },
    { effects: { reverse: true } },
    { effects: { ramp: 'fastMiddle' } },
    { effects: { freeze: 12 } },
  ]) {
    const app = project(patch);
    app.timeline.clips.push({ ...base, id: 'plain', start: 180, in: 240, duration: 30 });
    for (const scope of [selection, { kind: 'all' }, { kind: 'captions', ids: ['one'] }])
      assert.throws(() => captureMcpSelection(app, scope), /共享|选区/);
    const allowed = captureMcpSelection(app, { kind: 'clip', id: 'plain' });
    assert.deepEqual(allowed.ranges, [{ startFrame: 180, endFrame: 210 }]);
    assert.equal(allowed.clips.length, 1);
    assert.equal(allowed.clips[0].sourceStartFrame, 240);
    assert.doesNotMatch(JSON.stringify(allowed), /sourceDuration|groupId|keyframe|fixture/);
  }
});

test('MCP 无法识别的选区、非有限时码、重复字幕和超出素材出点的片段不能回落到全片', () => {
  const app = project();
  assert.throws(() => captureMcpSelection(app, { kind: 'clips', ids: ['take'] }));
  assert.throws(() => captureMcpSelection(app, { kind: 'captions', ids: ['one', 'one'] }));
  app.editing.captions[0].start = NaN;
  assert.throws(() => captureMcpSelection(app, { kind: 'captions', ids: ['one'] }));
  app.assets.cam.duration = 4;
  assert.throws(() => captureMcpSelection(app, selection));
});

test('选段识别只读取素材实际使用区间，半速保留出点之后的台词在候选之外，两倍速不漏掉后半句', async () => {
  for (const [sourceDuration, expected] of [
    [90, [['上', 0, 2]]],
    [
      360,
      [
        ['上', 0, 0.5],
        ['下', 2, 2.5],
        ['尾', 4.5, 5],
      ],
    ],
  ]) {
    const app = project({ sourceDuration });
    const speech = {
      captions: [
        { id: 'a', text: '上', start: 2, end: 3 },
        { id: 'b', text: '下', start: 6, end: 7 },
        { id: 'c', text: '尾', start: 11, end: 12 },
      ],
      words: [
        { text: '上', start: 2, end: 3, level: 'token' },
        { text: '下', start: 6, end: 7, level: 'token' },
        { text: '尾', start: 11, end: 12, level: 'token' },
      ],
      reviewRanges: [{ start: 14, end: 15 }],
      silence: [],
    };
    const snapshot = captureIntent(app, crypto.randomUUID(), 0, selection, intent('transcribe'), speech);
    assert.deepEqual(
      snapshot.transcript.captions.map((line) => [line.text, line.start, line.end]),
      expected
    );
    app.editorProject = { speechSources: new Map([['movie', speech]]) };
    const result = await requestEdit({
      app,
      id: crypto.randomUUID(),
      playheadFrame: 0,
      selection,
      referencedAssets: [],
      draft: openIntent({ text: '' }, intent('transcribe')),
      current: () => true,
      complete: async () => assert.fail('不应调用模型'),
      transcribeAsset: async () => assert.fail('不应请求素材'),
    });
    assert.deepEqual(
      result.plan.editing.captions.map((line) => [line.text, line.start, line.end]),
      expected
    );
    assert.deepEqual(result.plan.timeline.clips, app.timeline.clips);
  }
});

test('自动剪辑拒绝重建含变速、关键帧或组的片段，保留原有的校字和安全调音能力', () => {
  for (const patch of [
    { sourceDuration: 360 },
    { groupId: 'g' },
    { compoundId: 'cmp' },
    { effects: { keyframes: { scale: points } } },
  ]) {
    const app = project(patch);
    assert.equal(typeof inspectIntent(app, selection, intent('polish')), 'string');
    const snapshot = captureIntent(app, crypto.randomUUID(), 0, selection, intent('prompt'));
    assert.ok(!snapshot.actions.includes('cut'));
    assert.throws(() =>
      planTimeline(app, snapshot, {
        kind: 'timeline',
        contextId: snapshot.context.id,
        changes: [{ type: 'cut', captionId: 's1' }],
      })
    );
    for (const id of ['cleanup', 'polish', 'drama-trailer-montage'])
      assert.throws(() =>
        captureTimeline(app, crypto.randomUUID(), 0, { kind: 'all' }, 100, undefined, {
          id,
          version: 1,
          options: {},
        })
      );
    const adjusted = planTimeline(app, snapshot, {
      kind: 'timeline',
      contextId: snapshot.context.id,
      changes: [
        { type: 'caption', captionId: 's1', text: '校对' },
        { type: 'volume', clipId: 'c1', volumeDb: -4 },
      ],
    });
    assert.equal(adjusted.editing.captions[0].text, '校对');
    assert.deepEqual(adjusted.timeline.clips, [{ ...app.timeline.clips[0], volume_db: -4 }]);
  }
});

test('音量关键帧生效时不能生成不影响实际声音的基础音量候选', () => {
  const app = project({ effects: { keyframes: { volume: [{ frame: 0, value: -6 }] } } });
  assert.match(inspectIntent(app, selection, intent('audio')), /关键帧/);
  const snapshot = captureTimeline(app, crypto.randomUUID(), 0, { kind: 'all' });
  assert.throws(
    () =>
      planTimeline(app, snapshot, {
        kind: 'timeline',
        contextId: snapshot.context.id,
        changes: [{ type: 'volume', clipId: 'c1', volumeDb: -8 }],
      }),
    /关键帧/
  );
});

test('已核对的变速片段可按现有字幕加空镜，源速度变更后不得复用旧核对', () => {
  const app = project({ sourceDuration: 360 });
  const capture = () => captureIntent(app, crypto.randomUUID(), 0, selection, intent('broll'));
  const snapshot = capture();
  const result = planTimeline(app, snapshot, {
    kind: 'timeline',
    contextId: snapshot.context.id,
    changes: [{ type: 'overlay', captionId: 's1', assetId: 'a2' }],
  });
  assert.deepEqual([result.timeline.clips[1].start, result.timeline.clips[1].duration], [30, 30]);
  assert.deepEqual(result.timeline.clips[0], app.timeline.clips[0]);
  app.timeline.clips[0].sourceDuration = 180;
  assert.throws(capture, /核对/);
});

test('右键精剪收短片尾也同步调整图层，不能连带改变其他片段上的合成效果', () => {
  const app = project();
  app.timeline.adjustments = [layer('last', 60, 120)];
  const snapshot = captureIntent(app, crypto.randomUUID(), 0, selection, intent('polish'));
  const cut = () =>
    planTimeline(app, snapshot, {
      kind: 'timeline',
      contextId: snapshot.context.id,
      changes: [{ type: 'cut', captionId: 's1' }],
    });
  assert.deepEqual(cut().timeline.adjustments, [layer('last', 30, 120)]);
  app.timeline.clips.push({ ...base, track: 'v2', id: 'other' });
  assert.throws(cut, /调整层/);
});

test('只按实际素材帧校验助手视图，允许合法慢放，拒绝快速越界和无法保留的关键帧偏移', () => {
  const app = project({ sourceDuration: 90 });
  app.assets.cam.duration = 5;
  assert.doesNotThrow(() => captureTimeline(app, crypto.randomUUID(), 0, selection));
  app.timeline.clips[0].sourceDuration = 270;
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  assert.throws(() => captureTimeline(app, crypto.randomUUID(), 0, selection), /素材/);
  // 删去 1～2 秒后，右片关键帧偏移需加上原剪点之前的两秒。
  const maxFrames = 7200 * app.timeline.fps;
  const offset = project({
    effects: { keyframes: { scale: points }, keyframeOffset: maxFrames - 2 * app.timeline.fps },
  });
  const cut = cutSentences(offset.timeline, offset.editing, ['one']);
  assert.equal(cut.timeline.clips[1].effects.keyframeOffset, maxFrames);
  offset.timeline.clips[0].effects.keyframeOffset++;
  assert.throws(() => cutSentences(offset.timeline, offset.editing, ['one']), /关键帧/);
});

test('主轨波纹只传入移动轨时，不能误删仍在锁定长轨播放范围内的尾部调整层', () => {
  const app = project();
  app.timeline.tracks.push({
    id: 'overlay',
    kind: 'video',
    name: '长镜头',
    hidden: false,
    muted: true,
    locked: true,
  });
  app.timeline.clips = [
    { ...base, duration: 30 },
    { ...base, id: 'next', start: 60, duration: 30 },
    { ...base, id: 'locked', track: 'overlay', duration: 180 },
  ];
  app.timeline.adjustments = [layer('tail', 120, 45)];
  app.editing.captions = [];
  const result = planRipple(app.timeline, app.editing, app.assets, 'next', 'gap');
  assert.equal(result.timeline.clips.at(-1).duration, 180);
  assert.deepEqual(result.timeline.adjustments, [layer('tail', 90, 45)]);
});

test('联动音画仅允许共同平移，读快照时不扩大到未选的另一侧', () => {
  const app = project({ audioDetached: true });
  app.timeline.clips.push({ ...base, id: 'audio', track: 'a1', detachedFrom: 'take', splitLinked: true });
  const video = captureMcpSelection(app, selection);
  assert.deepEqual(
    video.clips.map((item) => [item.trackKind, item.muted]),
    [['video', true]]
  );
  const sound = captureMcpSelection(app, { kind: 'clip', id: 'audio' });
  assert.deepEqual(
    sound.clips.map((item) => [item.trackKind, item.muted]),
    [['audio', false]]
  );
  assert.match(inspectIntent(app, selection, intent('polish')), /联动/);
  assert.throws(() => cutSentences(app.timeline, app.editing, ['one']), /联动/);
  const shifted = { ...app.timeline, clips: app.timeline.clips.map((clip) => ({ ...clip, start: 30 })) };
  const cut = cutTimelineRanges(shifted, automation, [{ start: 0, end: 30 }]);
  assert.deepEqual(cut.clips, app.timeline.clips);
});

test('另一片段的曲线变速不阻止普通段匹配空镜或只读共享，整片快照明确拒绝', () => {
  const app = project();
  app.timeline.clips.push({
    ...base,
    id: 'tail',
    start: 180,
    in: 300,
    duration: 60,
    sourceDuration: 90,
    effects: { ramp: 'slowMiddle' },
  });
  app.timeline.adjustments = [layer('tail-grade', 180, 60)];
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const snapshot = captureIntent(app, crypto.randomUUID(), 0, selection, intent('broll'));
  assert.deepEqual(
    snapshot.context.captions.map((row) => row.id),
    ['s1', 's2']
  );
  assert.equal(captureMcpSelection(app, selection).clips.length, 1);
  assert.throws(() => captureMcpSelection(app, { kind: 'all' }), /变速/);
});

test('画面和音量关键帧、编组、复合片段、调整层不改变完整和局部快照的字段及授权时码', () => {
  const app = project({
    groupId: 'private_group',
    compoundId: 'private_compound',
    compoundName: '私有组合名',
    sourceDuration: 180,
    effects: { keyframes: { scale: points, volume: [{ frame: 12, value: -12 }] } },
  });
  app.timeline.adjustments = [layer('private_layer', 12, 138)];
  for (const scope of [{ kind: 'all' }, selection, { kind: 'captions', ids: ['one', 'two'] }]) {
    const snapshot = captureMcpSelection(app, scope);
    assert.equal(snapshot.kind, scope.kind);
    assert.deepEqual(
      snapshot.clips.map((clip) => [clip.startFrame, clip.endFrame, clip.sourceStartFrame]),
      scope.kind === 'captions'
        ? [
            [30, 60, 90],
            [90, 120, 150],
          ]
        : [[0, 180, 60]]
    );
    assert.deepEqual(Object.keys(snapshot.clips[0]).sort(), [
      'assetId',
      'clipId',
      'endFrame',
      'muted',
      'sourceStartFrame',
      'startFrame',
      'track',
      'trackKind',
    ]);
    assert.doesNotMatch(
      JSON.stringify(snapshot),
      /private|私有|fixture|volume|scale|keyframe|compound|调整层|第一句/
    );
  }
});

function session(t, app, script = true) {
  const snapshotId = crypto.randomUUID();
  const { clips } = captureMcpSelection(app, { kind: 'all' });
  const editor = {
    ready: true,
    propose(report) {
      this.result = report;
    },
    discard() {
      this.result = undefined;
    },
  };
  const connection = createEditingSession(
    snapshotId,
    () => ({ app, editor, busy: false }),
    () => true,
    {
      sessionId: 'test',
      caller: 'fixture',
      workspace: 'synthetic',
      project: 'memory',
      script,
      clips,
      receipts: new Map(),
      check: async () => {},
    }
  );
  t.after(() => connection.close());
  function call(name, args = {}) {
    return connection.call({ name, arguments: { snapshotId, ...args } });
  }
  const preview = (changes) => call('preview_timeline', { operationId: crypto.randomUUID(), changes });
  return { editor, clips, call, preview };
}

test('真实 MCP 命令在高级画面上可检查、改字、调音、加空镜，危险删句被拒绝且原工程不变', (t) => {
  const app = project({
    groupId: 'group',
    compoundId: 'compound',
    effects: { keyframes: { scale: points } },
  });
  app.timeline.adjustments = [layer('grade', 10, 120)];
  const original = structuredClone(app);
  const { call, clips, editor, preview } = session(t, app);
  const { clipId } = clips[0];
  const item = call('inspect_item', { clipId });
  assert.deepEqual([item.sourceStartFrame, item.sourceEndFrame], [60, 240]);
  assert.equal(call('inspect_caption_settings').captionCount, 2);
  assert.equal(call('read_script').items[0].text, '第一句');
  assert.equal(preview([{ type: 'cut', captionId: 's1' }]).code, 'not_ready');
  assert.equal(editor.result, undefined);
  const job = preview([
    { type: 'caption', captionId: 's1', text: '校对后' },
    { type: 'volume', clipId, volumeDb: -5 },
    { type: 'overlay', clipId, captionId: 's2' },
  ]);
  assert.equal(job.status, 'succeeded');
  const plan = editor.result.plan;
  assert.equal(plan.editing.captions[0].text, '校对后');
  assert.deepEqual(plan.timeline.adjustments, original.timeline.adjustments);
  assert.deepEqual(plan.timeline.clips[0], { ...original.timeline.clips[0], volume_db: -5 });
  const overlay = plan.timeline.clips[1];
  assert.deepEqual([overlay.start, overlay.duration, overlay.in, overlay.groupId], [90, 30, 60, undefined]);
  assert.equal(call('review_edit', { candidateId: job.candidateId }).review, 'requires_human_review');
  assert.deepEqual(app, original);
});

test('音量关键帧仅阻止覆盖该段电平，保留字幕编辑、样式、分割及正文权限限制', (t) => {
  const app = project({ effects: { keyframes: { volume: [{ frame: 0, value: -6 }] }, keyframeOffset: 7 } });
  const { call, clips, editor, preview } = session(t, app);
  const { clipId } = clips[0];
  const subtitle = { type: 'caption', captionId: 's1', text: '修改后' };
  assert.equal(preview([subtitle, { type: 'volume', clipId, volumeDb: -8 }]).code, 'not_ready');
  assert.equal(editor.result, undefined);
  assert.equal(preview([subtitle]).status, 'succeeded');
  assert.deepEqual(editor.result.plan.timeline, app.timeline);
  assert.equal(
    call('preview_caption_style', { operationId: crypto.randomUUID(), style: { fontSize: 60 } }).status,
    'succeeded'
  );
  assert.deepEqual(editor.result.plan.timeline, app.timeline);
  const split = call('preview_splits', { clipId, frames: [45], operationId: crypto.randomUUID() });
  assert.equal(split.status, 'succeeded');
  assert.deepEqual(
    editor.result.plan.timeline.clips.map((clip) => [clip.in, clip.effects.keyframeOffset]),
    [
      [60, 7],
      [105, 52],
    ]
  );
  const restricted = session(t, app, false);
  assert.equal(restricted.call('read_script').code, 'permission_denied');
  assert.equal(restricted.preview([subtitle]).code, 'permission_denied');
});

test('同工程另一个片段的音量关键帧不会拦截普通片段，过期或其他连接的编号不允许替代', (t) => {
  const app = project({ effects: { keyframes: { volume: [{ frame: 0, value: -8 }] } } });
  app.timeline.clips.push({ ...base, id: 'plain', start: 180, in: 270, duration: 90 });
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const original = structuredClone(app);
  const { clips, preview, editor } = session(t, app);
  const other = session(t, app);
  const change = { type: 'volume', clipId: clips[1].clipId, volumeDb: -4 };
  assert.equal(other.preview([change]).code, 'snapshot_stale');
  assert.equal(preview([change]).status, 'succeeded');
  assert.deepEqual(editor.result.plan.timeline.clips, [
    original.timeline.clips[0],
    { ...original.timeline.clips[1], volume_db: -4 },
  ]);
  assert.deepEqual(app, original);
});

test('只读选段的源出点不得越过协议最大帧，停用的倒放和曲线不改变取材边界', () => {
  const app = project({ in: 107820, effects: { disabled: true, reverse: true, ramp: 'fastMiddle' } });
  app.assets.cam.duration = 3601;
  assert.equal(captureMcpSelection(app, selection).clips[0].sourceStartFrame, 107820);
  app.timeline.clips[0].in++;
  assert.throws(() => captureMcpSelection(app, selection), /共享范围/);
  const first = captureMcpSelection(app, { kind: 'captions', ids: ['one'] });
  assert.deepEqual(
    first.clips.map((clip) => [clip.startFrame, clip.endFrame, clip.sourceStartFrame]),
    [[30, 60, 107851]]
  );
});

test('分离原声可单独调音，不能写回已分离的画面、截取未共享画面或单独切开联动成员', (t) => {
  const app = project({ audioDetached: true });
  app.timeline.clips.push({
    ...base,
    id: 'sound',
    track: 'a1',
    in: 300,
    detachedFrom: 'take',
    splitLinked: true,
  });
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const { call, clips, editor, preview } = session(t, app);
  const [video, sound] = clips;
  for (const { clipId } of clips)
    assert.equal(
      call('preview_splits', { operationId: crypto.randomUUID(), clipId, frames: [60] }).code,
      'not_ready'
    );
  assert.equal(preview([{ type: 'volume', clipId: video.clipId, volumeDb: -8 }]).code, 'not_ready');
  assert.equal(preview([{ type: 'overlay', clipId: sound.clipId, captionId: 's1' }]).code, 'not_ready');
  assert.equal(preview([{ type: 'volume', clipId: sound.clipId, volumeDb: -7 }]).status, 'succeeded');
  assert.deepEqual(editor.result.plan.timeline.clips, [
    app.timeline.clips[0],
    { ...app.timeline.clips[1], volume_db: -7 },
  ]);
});

test('删除有间隙的末段时，调整层裁到余下画面末帧，不留下空图层', () => {
  const { timeline, editing } = project();
  timeline.clips = [
    { ...base, duration: 45 },
    { ...base, id: 'tail', start: 90, duration: 30 },
  ];
  timeline.adjustments = [layer('keep', 30, 60), layer('drop', 60, 60)];
  const result = cutSentences(timeline, { ...editing, captions: editing.captions.slice(1) }, ['two']);
  assert.deepEqual(result.timeline.adjustments, [layer('keep', 30, 15)]);
});
