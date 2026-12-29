// 以合成工程和分析数值验证参考选择、过期保护及一次性落点。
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
const { syncSources, planSync } = await import('@/pages/smartEdit/components/AudioSync/lib/syncPlacement');

function project() {
  const timeline = emptyTimeline();
  timeline.tracks.push({ ...timeline.tracks[0], id: 'a2', name: '同期音' });
  const target = {
    id: 'audio',
    track: 'a1',
    asset: 'sound',
    start: 210,
    duration: 120,
    in: 30,
    fade_in: 5,
    fade_out: 2,
    volume_db: -3,
    effects: { bass: 2, audioIn: 4 },
  };
  const video = { ...target, id: 'camera', track: 'v1', asset: 'movie', start: 60 };
  const other = { ...target, id: 'other', track: 'a2', asset: 'noise', start: 90 };
  timeline.clips = [target, other, video];
  const assets = {
    movie: { asset_id: 'movie', name: '样片', path: '/movie', kind: 'video', duration: 8, has_audio: true },
    sound: { asset_id: 'sound', name: '同期音', path: '/sound', kind: 'audio', duration: 5 },
    noise: { asset_id: 'noise', name: '参考', path: '/noise', kind: 'audio', duration: 6 },
  };
  const app = {
    timeline,
    timelineActive: true,
    assets,
    editorRevision: 'r0',
    editorProject: { generation: 3, workspaceId: 'work' },
    timelineBook: { activeId: 'edit' },
    editing: { automation: { version: 1, points: [{ at: 0, speed: 1, gain: 1 }] } },
  };
  return { app, target, video, other };
}

const result = { offsetFrames: -15, matchedFrames: 80, confidence: 0.91 };

test('视频原声和另一条独立音频都可参考，按参考起点加偏移，仅改变目标 start', () => {
  const { app, target, video, other } = project();
  const before = structuredClone(app);
  const selected = syncSources(app, target, false, '');
  assert.deepEqual(
    selected.references.map((item) => item.id),
    ['camera', 'other']
  );
  assert.equal(selected.reference, video);
  const moved = planSync(app, target, false, selected, result);
  assert.deepEqual(moved.clips[0], { ...target, start: 45 });
  assert.equal(moved.clips[1], other);
  assert.equal(moved.clips[2], video);
  const sound = syncSources(app, target, false, other.id);
  const positive = planSync(app, target, false, sound, { ...result, offsetFrames: 25 });
  assert.deepEqual(positive.clips[0], { ...target, start: 115 });
  assert.deepEqual(app, before);
});

test('目标锁定、变速、倒放、联动、编组、分轨、离线或过短时不能启动分析', () => {
  for (const change of [
    ({ app }) => {
      app.timeline.tracks[0].locked = true;
    },
    ({ app }) => {
      app.timelineActive = false;
    },
    ({ app }) => {
      app.assets.sound.missing = true;
    },
    ({ app }) => {
      delete app.assets.sound.asset_id;
    },
    ({ app }) => {
      app.editing.automation.points[0].speed = 2;
    },
    ({ target }) => {
      target.duration = 12;
    },
    ({ target }) => {
      target.sourceDuration = 60;
    },
    ({ target }) => {
      target.effects.reverse = true;
    },
    ({ target }) => {
      target.effects.ramp = 'fastMiddle';
    },
    ({ target }) => {
      target.disabled = true;
    },
    ({ target }) => {
      target.groupId = 'group';
    },
    ({ target }) => {
      target.compoundId = 'compound';
    },
    ({ target }) => {
      target.splitLinked = true;
    },
    ({ target }) => {
      target.stem = 'voice';
    },
  ]) {
    const item = project();
    change(item);
    assert.equal(typeof syncSources(item.app, item.target, false, ''), 'string');
  }
  const { app, target, video } = project();
  assert.equal(typeof syncSources(app, target, true, ''), 'string');
  assert.equal(typeof syncSources(app, video, false, ''), 'string');
});

test('参考片段不可用时不能复用上次结果，工程、时间线、版本、入点和素材均须复核', () => {
  for (const change of [
    ({ app }) => {
      app.editorProject.generation++;
    },
    ({ app }) => {
      app.timelineBook.activeId = 'other';
    },
    ({ app }) => {
      app.editorRevision = 'changed';
    },
    ({ app }) => {
      app.timeline.fps = 60;
    },
    ({ app }) => {
      app.assets.movie.has_audio = false;
    },
    ({ app }) => {
      app.assets.sound.asset_id = 'new';
    },
    ({ app }) => {
      app.assets.movie.missing = true;
    },
    ({ app }) => {
      app.timeline.tracks[1].locked = true;
    },
    ({ video }) => {
      video.in++;
    },
    ({ video }) => {
      video.start++;
    },
    ({ video }) => {
      video.audioDetached = true;
    },
    ({ video }) => {
      video.effects.reverse = true;
    },
    ({ target }) => {
      target.start--;
    },
    ({ target }) => {
      target.splitLinked = true;
    },
  ]) {
    const item = project();
    const selected = syncSources(item.app, item.target, false, item.video.id);
    change(item);
    const before = structuredClone(item.app);
    assert.throws(() => planSync(item.app, item.target, false, selected, result));
    assert.deepEqual(item.app, before);
  }
});

test('拒绝低可信、虚假匹配长度、负起点、超时长及前后两端被占用的落点', () => {
  const { app, target, video } = project();
  const selected = syncSources(app, target, false, video.id);
  for (const patch of [
    { confidence: 0.15 },
    { matchedFrames: 119 },
    { offsetFrames: -61, matchedFrames: 50 },
  ])
    assert.throws(() => planSync(app, target, false, selected, { ...result, ...patch }));
  assert.throws(() => planSync(app, target, true, selected, result));
  for (const start of [20, 160]) {
    const busy = { ...target, id: 'busy', start, duration: 30 };
    app.timeline.clips.push(busy);
    assert.throws(() => planSync(app, target, false, selected, result), /占用|重叠/);
    app.timeline.clips.pop();
  }
  video.start = 7200 * app.timeline.fps - video.duration;
  const end = syncSources(app, target, false, video.id);
  assert.equal(planSync(app, target, false, end, { ...result, offsetFrames: 0 }).clips[0].start, video.start);
  assert.throws(() => planSync(app, target, false, end, { ...result, offsetFrames: 1 }), /时间线|范围/);
});

test('原位置存在交叉淡化时不能拆开，半开区间恰好接齐允许移动', () => {
  const { app, target, video } = project();
  const neighbor = { ...target, id: 'adjacent', start: 185, duration: 30 };
  app.timeline.clips.push(neighbor);
  assert.match(syncSources(app, target, false, video.id), /转场|交叉淡化/);
  neighbor.start = 15;
  const selected = syncSources(app, target, false, video.id);
  assert.equal(planSync(app, target, false, selected, result).clips[0].start, 45);
});
