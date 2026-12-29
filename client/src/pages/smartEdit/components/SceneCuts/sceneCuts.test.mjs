// 用内存工程验证素材入点、分块边界、取消、失效保护和一次性写入。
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
const { emptyTimeline } = await import('@/domain/timeline');
const { sceneSource, analyzeScenes, applyScenes } =
  await import('@/pages/smartEdit/components/SceneCuts/lib/sceneAnalysis');

function project() {
  const timeline = emptyTimeline();
  const clip = {
    id: 'selected',
    asset: 'shot',
    track: 'v1',
    start: 300,
    in: 37,
    duration: 120,
    volume_db: -4,
    fade_in: 0,
    fade_out: 0,
    effects: { motion: 'in', look: 'warm' },
  };
  const sound = { ...clip, id: 'score', asset: 'music', track: 'a1', start: 310 };
  timeline.clips = [sound, clip];
  timeline.markers = [{ id: 'marker', frame: 310, label: '保留', color: '#abcdef' }];
  timeline.transcriptSource = 'same-words';
  const writes = [];
  const app = {
    timeline,
    timelineActive: true,
    editorRevision: 'rev1',
    timelineBook: { activeId: 'timeline' },
    editorProject: { generation: 2 },
    editing: { automation: { version: 1, points: [{ at: 0, speed: 1, gain: 0.9 }] } },
    assets: { shot: { asset_id: 'shot.mp4', kind: 'video', path: '/shot.mp4', duration: 640 } },
    setTimeline(next) {
      this.timeline = typeof next === 'function' ? next(this.timeline) : next;
      writes.push(this.timeline);
    },
  };
  return { timeline, app, clip, writes };
}
const detect = (app, clip, sceneFrames) =>
  analyzeScenes(
    sceneSource(app, clip, false),
    async () => ({ mode: 'scenes', sceneFrames }),
    new AbortController().signal
  );

test('按素材帧请求，分块带上前两帧，保留接缝第一帧且不重复计算', async () => {
  const { app, clip, writes } = project();
  clip.duration = 3601;
  const signal = new AbortController().signal;
  const requests = [];
  const cuts = [[1836], [1836, 1837, 3636], [3636, 3637]];
  const review = await analyzeScenes(
    sceneSource(app, clip, false),
    async (request, actual, priority) => {
      assert.equal(actual, signal);
      assert.equal(priority, true);
      assert.equal(request.asset_id, 'shot.mp4');
      assert.equal(request.mode, 'scenes');
      assert.equal(request.kind, 'video');
      assert.equal(request.count, 1);
      assert.equal('path' in request, false);
      requests.push([request.start * 30, request.end * 30].map(Math.round));
      return { mode: 'scenes', sceneFrames: cuts.shift() };
    },
    signal
  );
  assert.deepEqual(requests, [
    [37, 1837],
    [1835, 3637],
    [3635, 3638],
  ]);
  assert.deepEqual(review.frames, [2099, 2100, 3899, 3900]);
  assert.equal(writes.length, 0);
});

test('只切所选视频，按选中时码一次写入，保留两端、效果进度和其他轨道', async () => {
  const { app, timeline, clip, writes } = project();
  const before = structuredClone(timeline);
  const review = await detect(app, clip, [47, 57, 112]);
  assert.deepEqual(review.frames, [310, 320, 375]);
  assert.equal(writes.length, 0);
  assert.equal(applyScenes(app, clip, false, review, new Set([375, 310])), '');
  assert.equal(writes.length, 1);
  const result = writes[0];
  assert.equal(result.clips[0], timeline.clips[0]);
  assert.equal(result.markers, timeline.markers);
  assert.equal(result.transcriptSource, 'same-words');
  const parts = result.clips.slice(1);
  assert.equal(parts[0].id, clip.id);
  assert.equal(new Set(parts.map((item) => item.id)).size, 3);
  assert.deepEqual(
    parts.map((item) => [item.start, item.in, item.duration, item.effects.motionOffset]),
    [
      [300, 37, 10, 0],
      [310, 47, 65, 10],
      [375, 112, 45, 75],
    ]
  );
  for (const part of parts) {
    assert.equal(part.volume_db, -4);
    assert.equal(part.effects.motionLength, 120);
    assert.equal(part.effects.look, 'warm');
  }
  assert.deepEqual(timeline, before);
});

test('拒绝伪造或越界候选，跳过两侧转场、画面和独立声音淡变', async () => {
  const { app, clip, timeline, writes } = project();
  clip.fade_in = 10;
  clip.effects.audioIn = 14;
  clip.fade_out = 6;
  timeline.clips.push({ ...clip, id: 'previous', start: 240, duration: 70, fade_in: 0 });
  timeline.clips.push({ ...clip, id: 'next', start: 410, fade_in: 10 });
  const review = await detect(app, clip, [39, 47, 51, 52, 146, 147, 151]);
  assert.deepEqual(review.frames, [315, 409]);
  assert.equal(review.skipped, 5);
  for (const selection of [[], [300], [315, 399], [409, 410], [315.5]]) {
    assert.ok(applyScenes(app, clip, false, review, new Set(selection)));
  }
  assert.equal(writes.length, 0);
  assert.equal(applyScenes(app, clip, false, review, new Set(review.frames)), '');
  assert.equal(writes[0].clips.length, 6);
});

test('片段上限按整个时间线计算，超出时不写部分结果，正好 1000 段允许确认', async () => {
  const { app, timeline, clip, writes } = project();
  for (let index = 0; index < 997; index++)
    timeline.clips.push({
      ...clip,
      track: 'a1',
      id: 'background-' + index,
      start: 600 + index * 120,
    });
  const review = await detect(app, clip, [47, 87]);
  assert.ok(applyScenes(app, clip, false, review, new Set(review.frames)));
  assert.equal(writes.length, 0);
  assert.equal(applyScenes(app, clip, false, review, new Set([350])), '');
  assert.equal(writes[0].clips.length, 1000);
  assert.equal(typeof sceneSource(app, writes[0].clips[1], false), 'string');
});

test('离线、锁定、分离原声、非视频、变速、定格或越界的片段不能开始分析', () => {
  for (const change of [
    ({ app }) => {
      app.timelineActive = false;
    },
    ({ timeline }) => {
      timeline.tracks[1].locked = true;
    },
    ({ timeline }) => {
      timeline.tracks[1].kind = 'audio';
    },
    ({ app }) => {
      app.assets.shot.missing = true;
    },
    ({ app }) => {
      app.assets.shot.kind = 'image';
    },
    ({ app }) => {
      app.assets.shot.duration = 3;
    },
    ({ app }) => {
      app.editing.automation.points[0].speed = 1.25;
    },
    ({ clip }) => {
      clip.audioDetached = true;
    },
    ({ clip }) => {
      clip.disabled = true;
    },
    ({ clip }) => {
      clip.effects.reverse = true;
    },
    ({ clip }) => {
      clip.effects.freeze = 0;
    },
    ({ clip }) => {
      clip.effects.ramp = 'slowMiddle';
    },
    ({ clip }) => {
      clip.duration = 1;
    },
  ]) {
    const data = project();
    change(data);
    assert.equal(typeof sceneSource(data.app, data.clip, false), 'string');
  }
});

test('候选失效、切换工程或确认前锁轨都不允许写入', async () => {
  for (const change of [
    ({ app }) => {
      app.timeline = structuredClone(app.timeline);
    },
    ({ app }) => {
      app.timelineBook.activeId = 'other';
    },
    ({ app }) => {
      app.editorProject.generation++;
    },
    ({ app }) => {
      app.editorRevision = 'rev2';
    },
    ({ app }) => {
      app.assets.shot.asset_id = 'other.mp4';
    },
    ({ clip }) => {
      clip.in += 8;
    },
    ({ clip }) => {
      clip.start += 2;
    },
    ({ clip }) => {
      clip.duration -= 4;
    },
    ({ timeline }) => {
      timeline.tracks[1].locked = true;
    },
    ({ clip }) => {
      clip.effects.audioIn = 50;
    },
  ]) {
    const data = project();
    const { app, clip, writes } = data;
    const review = await detect(app, clip, [47, 87]);
    assert.ok(applyScenes(app, clip, true, review, new Set([310])));
    change(data);
    assert.ok(applyScenes(app, clip, false, review, new Set([310])));
    assert.equal(writes.length, 0);
  }
});

test('拒绝错误模式、非整帧、越界及乱序的原生返回，空场景不造剪点', async () => {
  const { app, clip } = project();
  assert.deepEqual((await detect(app, clip, [])).frames, []);
  for (const frames of [undefined, '1', ['47'], [NaN], [37], [157], [60.5], [50, 50], [55, 54]]) {
    await assert.rejects(detect(app, clip, frames));
  }
  await assert.rejects(
    analyzeScenes(
      sceneSource(app, clip, false),
      async () => ({ mode: 'peak', sceneFrames: [47] }),
      new AbortController().signal
    )
  );
});

test('取消后丢弃迟到结果，缓存命中也不能继续下一块', async () => {
  const { app, clip, writes } = project();
  clip.duration = 3700;
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(
    analyzeScenes(
      sceneSource(app, clip, false),
      async () => {
        count++;
        controller.abort();
        return { mode: 'scenes', sceneFrames: [40] };
      },
      controller.signal
    ),
    { name: 'AbortError' }
  );
  assert.equal(count, 1);
  assert.equal(writes.length, 0);
});
