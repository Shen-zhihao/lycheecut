// 使用工程源帧核对恒速变更、后续移动、关联保护和逐词字幕。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const source = new URL(import.meta.url.split('/src/')[0] + '/src/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL(name.slice(2) + (name.endsWith('.ts') ? '' : '/index.ts'), source).href,
    };
  },
});
after(() => hooks.deregister());
const { emptyTimeline } = await import('@/domain/timeline');
const { transcriptSource } = await import('@/domain/multitrack');
const { planClipSpeed } = await import('./index.ts');

function clip(id, start, changes = {}) {
  return {
    id,
    asset: 'video',
    track: 'v1',
    start,
    in: 30,
    duration: 120,
    volume_db: -6,
    fade_in: 0,
    fade_out: 0,
    ...changes,
  };
}
function project(...clips) {
  const timeline = { ...emptyTimeline(), clips };
  const assets = {
    video: { kind: 'video', has_audio: true, path: '/video', name: '访谈', asset_id: 'video', duration: 5 },
    sound: { kind: 'audio', path: '/voice', name: '音轨', asset_id: 'audio', duration: 5 },
    still: { kind: 'image', path: '/still', name: '图片', asset_id: 'image' },
  };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  return {
    timeline,
    assets,
    editing: { captions: [], automation: { version: 1, points: [{ at: 0, speed: 1.5, gain: 1 }] } },
  };
}

test('视频与独立音频反复变速始终使用原素材帧，从指定占时恢复原速不丢入点', () => {
  for (const source of [clip('take', 5), clip('take', 5, { track: 'a1', asset: 'sound' })]) {
    const app = project(source);
    const before = structuredClone(app);
    const fast = planClipSpeed(app, 'take', { speed: 2, keepPitch: false });
    assert.deepEqual(fast.timeline.clips[0], {
      ...source,
      duration: 60,
      sourceDuration: 120,
      keepPitch: false,
    });
    assert.equal(fast.editing, app.editing);
    const slow = planClipSpeed({ ...app, timeline: fast.timeline }, 'take', { duration: 300 });
    assert.equal(slow.speed, 0.4);
    assert.equal(slow.timeline.clips[0].keepPitch, false);
    assert.equal(slow.timeline.clips[0].sourceDuration, 120);
    const reset = planClipSpeed({ ...app, timeline: slow.timeline }, 'take', { speed: 1, keepPitch: true });
    assert.deepEqual(reset.timeline.clips[0], source);
    assert.deepEqual(app, before);
  }
});

test('按整数帧显示实际倍率，拦截非法参数、素材不足、离线、图片、锁轨及时间线上限', () => {
  const app = project(clip('take', 0, { in: 0, duration: 100 }));
  for (const speed of [0.1, 100]) {
    const plan = planClipSpeed(app, 'take', { speed });
    assert.equal(plan.duration, 100 / speed);
    assert.equal(plan.speed, speed);
  }
  assert.equal(planClipSpeed(app, 'take', { speed: 3 }).speed, 100 / 33);
  for (const request of [
    { speed: 0.09 },
    { speed: 100.01 },
    { speed: NaN },
    { speed: Infinity },
    { duration: 0 },
    { duration: 1001 },
    { duration: 10.1 },
    { speed: 2, keepPitch: 1 },
    { speed: 2, moveFollowing: 'false' },
  ])
    assert.throws(() => planClipSpeed(app, 'take', request), /倍|帧|开关/);
  for (const change of [
    (item) => {
      item.timeline.tracks[1].locked = true;
    },
    (item) => {
      item.assets.video.missing = true;
    },
    (item) => {
      item.assets.video.duration = 3;
    },
    (item) => {
      item.timeline.clips[0].asset = 'still';
    },
    (item) => {
      item.timeline.clips[0].start = 7200 * item.timeline.fps - 100;
    },
  ]) {
    const bad = structuredClone(app);
    change(bad);
    assert.throws(() => planClipSpeed(bad, 'take', { speed: 0.5 }), /锁|图片|时间|素材|分钟/);
  }
});

test('仅移动同轨后续，原间距和叠化不变，不允许借已有淡入无意覆盖', () => {
  const app = project(
    clip('lead', 0),
    clip('next', 125, { fade_in: 5 }),
    clip('tail', 300),
    clip('bed', 125, { track: 'a1', asset: 'sound' })
  );
  assert.throws(() => planClipSpeed(app, 'lead', { duration: 130 }), /重叠|后续/);
  const moved = planClipSpeed(app, 'lead', { duration: 130, moveFollowing: true });
  assert.deepEqual(
    moved.timeline.clips.map((item) => item.start),
    [0, 135, 310, 125]
  );
  assert.equal(moved.moved, 2);
  app.timeline.clips[1].start = 115;
  assert.throws(() => planClipSpeed(app, 'lead', { speed: 2 }), /转场|叠化/);
  assert.deepEqual(
    planClipSpeed(app, 'lead', { speed: 2, moveFollowing: true }).timeline.clips.map((item) => item.start),
    [0, 55, 240, 125]
  );
  app.timeline.clips[0].fade_in = 57;
  assert.throws(() => planClipSpeed(app, 'lead', { speed: 2, moveFollowing: true }), /淡变|淡入|淡出/);
});

test('后续编组、复合片段和拆分编辑联动不能只移动一侧，未移动的独立声段保持原位', () => {
  for (const key of ['groupId', 'compoundId']) {
    const app = project(clip('a', 0), clip('b', 120, { [key]: 'g' }), clip('c', 240, { [key]: 'g' }));
    const request = { speed: 2, moveFollowing: true };
    assert.deepEqual(
      planClipSpeed(app, 'a', request).timeline.clips.map((item) => item.start),
      [0, 60, 180]
    );
    assert.throws(() => planClipSpeed(app, 'b', request), /组|复合/);
    Object.assign(app.timeline.clips[2], { track: 'a1', asset: 'sound' });
    assert.throws(() => planClipSpeed(app, 'a', request), /组|复合|联动/);
  }
  const app = project(
    clip('a', 0),
    clip('b', 120, { audioDetached: true }),
    clip('voice', 120, { track: 'a1', detachedFrom: 'b', splitLinked: true })
  );
  assert.throws(() => planClipSpeed(app, 'a', { speed: 2, moveFollowing: true }), /联动/);
  assert.equal(planClipSpeed(app, 'a', { speed: 2 }).timeline.clips[2].start, 120);
  app.timeline.clips[2].splitLinked = false;
  assert.equal(planClipSpeed(app, 'voice', { speed: 2 }).timeline.clips[2].duration, 60);
});

test('关键帧按首末帧重排，保留缓动和曲线倒放，压到同一帧或分割偏移时拒绝', () => {
  const points = [
    { frame: 0, value: 30, curve: 'bezier', ease: [0.1, 0.2, 0.3, 0.5] },
    { frame: 60, value: 80 },
    { frame: 119, value: 100 },
  ];
  const app = project(
    clip('take', 0, { effects: { ramp: 'slowMiddle', reverse: true, keyframes: { opacity: points } } })
  );
  const before = structuredClone(app);
  const result = planClipSpeed(app, 'take', { speed: 2 });
  assert.deepEqual(result.timeline.clips[0].effects, {
    reverse: true,
    ramp: 'slowMiddle',
    keyframes: { opacity: [points[0], { frame: 30, value: 80 }, { frame: 59, value: 100 }] },
  });
  assert.deepEqual(app, before);
  assert.throws(() => planClipSpeed(app, 'take', { duration: 2 }), /关键帧/);
  app.timeline.clips[0].effects.keyframeOffset = 10;
  assert.throws(() => planClipSpeed(app, 'take', { speed: 0.5 }), /关键帧/);
});

test('已核对主轨的字幕与词按局部倍率变更，后续字幕只随勾选的轨道移动', () => {
  const app = project(clip('first', 0), clip('last', 120));
  app.editing.captions = [
    {
      id: 'a',
      start: 1,
      end: 3,
      text: '你好',
      word_timing: {
        start: 1,
        end: 3,
        words: [
          { start: 1, end: 1.5, text: '你', level: 'token' },
          { start: 2, end: 3, text: '好', level: 'token' },
        ],
      },
    },
    { id: 'b', start: 4, end: 5, text: '再见' },
  ];
  const before = structuredClone(app);
  const plan = planClipSpeed(app, 'first', { speed: 2, moveFollowing: true });
  assert.deepEqual(plan.editing.captions, [
    {
      id: 'a',
      start: 0.5,
      end: 1.5,
      text: '你好',
      word_timing: {
        start: 0.5,
        end: 1.5,
        words: [
          { start: 0.5, end: 0.75, text: '你', level: 'token' },
          { start: 1, end: 1.5, text: '好', level: 'token' },
        ],
      },
    },
    { id: 'b', start: 2, end: 3, text: '再见' },
  ]);
  assert.equal(plan.timeline.transcriptSource, transcriptSource(plan.timeline, app.assets));
  assert.equal(plan.editing.automation, app.editing.automation);
  assert.equal(planClipSpeed(app, 'first', { speed: 2 }).editing.captions[1].start, 4);
  assert.deepEqual(app, before);
  app.timeline.transcriptSource = 'stale';
  assert.throws(() => planClipSpeed(app, 'first', { speed: 2 }), /核对|字幕/);
  app.timeline.transcriptSource = before.timeline.transcriptSource;
  app.editing.captions = [{ id: 'cross', start: 3.5, end: 4.5, text: '跨界' }];
  assert.throws(() => planClipSpeed(app, 'first', { speed: 2, moveFollowing: true }), /字幕/);
});

test('仅改保持音调不推移片段，复原原速时检查空间和后续素材', () => {
  const app = project(
    clip('take', 0, { duration: 60, sourceDuration: 120 }),
    clip('next', 60, { asset: 'other' })
  );
  app.assets.other = { ...app.assets.video, asset_id: 'other' };
  const pitch = planClipSpeed(app, 'take', { duration: 60, keepPitch: false, moveFollowing: true });
  assert.equal(pitch.moved, 0);
  assert.equal(pitch.timeline.clips[1], app.timeline.clips[1]);
  assert.equal(pitch.timeline.clips[0].keepPitch, false);
  assert.throws(() => planClipSpeed(app, 'take', { speed: 1 }), /重叠/);
  const restore = planClipSpeed(app, 'take', { speed: 1, moveFollowing: true });
  assert.equal(restore.timeline.clips[1].start, 120);
  app.assets.other.missing = true;
  assert.throws(() => planClipSpeed(app, 'take', { speed: 1, moveFollowing: true }), /素材/);
  assert.equal(app.timeline.clips[1].start, 60);
});

test('变速保留定格的素材帧，无法准确落在同一帧或跨分割运镜时明确阻止', () => {
  const app = project(clip('take', 0, { effects: { freeze: 78, motion: 'in', motionLength: 120 } }));
  const result = planClipSpeed(app, 'take', { speed: 2 });
  assert.deepEqual(result.timeline.clips[0].effects, { freeze: 39, motion: 'in', motionLength: 60 });
  app.timeline.clips[0].effects.freeze = 79;
  assert.throws(() => planClipSpeed(app, 'take', { speed: 2 }), /定格/);
  app.timeline.clips[0].effects = { motion: 'in', motionLength: 200, motionOffset: 50 };
  assert.throws(() => planClipSpeed(app, 'take', { speed: 2 }), /运动/);
});

test('分离声画只依据实际声段调整主轨字幕，独立配乐和画面变速不改逐词时间', () => {
  const app = project(
    clip('picture', 0, { audioDetached: true }),
    clip('voice', 0, { track: 'a1', detachedFrom: 'picture', splitLinked: true }),
    clip('music', 150, { track: 'a1', asset: 'sound' })
  );
  app.editing.captions = [{ id: 'line', start: 1, end: 3, text: '原声' }];
  const picture = planClipSpeed(app, 'picture', { speed: 2 });
  assert.equal(picture.editing, app.editing);
  assert.equal(picture.timeline.clips[1], app.timeline.clips[1]);
  assert.equal(planClipSpeed(app, 'music', { speed: 2 }).editing, app.editing);
  const audio = planClipSpeed(app, 'voice', { speed: 2 });
  assert.deepEqual(audio.editing.captions, [{ id: 'line', start: 0.5, end: 1.5, text: '原声' }]);
  assert.equal(audio.timeline.clips[1].splitLinked, true);
  assert.equal(audio.timeline.clips[0], app.timeline.clips[0]);
  assert.equal(audio.timeline.transcriptSource, transcriptSource(audio.timeline, app.assets));
});

test('延长不能侵入空白处的手工字幕，缩短后不能留下超出时间线的字幕', () => {
  const app = project(clip('take', 0), clip('other', 180));
  app.editing.captions = [{ id: 'gap', start: 4.5, end: 5, text: '标题' }];
  assert.throws(() => planClipSpeed(app, 'take', { duration: 150 }), /字幕/);
  app.editing.captions = [{ id: 'tail', start: 7, end: 9, text: '结尾' }];
  app.timeline.clips[1].audioDetached = true;
  assert.throws(() => planClipSpeed(app, 'other', { duration: 15 }), /字幕/);
});
