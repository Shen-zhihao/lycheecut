// 使用内存中的十秒工程验证 AI 逐项采纳、轨道摘要和历史对话隔离。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    if (name.startsWith('@/packages/'))
      return next(new URL('../../' + name.slice(2), import.meta.url).href, context);
    return { shortCircuit: true, url: new URL(`../src/${name.slice(2)}/index.ts`, import.meta.url).href };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');
const { applyVisualChanges, isVisualChange } = await import('@/domain/timelineEditing');
const { transcriptSource } = await import('@/domain/multitrack');
const { validateTimeline } = await import('@/packages/renderer/timeline.cjs');
const { captureTimeline } = await import('@/pages/smartEdit/lib/editProposal');
const { changeLabel, conversationStorageKey, conversationSummary, parseProposal, planSelectedChanges } =
  await import('@/pages/smartEdit/components/LocalEditAssistant/lib/editCandidate');
const { normalizeEditing } = await import('@/packages/renderer/runtime/editing.js');

function fixture() {
  const assets = {
    main: { name: '采访.mp4', path: 'main.mp4', kind: 'video', duration: 10 },
    music: { name: '片头.wav', path: 'intro.wav', kind: 'audio', duration: 1 },
    photo: { name: '海边.jpg', path: 'photo.jpg', kind: 'image' },
  };
  const timeline = emptyTimeline();
  const clip = { start: 0, in: 0, volume_db: 0, fade_in: 0, fade_out: 0 };
  timeline.clips = [
    { ...clip, id: 'interview', track: 'v1', asset: 'main', duration: 300 },
    { ...clip, id: 'intro', track: 'a1', asset: 'music', duration: 30 },
  ];
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const editing = normalizeEditing({
    captions: [
      { id: 'one', start: 1, end: 3, text: '第一句' },
      { id: 'two', start: 4, end: 6, text: '第二句' },
    ],
  });
  const app = { editorRevision: 'original', assets, timeline, editing, subtitles: false };
  const snapshot = captureTimeline(app, crypto.randomUUID(), 97, { kind: 'all' });
  const proposal = {
    kind: 'timeline',
    contextId: snapshot.context.id,
    changes: [
      { type: 'volume', clipId: 'c1', volumeDb: -3 },
      { type: 'caption', captionId: 's2', text: '改后的第二句' },
    ],
  };
  return { app, snapshot, proposal };
}

const grade = { type: 'grade', clipId: 'c1', look: 'cinema', intensity: 75 };
const title = { type: 'title', clipId: 'c1', text: '周末特价', preset: 'price' };
const transition = { type: 'transition', clipId: 'c3', style: 'wipe', frames: 12 };
const keyframe = { type: 'keyframe', clipId: 'c1', channel: 'scale', frame: 0, value: 101.5 };

test('模型可组合八种动作，只接受本轮编号、固定字段和不冲突的目标', () => {
  const { proposal } = fixture();
  const parse = (...changes) => parseProposal(JSON.stringify({ ...proposal, changes }));
  const mixed = [
    ...proposal.changes,
    { type: 'overlay', captionId: 's2', assetId: 'a3' },
    { type: 'cut', captionId: 's1' },
    grade,
    title,
    transition,
    keyframe,
    { ...keyframe, frame: 299, value: 160 },
    { ...keyframe, channel: 'x', value: -8 },
  ];
  assert.deepEqual(parse(...mixed)?.changes, mixed);
  for (const change of [grade, title, transition, keyframe]) {
    assert.equal(isVisualChange(change), true);
    assert.equal(isVisualChange({ ...change, clipId: 'take_01-B' }), true);
    assert.equal(parse({ ...change, clipId: 'take_01-B' }), undefined);
    assert.equal(parse({ ...change, clipId: 'c101' }), undefined);
    assert.equal(parse({ ...change, clipId: 'c0' }), undefined);
    assert.equal(parse(change, change), undefined);
    assert.equal(isVisualChange({ ...change, path: 'untrusted' }), false);
    assert.equal(isVisualChange({ ...change, clipId: '/movie.mp4' }), false);
    for (const key of Object.keys(change)) {
      const partial = { ...change };
      delete partial[key];
      assert.equal(isVisualChange(partial), false);
    }
  }
  assert.equal(parse(keyframe, { ...keyframe, value: 155 }), undefined);
  assert.equal(parse(...Array.from({ length: 21 }, (_, frame) => ({ ...keyframe, frame }))), undefined);
  assert.ok(parse({ ...title, text: '🎬'.repeat(60) }));
  for (const change of [
    { ...grade, look: 'custom' },
    ...[-1, 0.5, 101, '75'].map((intensity) => ({ ...grade, intensity })),
    { ...title, preset: 'image' },
    ...[' ', '字'.repeat(61), '无\0效', '两\n行'].map((text) => ({ ...title, text })),
    { ...transition, style: 'smooth' },
    ...[0, 61, 4.5, '10'].map((frames) => ({ ...transition, frames })),
    { ...keyframe, frame: -1 },
    { ...keyframe, frame: 1.5 },
    { ...keyframe, channel: 'volume' },
    { ...keyframe, value: Infinity },
    { ...keyframe, value: '20' },
  ]) {
    assert.equal(isVisualChange(change), false);
    assert.equal(parse(grade, change), undefined);
  }
  for (const [channel, min, max] of [
    ['x', -100, 100],
    ['y', -100, 100],
    ['scale', 10, 300],
    ['rotation', -360, 360],
    ['opacity', 0, 100],
  ]) {
    for (const value of [min, max]) assert.ok(parse({ ...keyframe, channel, value }));
    for (const value of [min - 0.1, max + 0.1])
      assert.equal(parse({ ...keyframe, channel, value }), undefined);
  }
});

test('调色、图文、关键帧与音量按勾选重算，保留原有曲线、片外点和字幕状态', () => {
  const { app, snapshot, proposal } = fixture();
  app.timeline.clips[0].effects = {
    exposure: 0.5,
    keyframeOffset: 8,
    keyframes: {
      scale: [
        { frame: 5, value: 105 },
        { frame: 8, value: 150, curve: 'hold' },
      ],
    },
  };
  const original = structuredClone(app);
  const changes = [grade, title, { ...keyframe, frame: 299, value: 200 }, keyframe, proposal.changes[0]];
  const select = (...excluded) => planSelectedChanges(app, snapshot, { ...proposal, changes }, excluded);
  const { plan, tracks } = select();
  assert.deepEqual(tracks, ['视频 1', '图文']);
  assert.equal(plan.timeline.clips[0].volume_db, -3);
  assert.deepEqual(plan.timeline.clips[0].effects, {
    exposure: 0.5,
    look: 'cinema',
    intensity: 75,
    keyframeOffset: 8,
    keyframes: {
      scale: [
        { frame: 5, value: 105 },
        { frame: 8, value: 101.5, curve: 'hold' },
        { frame: 307, value: 200 },
      ],
    },
  });
  const [graphic] = plan.timeline.graphics;
  assert.deepEqual(
    [graphic.kind, graphic.text, graphic.start, graphic.duration],
    ['text', '周末特价', 0, 90]
  );
  assert.equal(plan.subtitles, false);
  assert.equal(validateTimeline(plan.timeline, app.assets), 300);
  assert.deepEqual(select(0, 2, 3, 4).tracks, ['图文']);
  assert.equal(select(1).plan.timeline.graphics, undefined);
  assert.deepEqual(select(0, 1, 2, 3, 4), { plan: undefined, tracks: [] });
  assert.match(changeLabel(grade, snapshot), /片段 1.*电影.*75%/);
  assert.match(changeLabel(title, snapshot), /价格牌.*周末特价/);
  assert.match(changeLabel(keyframe, snapshot), /缩放.*0.*101.5%/);
  assert.match(changeLabel(transition, snapshot), /擦除.*12 帧/);
  assert.deepEqual(app, original);
});

test('视觉候选不能越过选区、音轨、锁轨、旁路和片尾，也不能把无效批次部分应用', () => {
  const { app, snapshot, proposal } = fixture();
  const plan = (change, scope = snapshot) =>
    planSelectedChanges(app, scope, { ...proposal, changes: [proposal.changes[0], change] }, []);
  const restricted = captureTimeline(app, proposal.contextId, 0, { kind: 'clip', id: 'intro' });
  const sentence = captureTimeline(app, proposal.contextId, 0, { kind: 'captions', ids: ['one'] });
  for (const change of [grade, title, keyframe, transition]) {
    for (const scope of [restricted, sentence])
      assert.throws(() => planSelectedChanges(app, scope, { ...proposal, changes: [change] }, []), /选区/);
    assert.throws(() => plan({ ...change, clipId: 'c2' }), /画面|视频/);
  }
  assert.throws(() => plan({ ...keyframe, frame: 300 }), /关键帧/);
  assert.throws(() => plan({ ...grade, clipId: 'interview' }), /选区/);
  assert.throws(() => plan({ ...grade, intensity: 200 }), /参数|无效/);
  for (const patch of [{ disabled: true }, { effects: { disabled: true } }]) {
    const clip = app.timeline.clips[0];
    app.timeline.clips[0] = { ...clip, ...patch };
    assert.throws(
      () => planSelectedChanges(app, snapshot, { ...proposal, changes: [grade] }, []),
      /启用|禁用/
    );
    app.timeline.clips[0] = clip;
  }
  app.timeline.tracks[1].locked = true;
  assert.throws(() => planSelectedChanges(app, snapshot, { ...proposal, changes: [title] }, []), /锁/);
  assert.equal(app.timeline.clips[0].volume_db, 0);
  assert.equal(app.timeline.graphics, undefined);
});

function junction() {
  const { app, proposal } = fixture();
  const first = app.timeline.clips[0];
  first.duration = 120;
  const right = { ...first, id: 'second', in: 30, start: 120, duration: 180 };
  app.timeline.clips.unshift(right);
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const snapshot = captureTimeline(app, proposal.contextId, 120, { kind: 'all' });
  return { app, snapshot, proposal, right, first };
}

test('按同轨时间定位接点，延长片头只取原素材余量，片尾、原有音画与关键帧绝对位置不变', () => {
  const { app, snapshot, proposal, right } = junction();
  assert.match(changeLabel(transition, snapshot, app.timeline), /片头前延 12 帧.*180 → 192 帧.*片尾不动/);
  right.effects = { keyframes: { volume: [{ frame: 30, value: -2 }] } };
  const original = structuredClone(app);
  const changes = [transition, { ...keyframe, clipId: 'c3', frame: 7 }];
  const { plan } = planSelectedChanges(app, snapshot, { ...proposal, changes }, []);
  const next = plan.timeline.clips[0];
  assert.deepEqual([next.start, next.in, next.duration, next.fade_in], [108, 18, 192, 12]);
  assert.equal(next.effects.transition, 'wipe');
  assert.equal(next.effects.keyframeOffset, -12);
  assert.deepEqual(next.effects.keyframes, {
    volume: [{ frame: 30, value: -2 }],
    scale: [{ frame: 7, value: 101.5 }],
  });
  assert.deepEqual(plan.timeline.clips.slice(1), app.timeline.clips.slice(1));
  assert.equal(plan.timeline.transcriptSource, transcriptSource(plan.timeline, app.assets));
  assert.equal(plan.sourceDuration, 10);
  assert.equal(validateTimeline(plan.timeline, app.assets), 300);
  assert.deepEqual(plan.editing, app.editing);
  const direct = applyVisualChanges(
    app.timeline,
    changes.toReversed().map((change) => ({ ...change, clipId: right.id }))
  );
  assert.deepEqual(direct.clips, plan.timeline.clips);
  const resized = applyVisualChanges(direct, [
    { ...transition, clipId: right.id, frames: 8, style: 'black' },
  ]);
  assert.match(changeLabel({ ...transition, frames: 8 }, snapshot, direct), /片头收回 4 帧.*192 → 188 帧/);
  assert.match(changeLabel(transition, snapshot, direct), /保持原剪点/);
  const updated = resized.clips[0];
  assert.deepEqual(
    [updated.start, updated.in, updated.duration, updated.effects.keyframeOffset],
    [112, 22, 188, -8]
  );
  assert.equal(validateTimeline(resized, app.assets), 300);
  assert.deepEqual(app, original);
});

test('转场两侧的独立淡入不能挤入新接点，倒放只取素材尾部余量', () => {
  const { app, first, right } = junction();
  const change = { ...transition, clipId: right.id };
  first.fade_in = 110;
  first.effects = { audioIn: 0 };
  assert.throws(() => applyVisualChanges(app.timeline, [change], app.assets), /余量|淡入/);
  first.fade_in = 0;
  right.effects = { reverse: true };
  right.in = 109;
  assert.throws(() => applyVisualChanges(app.timeline, [change], app.assets), /原素材余量/);
  right.in = 108;
  const applied = applyVisualChanges(app.timeline, [change], app.assets);
  assert.equal(validateTimeline(applied, app.assets), 300);
  assert.equal(applied.clips[0].in, 108);
});

test('转场拒绝错误接点、三段重叠、独立淡变冲突、素材余量不足与联动错位', () => {
  for (const mutate of [
    ({ right }) => {
      right.in = 11;
    },
    ({ first }) => {
      first.duration = 119;
    },
    ({ first }) => {
      first.disabled = true;
    },
    ({ first }) => {
      first.effects = { audioIn: 110 };
    },
    ({ right }) => {
      right.fade_in = 6;
    },
    ({ right }) => {
      right.sourceDuration = 120;
    },
    ({ right }) => {
      right.effects = {
        speedRamp: [
          { at: 0, speed: 1 },
          { at: 1, speed: 2 },
        ],
      };
    },
    ({ right }) => {
      right.duration = 1;
    },
    ({ right }) => {
      right.groupId = 'linked';
    },
    ({ app, first }) => {
      app.timeline.clips.push({ ...first, id: 'before', start: 0, duration: 110 });
      Object.assign(first, { start: 100, duration: 20, fade_in: 10 });
    },
  ]) {
    const current = junction();
    mutate(current);
    const { app, right } = current;
    const before = structuredClone(app);
    assert.throws(
      () =>
        applyVisualChanges(
          app.timeline,
          [
            { ...grade, clipId: right.id },
            { ...transition, clipId: right.id },
          ],
          app.assets
        ),
      /余量|相邻|启用|转场|重叠|淡变|变速|编组/
    );
    assert.deepEqual(app, before);
  }
});

test('共享转场计划只延续已核对的台词时钟，选段不能取用选区之前的画面', () => {
  const { app, proposal, right } = junction();
  const change = { ...transition, clipId: right.id };
  const snapshot = captureTimeline(app, proposal.contextId, 120, { kind: 'clip', id: right.id });
  assert.throws(() => planSelectedChanges(app, snapshot, { ...proposal, changes: [transition] }, []), /选区/);
  const verified = applyVisualChanges(app.timeline, [change], app.assets);
  assert.equal(verified.transcriptSource, transcriptSource(verified, app.assets));
  app.timeline.transcriptSource = '待复核';
  assert.equal(applyVisualChanges(app.timeline, [change], app.assets).transcriptSource, '待复核');
});

test('转场保护自由变速和带关键帧的蒙版，只换样式时保留剪点和蒙版，静态蒙版仍可延伸', () => {
  const { app, right } = junction();
  const points = [
    { x: 0, y: 0 },
    { x: 80, y: 0 },
    { x: 50, y: 60 },
  ];
  const regionMask = { points, mode: 'cutout', inverted: false, feather: 0 };
  const change = { ...transition, clipId: right.id };
  right.effects = { regionMask };
  const next = applyVisualChanges(app.timeline, [change], app.assets);
  assert.equal(next.clips[0].start, 108);
  for (const patch of [
    { regionMask: { ...regionMask, keyframes: [{ frame: 122, points }] } },
    {
      speedRamp: [
        { at: 0, speed: 1 },
        { at: 1, speed: 2 },
      ],
    },
  ]) {
    right.effects = patch;
    assert.throws(() => applyVisualChanges(app.timeline, [change], app.assets), /蒙版|变速/);
    next.clips[0].effects = { ...patch, transition: 'wipe' };
    const swap = applyVisualChanges(next, [{ ...change, style: 'dissolve' }], app.assets);
    assert.deepEqual(swap.clips[0], { ...next.clips[0], effects: { ...patch, transition: 'dissolve' } });
    assert.throws(() => applyVisualChanges(next, [{ ...change, frames: 8 }], app.assets), /蒙版|变速/);
  }
});

test('八种动作在原时钟上组合，删句会收拢转场和图文，不能吞掉打点的画面', () => {
  const { app, snapshot, proposal } = junction();
  const original = structuredClone(app);
  const cut = { type: 'cut', captionId: 's1' };
  const changes = [
    cut,
    ...proposal.changes,
    { type: 'overlay', captionId: 's2', assetId: 'a3' },
    grade,
    { ...title, clipId: 'c3' },
    transition,
    { ...keyframe, clipId: 'c3', frame: 12 },
  ];
  const { plan } = planSelectedChanges(app, snapshot, { ...proposal, changes }, []);
  assert.equal(validateTimeline(plan.timeline, app.assets), 240);
  assert.equal(plan.timeline.graphics[0].start, 60);
  assert.equal(plan.timeline.clips.find((clip) => clip.id === 'second').start, 48);
  assert.equal(plan.timeline.clips.find((clip) => clip.id === 'interview').effects.look, 'cinema');
  assert.equal(plan.timeline.clips.find((clip) => clip.id === 'interview').volume_db, -3);
  assert.equal(plan.timeline.clips.at(-1).asset, 'photo');
  assert.equal(plan.editing.captions[0].text, '改后的第二句');
  assert.throws(
    () =>
      planSelectedChanges(
        app,
        snapshot,
        {
          ...proposal,
          changes: [cut, { ...keyframe, frame: 50 }],
        },
        []
      ),
    /剪切|关键帧/
  );
  assert.deepEqual(app, original);
});

test('长图文保留全部文字，按画幅适配字号和边距，不挤出画布或延长短片', () => {
  const { app } = fixture();
  app.timeline.clips[0].duration = 20;
  for (const preset of ['title', 'price', 'badge']) {
    const text = '荔'.repeat(60);
    const result = applyVisualChanges(app.timeline, [{ ...title, text, preset, clipId: 'interview' }]);
    const [layer] = result.graphics;
    assert.equal(layer.text, text);
    assert.equal(layer.duration, 20);
    assert.ok(Math.round((result.height * layer.fontSize) / 100) * 60 <= (result.width * layer.width) / 100);
    assert.ok(layer.x >= layer.width / 2 && layer.x + layer.width / 2 <= 100);
  }
  const short = applyVisualChanges(app.timeline, [{ ...title, clipId: 'interview', text: '¥99' }]);
  const [price] = short.graphics;
  assert.deepEqual([price.x, price.width, price.fontSize], [24, 38, 6]);
  const portrait = { ...app.timeline, width: 1080, height: 1920 };
  const text = '今日鲜荔'.repeat(15);
  const [badge] = applyVisualChanges(portrait, [
    { ...title, clipId: 'interview', preset: 'badge', text },
  ]).graphics;
  assert.equal(badge.text.replaceAll('\n', ''), text);
  for (const line of badge.text.split('\n'))
    assert.ok(Math.round((1920 * badge.fontSize) / 100) * line.length <= (1080 * badge.width) / 100);
});

test('图片片头可延伸，标题受片尾和图文容量约束，已有片尾图文不会被截短', () => {
  const { app, right, snapshot, proposal } = junction();
  Object.assign(right, { asset: 'photo', in: 0 });
  const changes = [
    { ...transition, clipId: 'second' },
    { ...title, clipId: 'interview', preset: 'badge' },
  ];
  const next = applyVisualChanges(app.timeline, changes, app.assets);
  assert.equal(next.clips[0].in, 0);
  assert.equal(validateTimeline(next, app.assets), 300);
  const [text] = next.graphics;
  app.timeline.graphics = [{ ...text, id: 'end', start: 300, duration: 90 }];
  const { plan } = planSelectedChanges(app, snapshot, { ...proposal, changes: [grade] }, []);
  assert.equal(plan.sourceDuration, 13);
  app.timeline.graphics = Array.from({ length: 64 }, (_, index) => ({ ...text, id: 'label-' + index }));
  assert.throws(() => applyVisualChanges(app.timeline, changes, app.assets), /图文|64/);
  const points = Array.from({ length: 32 }, (_, frame) => ({ frame, value: 100 }));
  right.effects = { keyframes: { scale: points } };
  assert.throws(() => applyVisualChanges(app.timeline, [{ ...keyframe, clipId: right.id, frame: 32 }]), /32/);
  assert.equal(
    applyVisualChanges(app.timeline, [{ ...keyframe, clipId: right.id }]).clips[0].effects.keyframes.scale
      .length,
    32
  );
});

test('只勾调音时不改变字幕或片头，重选生成新预览，取消全部不再有可应用的方案', () => {
  const { app, snapshot, proposal } = fixture();
  const all = planSelectedChanges(app, snapshot, proposal, []);
  assert.deepEqual(all.tracks, ['视频 1', '字幕']);
  assert.equal(all.plan.editing.captions[1].text, '改后的第二句');
  assert.equal(all.plan.timeline.clips[0].volume_db, -3);
  const volume = planSelectedChanges(app, snapshot, proposal, [1]);
  assert.notEqual(volume.plan, all.plan);
  assert.deepEqual(volume.tracks, ['视频 1']);
  assert.equal(volume.plan.timeline.clips[0].volume_db, -3);
  assert.deepEqual(volume.plan.editing.captions, app.editing.captions);
  assert.equal(volume.plan.subtitles, false);
  assert.equal(app.timeline.clips[0].volume_db, 0);
  const caption = planSelectedChanges(app, snapshot, proposal, [0]);
  assert.deepEqual(caption.tracks, ['字幕']);
  assert.deepEqual(caption.plan.timeline, app.timeline);
  assert.equal(caption.plan.subtitles, true);
  assert.deepEqual(planSelectedChanges(app, snapshot, proposal, [1, 0]), { plan: undefined, tracks: [] });
  assert.notEqual(planSelectedChanges(app, snapshot, proposal, []).plan, all.plan);
});

test('删句只统计移动的轨道和字幕，叠加空镜只统计新增轨道', () => {
  const { app, snapshot, proposal } = fixture();
  const changes = [
    { type: 'cut', captionId: 's1' },
    { type: 'overlay', captionId: 's2', assetId: 'a3' },
  ];
  const cut = planSelectedChanges(app, snapshot, { ...proposal, changes }, [1]);
  assert.deepEqual(cut.tracks, ['视频 1', '字幕']);
  assert.equal(cut.plan.sourceDuration, 8);
  assert.equal(cut.plan.editing.captions[0].start, 2);
  const overlay = planSelectedChanges(app, snapshot, { ...proposal, changes }, [0]);
  assert.deepEqual(overlay.tracks, ['空镜']);
  assert.equal(overlay.plan.timeline.clips.at(-1).asset, 'photo');
  assert.match(changeLabel(changes[1], snapshot), /第 2 句.*海边.jpg/);
  assert.match(changeLabel(proposal.changes[0], snapshot), /采访.mp4.*0 → -3 dB/);
});

test('重新勾选仍拒绝旧工程、旧上下文和越界的选区', () => {
  const { app, snapshot, proposal } = fixture();
  assert.throws(
    () => planSelectedChanges({ ...app, editorRevision: 'new' }, snapshot, proposal, [0]),
    /已变化/
  );
  assert.throws(
    () => planSelectedChanges(app, snapshot, { ...proposal, contextId: crypto.randomUUID() }, [1]),
    /已变化/
  );
  const restricted = captureTimeline(app, proposal.contextId, 73, { kind: 'captions', ids: ['one'] });
  assert.throws(() => planSelectedChanges(app, restricted, proposal, [0]), /选区外/);
  assert.throws(() => planSelectedChanges(app, restricted, proposal, [1]), /超出本轮选区/);
});

test('主时间线继续读取工程对话，其他时间线分开保存', () => {
  assert.equal(conversationStorageKey('project'), 'lycheecut.ai-conversation:project');
  assert.equal(conversationStorageKey('project', 'main'), conversationStorageKey('project'));
  assert.equal(conversationStorageKey(null, 'main'), 'lycheecut.ai-conversation:draft');
  assert.notEqual(conversationStorageKey('project', 'alt'), conversationStorageKey('project', 'main'));
  assert.notEqual(conversationStorageKey('project', 'alt'), conversationStorageKey('project', 'second'));
});

test('旧对话的 JSON 和无效回复均不显示原文，也不能恢复待确认状态', () => {
  const { proposal } = fixture();
  const reply = '```json\n' + JSON.stringify(proposal) + '\n```';
  const turn = { id: 'old', reply, status: 'candidate' };
  assert.deepEqual(parseProposal(reply), proposal);
  assert.equal(conversationSummary(turn).status, 'ready');
  assert.equal(conversationSummary(turn).reply, '提出了 2 项剪辑建议。');
  assert.equal(turn.reply, reply);
  assert.equal(conversationSummary(turn, 'old').status, 'candidate');
  const invalid = conversationSummary({ ...turn, status: 'failed', reply: '{"internal":' });
  assert.doesNotMatch(invalid.reply, /internal|\{/);
  assert.equal(invalid.status, 'failed');
});
