// 在内存工程中验证剪贴板、片段编辑和单次与批量波纹，联动原声沿用画面片段 ID。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return { shortCircuit: true, url: new URL(name.slice(2) + '/index.ts', source).href };
  },
});
after(() => hooks.deregister());

const { emptyTimeline, splitClip } = await import('@/domain/timeline');
const { transcriptSource } = await import('@/domain/multitrack');
const { planRipple } = await import('@/pages/smartEdit/lib/timelineInteraction');
const {
  copyClips,
  pasteClips,
  duplicateClips,
  removeClips,
  joinClips,
  replaceClip,
  copyAttributes,
  pasteAttributes,
  closeAllGaps,
  rippleDeleteClips,
} = await import('./index.ts');

function clip(id, start, changes = {}) {
  return {
    id,
    start,
    track: 'v1',
    asset: 'shot',
    in: 0,
    duration: 30,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
    ...changes,
  };
}

function project(...clips) {
  const timeline = emptyTimeline();
  timeline.tracks.push({ ...timeline.tracks[1], id: 'v2', name: '副画面' });
  timeline.clips = clips;
  const assets = {
    shot: { kind: 'video', has_audio: true, duration: 20, name: '主片', path: '/shot', asset_id: 'shot' },
    other: { kind: 'video', has_audio: true, duration: 4, name: '副片', path: '/other', asset_id: 'other' },
    score: { kind: 'audio', duration: 6, name: '配乐', path: '/score', asset_id: 'score' },
    still: { kind: 'image', name: '图片', path: '/still', asset_id: 'still' },
  };
  const editing = { captions: [], automation: { version: 1, points: [{ at: 0, speed: 1, gain: 1 }] } };
  return { timeline, editing, assets };
}

test('联动原声去重，按最早点粘贴，素材入点、间隙、静音及 LUT 均来自独立快照', () => {
  const lut = { name: 'film', size: 2, values: Array(24).fill(0.5) };
  const app = project(
    clip('last', 92, { in: 180, disabled: true }),
    clip('first', 20, { in: 9, audioMuted: true, effects: { look: 'custom', lut } })
  );
  const copy = copyClips(app, ['last', 'first', 'first']);
  lut.values[0] = 0.2;
  const before = structuredClone(app);
  const { timeline, ids } = pasteClips(app, copy, 'v2', 10);
  const pasted = timeline.clips.slice(2);
  assert.deepEqual(
    pasted.map((item) => [item.track, item.start, item.in]),
    [
      ['v2', 10, 9],
      ['v2', 82, 180],
    ]
  );
  assert.deepEqual(
    ids,
    pasted.map((item) => item.id)
  );
  assert.equal(new Set(timeline.clips.map((item) => item.id)).size, 4);
  assert.equal(pasted[0].audioMuted, true);
  assert.equal(pasted[1].disabled, true);
  assert.equal(pasted[0].effects.lut.values[0], 0.5);
  pasted[0].effects.lut.values[0] = 0.9;
  const again = pasteClips(app, copy, 'v2', 10);
  assert.equal(again.timeline.clips[2].effects.lut.values[0], 0.5);
  assert.notEqual(again.ids[0], ids[0]);
  assert.deepEqual(app, before);
});

test('保留选区内部叠化，目标已有片段即使刚好满足叠化长度也不能覆盖', () => {
  const app = project(
    clip('left', 0),
    clip('right', 25, { fade_in: 5, effects: { transition: 'wipe' } }),
    clip('busy', 0, { track: 'v2' })
  );
  const copy = copyClips(app, ['right', 'left']);
  const { timeline } = pasteClips(app, copy, 'v2', 30);
  assert.equal(timeline.clips.at(-1).start, 55);
  assert.equal(timeline.clips.at(-1).effects.transition, 'wipe');
  assert.throws(() => pasteClips(app, copyClips(app, ['right']), 'v2', 25), /占用|重叠/);
  assert.throws(() => pasteClips(app, copy, 'a1', 0), /类型|音频轨/);
  for (const frame of [-1, 0.5, NaN, 215946])
    assert.throws(() => pasteClips(app, copy, 'v2', frame), /帧|时间|分钟/);
  assert.equal(pasteClips(app, copy, 'v2', 215945).timeline.clips.at(-1).start, 215970);
});

test('粘贴时重新检查锁定、槽位绑定、素材在线状态和剩余时长', () => {
  const app = project(clip('first', 0, { in: 30 }));
  const copy = copyClips(app, ['first']);
  app.timeline.tracks[2].locked = true;
  assert.throws(() => pasteClips(app, copy, 'v2', 0), /锁/);
  app.timeline.tracks[2].locked = false;
  const original = app.assets.shot;
  for (const patch of [{ missing: true }, { path: '' }, { asset_id: 'rebound' }, { duration: 1.99 }]) {
    app.assets.shot = { ...original, ...patch };
    assert.throws(() => pasteClips(app, copy, 'v2', 0), /素材|重新关联/);
  }
});

test('各轨独立追加，保留本轨所选片段的间距和未选片段，禁止超过 1000 段', () => {
  const app = project(
    clip('first', 20),
    clip('later', 60),
    clip('tail', 100),
    clip('music', 5, { track: 'a1', asset: 'score' })
  );
  const { timeline, ids } = duplicateClips(app, ['first', 'later', 'music', 'first']);
  assert.equal(ids.length, 3);
  assert.deepEqual(
    timeline.clips.slice(4).map((item) => [item.track, item.start]),
    [
      ['a1', 35],
      ['v1', 130],
      ['v1', 170],
    ]
  );
  const full = project(...Array.from({ length: 999 }, (_, index) => clip(String(index), index * 30)));
  assert.equal(duplicateClips(full, ['0']).timeline.clips.length, 1000);
  assert.throws(() => duplicateClips(full, ['0', '1']), /1000/);
});

test('分离原声只可放在音轨，成对复制时跟随新画面 ID，移除声音不会打开画面原声', () => {
  const app = project(
    clip('video', 0, { audioDetached: true }),
    clip('audio', 0, { track: 'a1', detachedFrom: 'video', volume_db: -8 })
  );
  const copy = copyClips(app, ['audio']);
  assert.throws(() => pasteClips(app, copy, 'v2', 30), /类型|音频轨/);
  assert.equal(pasteClips(app, copy, 'a1', 30).timeline.clips.at(-1).detachedFrom, 'video');
  const { timeline } = duplicateClips(app, ['audio', 'video']);
  const added = timeline.clips.slice(2);
  assert.equal(
    added.find((item) => item.track === 'a1').detachedFrom,
    added.find((item) => item.track === 'v1').id
  );
  assert.deepEqual(removeClips(app, ['audio', 'audio']).clips, [app.timeline.clips[0]]);
  assert.deepEqual(removeClips(app, ['video']).clips, [app.timeline.clips[1]]);
  app.assets.shot.has_audio = false;
  assert.throws(() => duplicateClips(app, ['audio']), /原声|分离/);
});

test('旧原声剪贴板不能指向已恢复原声或已替换素材的画面，原画面移除后仍可独立播放', () => {
  const app = project(
    clip('video', 0, { audioDetached: true }),
    clip('audio', 0, { track: 'a1', detachedFrom: 'video' })
  );
  const copy = copyClips(app, ['audio']);
  app.timeline.clips = [clip('video', 0)];
  assert.throws(() => pasteClips(app, copy, 'a1', 0), /原声|分离|关联/);
  app.timeline.clips = [clip('video', 0, { audioDetached: true, asset: 'other' })];
  assert.throws(() => pasteClips(app, copy, 'a1', 0), /原声|分离|关联/);
  app.timeline.clips = [];
  assert.equal(pasteClips(app, copy, 'a1', 0).timeline.clips[0].asset, 'shot');
});

test('不重叠的同类跨轨选区可贴到单轨，交叠或混合类型的选区不能被压到一起', () => {
  const app = project(
    clip('one', 0),
    clip('two', 40, { track: 'v2' }),
    clip('sound', 80, { track: 'a1', asset: 'score' })
  );
  const paste = pasteClips(app, copyClips(app, ['one', 'two']), 'v1', 30);
  assert.deepEqual(
    paste.timeline.clips.slice(-2).map((item) => [item.track, item.start]),
    [
      ['v1', 30],
      ['v1', 70],
    ]
  );
  assert.throws(() => copyClips(app, ['one', 'sound']), /类型|音频/);
  app.timeline.clips[1] = clip('two', 25, { track: 'v2', fade_in: 5 });
  assert.throws(() => copyClips(app, ['one', 'two']), /重叠|交叠/);
});

test('混合选区中一段失效、锁定、离线或未授权均拒绝整批修改，原工程不变', () => {
  const app = project(clip('first', 0), clip('second', 30, { track: 'v2', asset: 'other' }));
  for (const operation of [copyClips, duplicateClips, removeClips]) {
    assert.throws(() => operation(app, []), /选择/);
    assert.throws(() => operation(app, ['first', 'unknown']), /选择|片段/);
    assert.throws(() => operation({ ...app, timeline: undefined }, ['first']), /时间线/);
    for (const change of [
      (current) => {
        current.timeline.tracks[2].locked = true;
      },
      (current) => {
        current.assets.other.missing = true;
      },
      (current) => {
        delete current.assets.other.asset_id;
      },
    ]) {
      const current = structuredClone(app);
      change(current);
      const before = structuredClone(current);
      assert.throws(() => operation(current, ['first', 'second']), /锁|素材|关联/);
      assert.deepEqual(current, before);
    }
  }
});

test('正放和倒放经两次分割后可还原，保留外侧叠化、独立声音淡变与连续运动进度', () => {
  for (const reverse of [false, true]) {
    const original = clip('shot', 25, {
      in: 80,
      duration: 90,
      fade_in: 5,
      fade_out: 3,
      audioMuted: true,
      volume_db: -4,
      effects: {
        reverse,
        motion: 'in',
        scale: 130,
        motionLength: 110,
        motionOffset: 7,
        transition: 'wipe',
        audioIn: 1,
        audioOut: 2,
        look: 'cool',
        exposure: 0.2,
      },
    });
    const app = project(clip('before', 0), original, clip('after', 110, { fade_in: 5 }));
    app.timeline = splitClip(splitClip(app.timeline, 'shot', 85), 'shot', 53);
    const before = structuredClone(app);
    const ids = app.timeline.clips
      .slice(1, 4)
      .map((item) => item.id)
      .reverse();
    const result = joinClips(app, ids);
    assert.deepEqual(result.clips, [before.timeline.clips[0], original, before.timeline.clips.at(-1)]);
    assert.deepEqual(app, before);
  }
});

test('效果按内容比较，合并保留首段 ID 和末段淡出，不保留分割产生的内部淡变', () => {
  const first = clip('first', 10, { effects: { look: 'warm', voice: true, audioOut: 0 } });
  const last = clip('last', 40, { in: 30, fade_out: 5, effects: { voice: true, audioIn: 0, look: 'warm' } });
  const app = project(last, first);
  assert.deepEqual(joinClips(app, ['last', 'first']).clips, [
    clip('first', 10, { duration: 60, fade_out: 5, effects: { look: 'warm', voice: true } }),
  ]);
});

test('合并拒绝不连续的素材或位置、内部淡变、不同状态、重启运动及局部变速和定格', () => {
  const first = clip('first', 0);
  const last = clip('last', 30, { in: 30 });
  const join = (left, right) =>
    joinClips(project({ ...first, ...left }, { ...last, ...right }), ['first', 'last']);
  assert.throws(() => joinClips(project(first), ['first', 'first']), /两|2/);
  for (const patch of [
    { asset: 'other' },
    { track: 'v2' },
    { start: 31 },
    { in: 31 },
    { volume_db: -2 },
    { disabled: true },
    { audioMuted: true },
    { audioDetached: true },
    { fade_in: 1 },
    { effects: { audioIn: 2 } },
    { effects: { contrast: 1 } },
    { effects: { transition: 'wipe' } },
  ])
    assert.throws(() => join({}, patch), /合并|连续|分离|同轨/);
  for (const patch of [{ fade_out: 1 }, { effects: { audioOut: 1 } }])
    assert.throws(() => join(patch, {}), /合并|淡变/);
  for (const effects of [
    { freeze: 3 },
    { ramp: 'slowMiddle' },
    { motion: 'in', scale: 120 },
    { reverse: true },
  ])
    assert.throws(() => join({ effects }, { effects }), /合并|连续/);
});

test('分离原声可以合并同一源画面的连续声段，不能吞掉另一画面的引用', () => {
  const app = project(
    clip('voice1', 0, { track: 'a1', detachedFrom: 'main' }),
    clip('voice2', 30, { in: 30, track: 'a1', detachedFrom: 'main' })
  );
  const result = joinClips(app, ['voice1', 'voice2']);
  assert.deepEqual(result.clips, [{ ...app.timeline.clips[0], duration: 60 }]);
  app.timeline.clips[1].detachedFrom = 'another';
  assert.throws(() => joinClips(app, ['voice1', 'voice2']), /原声|合并/);
});

test('保时长替换从新素材首帧开始，旧入点不限制新素材，时间线位置、效果和标识不变', () => {
  const current = clip('subject', 50, {
    in: 200,
    duration: 120,
    fade_in: 4,
    effects: { freeze: 119, voice: true },
    volume_db: -3,
  });
  const app = project(current, clip('tail', 170));
  const before = structuredClone(app);
  const result = replaceClip(app, 'subject', 'other');
  assert.deepEqual(result.clips, [{ ...current, in: 0, asset: 'other' }, app.timeline.clips[1]]);
  for (const slot of ['missing', 'score', 'still'])
    assert.throws(() => replaceClip(app, 'subject', slot), /类型|素材/);
  assert.deepEqual(app, before);
  app.assets.other.duration = 3.99;
  assert.throws(() => replaceClip(app, 'subject', 'other'), /时长/);
  app.assets.other.missing = true;
  assert.throws(() => replaceClip(app, 'subject', 'other'), /离线|关联/);
});

test('已分离的画面和原声都不能被替换为另一个素材', () => {
  const app = project(
    clip('video', 0, { audioDetached: true }),
    clip('audio', 0, { detachedFrom: 'video', track: 'a1' })
  );
  for (const id of ['video', 'audio']) assert.throws(() => replaceClip(app, id, 'other'), /分离|链接/);
});

test('只粘贴调色会清掉旧 LUT 和旧调色参数，保持声音、构图、淡变、旁路和时间不变', () => {
  const target = clip('target', 26, {
    in: 65,
    volume_db: -15,
    fade_in: 4,
    audioMuted: true,
    disabled: true,
    effects: {
      disabled: true,
      scale: 110,
      reverse: true,
      transition: 'black',
      grain: 3,
      voice: true,
      bass: 6,
      audioIn: 4,
      audioCurve: 'out',
      look: 'custom',
      contrast: 1.2,
      lut: { name: 'old', size: 2, values: Array(24).fill(1) },
    },
  });
  const app = project(
    clip('from', 0, { effects: { look: 'cool', exposure: 0, scale: 180, bass: -3 } }),
    target
  );
  const before = structuredClone(app);
  const result = pasteAttributes(app, ['target'], copyAttributes(app, 'from', 'grade'));
  assert.deepEqual(result.clips[1], {
    ...target,
    effects: {
      disabled: true,
      scale: 110,
      reverse: true,
      transition: 'black',
      grain: 3,
      voice: true,
      bass: 6,
      audioIn: 4,
      audioCurve: 'out',
      look: 'cool',
      exposure: 0,
    },
  });
  assert.deepEqual(app, before);
});

test('按组粘贴区分画面、声音和共同的变速，不复制切点或片段开关', () => {
  const source = clip('from', 0, {
    volume_db: -7,
    fade_in: 5,
    disabled: true,
    audioMuted: true,
    effects: {
      transition: 'wipe',
      scale: 130,
      look: 'warm',
      freeze: 5,
      bass: 3,
      audioOut: 10,
      reverse: true,
    },
  });
  const target = clip('to', 90, {
    volume_db: 6,
    fade_out: 3,
    in: 6,
    effects: { curve: 'out', ramp: 'fastMiddle', voice: true, contrast: 2 },
  });
  const app = project(source, target);
  const paste = (scope) => pasteAttributes(app, ['to'], copyAttributes(app, 'from', scope)).clips[1];
  assert.deepEqual(paste('picture'), {
    ...target,
    effects: { curve: 'out', ramp: 'fastMiddle', voice: true, scale: 130, look: 'warm', freeze: 5 },
  });
  assert.deepEqual(paste('audio'), {
    ...target,
    volume_db: -7,
    effects: { curve: 'out', ramp: 'fastMiddle', contrast: 2, bass: 3, audioOut: 10 },
  });
  assert.deepEqual(paste('all'), {
    ...target,
    volume_db: -7,
    effects: { curve: 'out', scale: 130, look: 'warm', freeze: 5, bass: 3, audioOut: 10, reverse: true },
  });
});

test('批量粘贴时 LUT 不共用数组，多次粘贴不受上一次编辑影响', () => {
  const lut = { name: 'copy', size: 2, values: Array(24).fill(0.3) };
  const app = project(clip('from', 0, { effects: { lut, look: 'custom' } }), clip('a', 30), clip('b', 60));
  const copy = copyAttributes(app, 'from', 'grade');
  lut.values[0] = 1;
  const { clips } = pasteAttributes(app, ['b', 'a', 'b'], copy);
  clips[1].effects.lut.values[0] = 0;
  assert.equal(clips[2].effects.lut.values[0], 0.3);
  assert.equal(pasteAttributes(app, ['b'], copy).clips[2].effects.lut.values[0], 0.3);
  assert.equal(lut.values[0], 1);
});

test('音轨和视频轨不可交叉粘贴，已分离的画面只接收画面或调色，独立原声可接收音效', () => {
  const app = project(
    clip('from', 0, { effects: { look: 'cool' } }),
    clip('detached', 30, { audioDetached: true }),
    clip('voice', 30, { track: 'a1', detachedFrom: 'detached' }),
    clip('music', 0, { track: 'a1', asset: 'score', effects: { voice: true }, volume_db: -8 }),
    clip('still', 60, { asset: 'still' })
  );
  for (const scope of ['picture', 'grade']) {
    assert.throws(() => copyAttributes(app, 'voice', scope), /画面|类型/);
    const copied = copyAttributes(app, 'from', scope);
    assert.throws(() => pasteAttributes(app, ['music'], copied), /画面|类型/);
    assert.equal(pasteAttributes(app, ['detached'], copied).clips[1].effects.look, 'cool');
  }
  for (const id of ['detached', 'still']) {
    assert.throws(() => copyAttributes(app, id, 'audio'), /声音|原声|音频/);
    assert.throws(() => pasteAttributes(app, [id], copyAttributes(app, 'from', 'audio')), /声音|原声|音频/);
  }
  const audio = copyAttributes(app, 'music', 'audio');
  assert.throws(() => pasteAttributes(app, ['from'], audio), /类型/);
  const voice = pasteAttributes(app, ['voice'], audio).clips[2];
  assert.deepEqual(voice, { ...app.timeline.clips[2], effects: { voice: true }, volume_db: -8 });
});

test('一个目标的定格或声音淡变越界、锁定、离线都不会部分粘贴', () => {
  const app = project(
    clip('from', 0, { effects: { freeze: 10, audioIn: 5, audioOut: 6 } }),
    clip('long', 30),
    clip('short', 0, { duration: 10, track: 'v2', asset: 'other' })
  );
  const paste = (scope) => pasteAttributes(app, ['long', 'short'], copyAttributes(app, 'from', scope));
  const before = structuredClone(app);
  assert.throws(() => paste('picture'), /定格/);
  assert.throws(() => paste('audio'), /声音|淡变/);
  assert.deepEqual(app, before);
  app.timeline.tracks[2].locked = true;
  assert.throws(() => paste('grade'), /锁/);
  app.timeline.tracks[2].locked = false;
  app.assets.other.missing = true;
  assert.throws(() => paste('grade'), /离线|素材/);
});

test('粘贴声音淡入时预留后方叠化的隐式声音淡出，显式零淡出可以覆盖默认值', () => {
  const app = project(
    clip('from', 0, { effects: { audioIn: 26 } }),
    clip('target', 0, { track: 'v2' }),
    clip('next', 25, { track: 'v2', fade_in: 5 })
  );
  const paste = () => pasteAttributes(app, ['target'], copyAttributes(app, 'from', 'audio'));
  assert.throws(paste, /声音|淡变/);
  app.timeline.clips[0].effects.audioOut = 0;
  assert.deepEqual(paste().clips[1].effects, { audioIn: 26, audioOut: 0 });
});

test('不将超出合成范围的负数或非整数特效帧写入剪贴板', () => {
  for (const effects of [{ audioIn: -1 }, { audioOut: NaN }, { freeze: -1 }, { freeze: 0.5 }]) {
    const app = project(clip('from', 0, { effects }));
    assert.throws(() => copyAttributes(app, 'from', 'all'), /淡变|定格|帧/);
    assert.throws(() => duplicateClips(app, ['from']), /淡变|定格|帧/);
  }
});

function timedLine(start) {
  return {
    id: 'tail',
    text: '你好',
    start,
    end: start + 1,
    word_timing: {
      start,
      end: start + 1,
      words: [
        { start, end: start + 0.25, text: '你', level: 'token' },
        { start: start + 0.5, end: start + 1, text: '好', level: 'token' },
      ],
    },
  };
}

test('单段波纹删除只平移后方句子和逐词时间，保留词间停顿及前段时码', () => {
  const app = project(clip('first', 0), clip('cut', 30), clip('last', 60));
  const first = { ...timedLine(0), id: 'first' };
  app.editing.captions = [first, { ...timedLine(1), id: 'cut' }, timedLine(2)];
  const before = structuredClone(app);
  const plan = planRipple(app.timeline, app.editing, app.assets, 'cut', 'delete');
  assert.deepEqual([plan.shifted, plan.removed], [1, 1]);
  assert.equal(plan.editing.captions[0], first);
  assert.deepEqual(plan.editing.captions[1], timedLine(1));
  assert.deepEqual(app, before);
});

test('单段闭合间隙不能让错位或已改字的旧词表因新时码恰好匹配而生效', () => {
  const app = project(clip('first', 0), clip('last', 60));
  for (const caption of [
    { ...timedLine(2), word_timing: timedLine(1).word_timing },
    { ...timedLine(2), text: '早安' },
  ]) {
    app.editing.captions = [caption];
    const plan = planRipple(app.timeline, app.editing, app.assets, 'last', 'gap');
    assert.deepEqual(plan.editing.captions, [{ id: 'tail', text: caption.text, start: 1, end: 2 }]);
  }
});

test('单段删除分离画面时用删除前的原声关系判断是否需要核对，静音、禁用或未独奏的声段除外', () => {
  for (const skip of ['none', 'clip', 'track', 'disabled', 'solo']) {
    const app = project(
      clip('first', 0),
      clip('cut', 30, { in: 30, audioDetached: true }),
      clip('voice', 30, {
        in: 30,
        track: 'a1',
        detachedFrom: 'cut',
        audioMuted: skip === 'clip',
        disabled: skip === 'disabled',
      }),
      clip('last', 60, { in: 60 })
    );
    app.timeline.tracks[0].muted = skip === 'track';
    app.timeline.tracks[1].solo = skip === 'solo';
    app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
    app.editing.captions = [timedLine(2)];
    const plan = planRipple(app.timeline, app.editing, app.assets, 'cut', 'delete');
    assert.equal(plan.timeline.clips.find((item) => item.id === 'voice').start, 30);
    assert.equal(
      plan.timeline.transcriptSource === transcriptSource(plan.timeline, app.assets),
      skip !== 'none'
    );
  }
});

test('连锁闭合按每个切点判断原声是否随动，后一步移动音轨不能覆盖前一步的待核对状态', () => {
  const app = project(
    clip('first', 0),
    clip('middle', 60),
    clip('last', 120, { audioDetached: true }),
    clip('music', 90, { track: 'a1', asset: 'score' }),
    clip('voice', 120, { track: 'a1', detachedFrom: 'last' })
  );
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  app.editing.captions = [timedLine(4)];
  const before = structuredClone(app);
  const later = planRipple(app.timeline, app.editing, app.assets, 'last', 'gap');
  assert.equal(later.timeline.clips.at(-1).start, 120);
  assert.equal(later.timeline.transcriptSource, undefined);
  assert.deepEqual(later.editing.captions, [timedLine(3)]);
  const earlier = planRipple(later.timeline, later.editing, app.assets, 'middle', 'gap');
  assert.equal(earlier.timeline.clips.at(-1).start, 90);
  assert.equal(earlier.timeline.transcriptSource, undefined);
  assert.deepEqual(earlier.editing.captions, [timedLine(2)]);
  assert.deepEqual(closeAllGaps(app, 'v1'), {
    timeline: earlier.timeline,
    editing: earlier.editing,
    count: 2,
    frames: 60,
  });
  assert.deepEqual(app, before);
});

test('连锁波纹时旧字幕来源碰巧等于中间结果，也不能恢复为已核对', () => {
  const app = project(clip('first', 0), clip('middle', 60), clip('last', 120));
  const old = project(clip('first', 0), clip('middle', 60), clip('last', 90));
  app.timeline.transcriptSource = transcriptSource(old.timeline, app.assets);
  app.editing.captions = [timedLine(4)];
  const { timeline, editing } = closeAllGaps(app, 'v1');
  assert.notEqual(timeline.transcriptSource, transcriptSource(timeline, app.assets));
  assert.deepEqual(editing.captions, [timedLine(2)]);
});

test('连续删除单帧时，句子和词的首尾保持一致，边界附近的浮点误差不会生成空词', () => {
  const app = project(
    clip('keep', 0, { duration: 1 }),
    clip('cut1', 1, { duration: 1 }),
    clip('cut2', 2, { duration: 1 }),
    clip('tail', 3)
  );
  app.editing.captions = [timedLine(3 / 30 - 1e-9)];
  const first = planRipple(app.timeline, app.editing, app.assets, 'cut2', 'delete');
  const second = planRipple(first.timeline, first.editing, app.assets, 'cut1', 'delete');
  const [caption] = second.editing.captions;
  assert.equal(caption.start, 1 / 30);
  assert.equal(caption.word_timing.start, caption.start);
  assert.equal(caption.word_timing.end, caption.end);
  assert.equal(caption.word_timing.words[0].start, caption.start);
  assert.equal(caption.word_timing.words[1].end, caption.end);
  assert.deepEqual(rippleDeleteClips(app, ['cut1', 'cut2']).editing, second.editing);
});

test('切点容差内被压成零时长的词退回整句，整句也不足时长时拒绝波纹', () => {
  const app = project(clip('first', 0), clip('last', 60));
  const caption = timedLine(2 - 1e-9);
  caption.word_timing.words[0].end = 2;
  app.editing.captions = [caption];
  const plan = planRipple(app.timeline, app.editing, app.assets, 'last', 'gap');
  assert.equal(plan.editing.captions[0].word_timing, undefined);
  assert.equal(plan.editing.captions[0].text, '你好');
  app.editing.captions = [{ id: 'short', text: '短', start: 2 - 1e-9, end: 2 }];
  assert.throws(() => planRipple(app.timeline, app.editing, app.assets, 'last', 'gap'), /字幕/);
});

test('主轨闭合片头和片间空隙，移动空闲轨、标记、区间和字幕，跨空隙配乐原地保留', () => {
  const app = project(
    clip('last', 150),
    clip('middle', 60),
    clip('first', 30),
    clip('cutaway', 150, { track: 'v2' }),
    clip('music', 0, { track: 'a1', asset: 'score', duration: 180 })
  );
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  app.timeline.inFrame = 36;
  app.timeline.outFrame = 170;
  app.timeline.markers = [{ id: 'beat', frame: 169, label: '重拍', color: '#112233' }];
  app.editing.automation.points.push({ at: 5.5, speed: 2, gain: 0.8 });
  app.editing.captions = [
    {
      id: 'word',
      text: '好',
      start: 5.25,
      end: 5.75,
      word_timing: {
        start: 5.25,
        end: 5.75,
        words: [{ start: 5.25, end: 5.75, text: '好', level: 'token' }],
      },
    },
  ];
  const before = structuredClone(app);
  const { timeline, editing, count, frames } = closeAllGaps(app, 'v1');
  assert.deepEqual([count, frames], [2, 90]);
  assert.deepEqual(
    timeline.clips.map((item) => item.start),
    [60, 30, 0, 60, 0]
  );
  assert.equal(timeline.clips.at(-1).duration, 180);
  assert.deepEqual([timeline.inFrame, timeline.outFrame, timeline.markers[0].frame], [6, 80, 79]);
  assert.equal(timeline.transcriptSource, transcriptSource(timeline, app.assets));
  assert.deepEqual(editing.automation.points.at(-1), { at: 2.5, speed: 2, gain: 0.8 });
  assert.deepEqual(editing.captions, [
    {
      id: 'word',
      text: '好',
      start: 2.25,
      end: 2.75,
      word_timing: {
        start: 2.25,
        end: 2.75,
        words: [{ start: 2.25, end: 2.75, text: '好', level: 'token' }],
      },
    },
  ]);
  assert.deepEqual(app, before);
  assert.throws(() => closeAllGaps({ ...app, timeline, editing }, 'v1'), /间隙/);
});

test('辅助轨闭合间隙保留叠化且仅影响本轨，空轨和尾端空白不算间隙', () => {
  const app = project(
    clip('main', 75),
    clip('one', 0, { track: 'a1', asset: 'score' }),
    clip('two', 25, { track: 'a1', asset: 'score', fade_in: 5 }),
    clip('three', 70, { track: 'a1', asset: 'score' })
  );
  const plan = closeAllGaps(app, 'a1');
  assert.deepEqual([plan.count, plan.frames], [1, 15]);
  assert.deepEqual(
    plan.timeline.clips.map((item) => item.start),
    [75, 0, 25, 55]
  );
  assert.equal(plan.editing, app.editing);
  assert.throws(() => closeAllGaps(app, 'v2'), /间隙/);
  app.timeline.tracks[0].locked = true;
  assert.throws(() => closeAllGaps(app, 'a1'), /锁/);
});

test('锁定的分离原声未随主轨字幕前移时，不能把新字幕标成已核对', () => {
  const app = project(
    clip('first', 0),
    clip('last', 60, { audioDetached: true }),
    clip('audio', 60, { track: 'a1', detachedFrom: 'last' })
  );
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  app.editing.captions = [{ id: 'tail', start: 2, end: 3, text: '结尾' }];
  const aligned = closeAllGaps(app, 'v1');
  assert.equal(aligned.timeline.clips[2].start, 30);
  assert.equal(aligned.timeline.transcriptSource, transcriptSource(aligned.timeline, app.assets));
  app.timeline.tracks[0].locked = true;
  const protectedPlan = closeAllGaps(app, 'v1');
  const single = planRipple(app.timeline, app.editing, app.assets, 'last', 'gap');
  assert.deepEqual(single.timeline, protectedPlan.timeline);
  assert.deepEqual(single.editing, protectedPlan.editing);
  assert.deepEqual(single.stationaryTracks, ['音频 1']);
  assert.equal(protectedPlan.timeline.clips[2].start, 60);
  assert.equal(protectedPlan.editing.captions[0].start, 1);
  assert.notEqual(
    protectedPlan.timeline.transcriptSource,
    transcriptSource(protectedPlan.timeline, app.assets)
  );
  assert.equal(app.timeline.transcriptSource, transcriptSource(app.timeline, app.assets));
});

test('单轨多选波纹按工程源帧删除，去重且不删除间隔内容，保护锁轨和原有字幕核对状态', () => {
  const app = project(
    clip('first', 0),
    clip('second', 30),
    clip('third', 60),
    clip('fourth', 90),
    clip('fifth', 120),
    clip('locked', 120, { track: 'v2' }),
    clip('sound', 120, { track: 'a1', asset: 'score' })
  );
  app.timeline.tracks[2].locked = true;
  app.timeline.transcriptSource = 'stale';
  app.editing.captions = [
    { id: 'remove1', start: 1, end: 2, text: '删' },
    { id: 'keep', start: 2, end: 3, text: '留' },
    { id: 'remove2', start: 3, end: 4, text: '删' },
    { id: 'tail', start: 4, end: 5, text: '结尾' },
  ];
  const before = structuredClone(app);
  const plan = rippleDeleteClips(app, ['fourth', 'second', 'fourth']);
  assert.deepEqual([plan.count, plan.frames], [2, 60]);
  assert.deepEqual(
    plan.timeline.clips.map((item) => [item.id, item.start]),
    [
      ['first', 0],
      ['third', 30],
      ['fifth', 60],
      ['locked', 120],
      ['sound', 60],
    ]
  );
  assert.deepEqual(plan.editing.captions, [
    { id: 'keep', start: 1, end: 2, text: '留' },
    { id: 'tail', start: 2, end: 3, text: '结尾' },
  ]);
  assert.equal(plan.timeline.transcriptSource, 'stale');
  assert.deepEqual(app, before);
  assert.throws(() => rippleDeleteClips(app, ['second', 'sound']), /同一轨|同轨/);
});

test('批量波纹遇到跨切点字幕、转场或联动移动的离线素材时整批放弃', () => {
  const app = project(
    clip('first', 0),
    clip('middle', 60),
    clip('last', 120),
    clip('cutaway', 120, { track: 'v2', asset: 'other' })
  );
  app.editing.captions = [{ id: 'cross', start: 0.5, end: 2, text: '跨切点' }];
  const before = structuredClone(app);
  assert.throws(() => closeAllGaps(app, 'v1'), /字幕/);
  assert.throws(() => rippleDeleteClips(app, ['last', 'first']), /字幕/);
  assert.deepEqual(app, before);
  app.editing.captions = [];
  app.assets.other.missing = true;
  assert.throws(() => closeAllGaps(app, 'v1'), /素材|离线/);
  assert.throws(() => rippleDeleteClips(app, ['middle']), /素材|离线/);
  app.timeline.tracks[2].locked = true;
  assert.equal(closeAllGaps(app, 'v1').timeline.clips.at(-1).start, 120);
  app.timeline.clips[1] = clip('middle', 25, { fade_in: 5 });
  assert.throws(() => rippleDeleteClips(app, ['first', 'last']), /转场/);
});

test('保存重开后可以移除同一片段的分割点，保留相同的取景、静态蒙版与二级调色', () => {
  const effects = {
    reframe: {
      points: [
        { frame: 0, x: 0.6, y: 0.35 },
        { frame: 26, x: 0.51, y: 0.27 },
      ],
    },
    regionMask: {
      mode: 'blur',
      inverted: false,
      blur: 12,
      feather: 8,
      points: [
        { x: 5, y: 10 },
        { x: 45, y: 10 },
        { x: 45, y: 65 },
      ],
    },
    colorGrade: { hsl: { red: { hue: 12 } } },
  };
  for (const [field, value] of Object.entries(effects)) {
    const original = clip('shot', 0, { effects: { [field]: value } });
    const app = project(original);
    app.timeline = JSON.parse(JSON.stringify(splitClip(app.timeline, original.id, 11)));
    const ids = app.timeline.clips.map((c) => c.id);
    const before = structuredClone(app);
    assert.deepEqual(joinClips(app, ids).clips, [original], field);
    assert.deepEqual(app, before);
    const right = app.timeline.clips[1].effects[field];
    if (field === 'reframe') right.points[1].x = 0.9;
    if (field === 'regionMask') right.points[1].y = 12;
    if (field === 'colorGrade') right.hsl.red.hue = 13;
    assert.throws(() => joinClips(app, ids), /效果|合并/);
  }
});

test('两个片段重复同一段局部蒙版运动，合并不能吞掉第二次运动', () => {
  const points = (x) => [
    { x, y: 10 },
    { x: x + 5, y: 10 },
    { x: x + 5, y: 55 },
  ];
  const effects = {
    regionMask: {
      mode: 'blur',
      inverted: false,
      blur: 12,
      feather: 2,
      points: points(10),
      keyframes: [
        { frame: 0, points: points(10) },
        { frame: 28, points: points(60) },
      ],
    },
  };
  const app = project(clip('first', 0, { effects }), clip('last', 30, { in: 30, effects }));
  assert.throws(() => joinClips(app, ['first', 'last']), /蒙版|合并/);
});
