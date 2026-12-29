// 用真实时间线、方案和渲染规则复核剪辑操作，不接入业务服务。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { validateTimeline } from '../../packages/renderer/timeline.cjs';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { captionASS } from '../../packages/renderer/caption-ass.cjs';
import { paintCaption } from '../../packages/renderer/runtime/caption-layer.js';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href,
    };
  },
});
after(() => hooks.deregister());

const timelineDomain = await import('@/domain/timeline');
const { emptyTimeline, splitClip, freeEditTimeline } = timelineDomain;
const { captureTimeline, planTimeline } = await import('../src/pages/smartEdit/lib/editProposal/index.ts');
const { transcriptSource } = await import('@/domain/multitrack');
const { restoreTemplateAssets } = await import('../src/domain/templateDrafts/index.ts');
const main = { name: '原片', path: '/movie.mp4', asset_id: 'movie.mp4', duration: 10, kind: 'video' };
const assets = { main, lib_1: { name: '空镜', asset_id: 'photo.png', kind: 'image', path: '/photo.png' } };
const clip = {
  id: 'left',
  track: 'v1',
  asset: 'main',
  start: 0,
  in: 0,
  duration: 90,
  fade_in: 0,
  fade_out: 0,
  volume_db: 0,
};
const dissolve = { ...emptyTimeline(), clips: [clip, { ...clip, id: 'right', start: 75, fade_in: 15 }] };

test('叠化区两侧不能分割，提示各自最近的合法帧，边界外可正常导出', () => {
  for (const [id, edge, valid] of [
    ['left', 74, 70],
    ['right', 91, 92],
  ]) {
    for (const frame of [75, 82, 90]) {
      assert.throws(() => splitClip(dissolve, id, frame), new RegExp(String(edge)));
    }
    for (const frame of [edge, valid]) {
      const result = splitClip(dissolve, id, frame);
      assert.equal(validateTimeline(result, assets), 165);
      assert.equal(result.clips.length, 3);
    }
  }
  assert.equal(dissolve.clips.length, 2);
});

const captions = Array.from({ length: 8 }, (_, index) => ({
  id: 'line_' + index,
  start: index,
  end: index + 1,
  text: '第' + (index + 1) + '句',
}));
function editor() {
  const timeline = { ...emptyTimeline(), clips: [{ ...clip, duration: 300 }] };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  return {
    timeline,
    assets,
    editing: normalizeEditing({ captions }),
    editorRevision: 'test',
    subtitles: false,
  };
}
function overlay(app, lines) {
  const snapshot = captureTimeline(app, 'sample', 0, { kind: 'all' });
  const changes = lines.map((index) => ({
    type: 'overlay',
    captionId: snapshot.context.captions[index].id,
    assetId: 'a2',
  }));
  return { ...app, ...planTimeline(app, snapshot, { contextId: 'sample', kind: 'timeline', changes }) };
}
test('分八轮插入不重叠的空镜与单轮相同，保持手动轨、静音和叠放顺序', () => {
  const original = editor();
  original.timeline.tracks.push({ id: 'manual', name: '空镜', kind: 'video', muted: true, hidden: false });
  const indexes = captions.map((_, index) => index);
  const batch = overlay(original, indexes);
  let repeated = original;
  for (const index of indexes) repeated = overlay(repeated, [index]);
  assert.deepEqual(repeated.timeline.tracks.slice(0, 3), original.timeline.tracks);
  assert.equal(repeated.timeline.tracks.length, 4);
  assert.equal(repeated.timeline.clips.length, 9);
  assert.ok(repeated.timeline.clips.slice(1).every((item) => item.track === repeated.timeline.tracks[3].id));
  assert.deepEqual(
    repeated.timeline.clips.map((item) => item.start),
    batch.timeline.clips.map((item) => item.start)
  );
  assert.equal(validateTimeline(repeated.timeline, assets), 300);
  assert.equal(original.timeline.clips.length, 1);
});
test('空镜只复用未占用且状态兼容的轨道，八轨时先查可用位置', () => {
  const original = overlay(editor(), [0]);
  for (const patch of [{ muted: false }, { hidden: true }]) {
    const edited = structuredClone(original.timeline);
    Object.assign(edited.tracks[2], patch);
    assert.equal(overlay({ ...original, timeline: edited }, [1]).timeline.tracks.length, 4);
  }
  assert.equal(overlay(original, [0]).timeline.tracks.length, 4);
  while (original.timeline.tracks.length < 8)
    original.timeline.tracks.push({
      ...original.timeline.tracks.find((track) => track.kind === 'video'),
      id: crypto.randomUUID(),
    });
  assert.equal(overlay(original, [1]).timeline.tracks.length, 8);
  assert.throws(() => overlay(original, [0]), /轨道/);
});

test('动画模板删除 main 槽位后，多轨保存重开仍引用原片', () => {
  const template = { manifest: { slots: [{ id: 'main', kind: 'video' }] } };
  const animation = { manifest: { slots: [] } };
  const { timeline, assets: independent } = freeEditTimeline(undefined, assets);
  const switched = restoreTemplateAssets(independent, template, animation);
  assert.equal(switched.main, undefined);
  const reopened = JSON.parse(JSON.stringify({ timeline, assets: switched }));
  assert.equal(reopened.assets[reopened.timeline.clips[0].asset]?.asset_id, main.asset_id);
  assert.equal(validateTimeline(reopened.timeline, reopened.assets), 300);
});
test('重叠字幕 1.8 秒时只显示后句，ASS 同步截断，工程保留原时码', () => {
  const editing = normalizeEditing({
    captions: [
      { start: 0, end: 2, text: '前句' },
      { start: 1.6, end: 4, text: '后句' },
    ],
  });
  const layer = { style: {} };
  paintCaption(layer, editing.captions, 1.8, editing.caption_style, true);
  assert.equal(layer.textContent, '后句');
  assert.match(captionASS(editing, 4, 1080, 1920), /Dialogue: 0,0:00:00.00,0:00:01.60,/);
  assert.equal(editing.captions[0].end, 2);
});

test('相同起点以后句为准，后句结束后不会重新显示已截断的前句', () => {
  const editing = normalizeEditing({
    captions: [
      { start: 1, end: 3, text: '前句' },
      { start: 1, end: 2, text: '后句' },
    ],
  });
  const layer = { style: {} };
  paintCaption(layer, editing.captions, 2.5, editing.caption_style, true);
  assert.equal(layer.hidden, true);
  assert.doesNotMatch(captionASS(editing, 4, 1080, 1920), /前句/);
});

test('长字幕在安全区内换行，预览与烧录使用相同的分行和中心坐标', () => {
  const editing = normalizeEditing({
    captions: [{ start: 0, end: 2, text: '需要按画面尺寸换行的长字幕' }],
    caption_style: { x: 5, y: 95, font_size: 36 },
  });
  const layer = { style: {}, parentElement: { clientWidth: 320, clientHeight: 180 } };
  paintCaption(layer, editing.captions, 0.5, editing.caption_style, true);
  const ass = captionASS(editing, 2, 320, 180);
  assert.ok(layer.textContent.includes('\n'));
  assert.ok(ass.includes(layer.textContent.replaceAll('\n', '\\N')));
  assert.ok(ass.includes('\\pos(' + parseInt(layer.style.left) + ',' + parseInt(layer.style.top) + ')'));
  assert.ok(parseInt(layer.style.top) < 160);
});

test('主轨素材或位置变化后仅拦截启用字幕的导出，重新核对后放行', async () => {
  const app = editor();
  const { subtitleReview } = await import('@/domain/multitrack');
  assert.equal(subtitleReview(app.timeline, assets, captions).length, 0);
  app.timeline.clips[0].start = 1;
  assert.match(subtitleReview(app.timeline, assets, captions), /核对/);
  app.timeline.transcriptSource = transcriptSource(app.timeline, assets);
  assert.equal(subtitleReview(app.timeline, assets, captions), '');
  assert.match(subtitleReview(app.timeline, assets, [...captions, { start: 20, end: 22 }]), /第 9 句/);
});

test('只允许同一工作区、工程修订、任务和导出输入续渲，换号、换工程或改动后失效', async () => {
  const context = { workspaceId: 'user-a', id: 'project', revision: 'saved', generation: 1, draft: 'input' };
  const attempt = {
    ...context,
    taskId: 'original',
    job: { template_id: 'test', output: { path: 'video.mp4' } },
  };
  const failed = {
    type: 'error',
    task_id: 'original',
    resume_job: 'job',
    completed_chunks: 1,
    total_chunks: 3,
  };
  const { templateResume } = await import('@/domain/exportResume');
  const ready = templateResume(attempt, failed, context);
  assert.equal(ready.job.resume_from, 'job');
  assert.equal(ready.job.output.path, 'video.mp4');
  assert.equal(attempt.job.resume_from, undefined);
  for (const change of [
    { id: 'another' },
    { workspaceId: 'user-b' },
    { revision: 'new' },
    { generation: 2 },
    { draft: 'changed' },
  ]) {
    assert.equal(templateResume(attempt, failed, { ...context, ...change }).job, undefined);
  }
  for (const change of [
    { task_id: 'other' },
    { type: 'progress' },
    { resume_job: '' },
    { completed_chunks: 4 },
    { total_chunks: 0 },
  ]) {
    assert.equal(templateResume(attempt, { ...failed, ...change }, context).job, undefined);
  }
  assert.equal(templateResume({ ...attempt, job: { kind: 'timeline' } }, failed, context).job, undefined);
});

test('旧 main 可沿用原工程明确绑定的主片，不猜测素材库或无主旧工程的文件', () => {
  const legacy = { ...emptyTimeline(), clips: [clip, { ...clip, id: 'end', start: 90 }] };
  const restored = timelineDomain.bindTimelineAssets(legacy, { source_main: main });
  const key = restored.timeline.clips[0].asset;
  assert.ok(/^asset_[a-z0-9_]{1,26}$/.test(key));
  assert.equal(restored.assets[key].asset_id, main.asset_id);
  assert.equal(restored.timeline.clips[1].asset, key);
  for (const available of [
    { lib_1: main },
    { main: { ...main, missing: true, path: '' }, source_main: main },
    { main, source_main: { ...main, asset_id: 'another.mp4' } },
  ]) {
    const unresolved = timelineDomain.bindTimelineAssets(legacy, available);
    const linked = unresolved.assets[unresolved.timeline.clips[0].asset];
    assert.ok(!linked || linked.missing);
  }
});

test('助手预演拒绝叠化不匹配，不允许错误方案写回原时间线', () => {
  const app = editor();
  app.editing = normalizeEditing({ captions: captions.slice(0, 4) });
  app.timeline.clips = [clip, { ...clip, id: 'right', start: 75, fade_in: 12 }];
  app.timeline.transcriptSource = transcriptSource(app.timeline, assets);
  const snapshot = captureTimeline(app, 'sample', 0, { kind: 'all' });
  assert.throws(
    () =>
      planTimeline(app, snapshot, {
        contextId: 'sample',
        kind: 'timeline',
        changes: [{ type: 'volume', clipId: 'c1', volumeDb: -5 }],
      }),
    /叠化/
  );
  assert.throws(() => validateTimeline(app.timeline, assets), /同轨重叠/);
  assert.equal(app.timeline.clips[0].volume_db, 0);
});

test('八个非重叠空镜只新增一条自动轨，超出片段上限时整批拒绝', () => {
  const app = editor();
  const planned = overlay(
    app,
    captions.map((_, index) => index)
  );
  assert.equal(planned.timeline.tracks.length, 3);
  assert.equal(planned.timeline.tracks[2].muted, true);
  const more = Array.from({ length: 99 }, (_, index) => ({
    ...clip,
    id: 'music' + index,
    track: 'a1',
    duration: 1,
    start: index,
  }));
  app.timeline.clips.push(...more);
  assert.throws(() => overlay(app, [0]), /上限/);
  assert.equal(app.timeline.tracks.length, 2);
});

test('新工程视频层位于音频层上方，重新打开工程保留已调整的顺序', () => {
  const timeline = emptyTimeline();
  assert.deepEqual(
    timeline.tracks.map((track) => track.kind),
    ['audio', 'video']
  );
  timeline.tracks.reverse();
  const reopened = freeEditTimeline(timeline, assets).timeline;
  assert.deepEqual(
    reopened.tracks.map((track) => track.kind),
    ['video', 'audio']
  );
  assert.equal(reopened.clips[0].track, 'v1');
});

test('导入素材按类型追加到各自轨尾，图片默认五秒，保留片段间空隙', () => {
  const timeline = { ...emptyTimeline(), clips: [{ ...clip, start: 90 }, clip] };
  const video = timelineDomain.planTrackAppend(timeline, main);
  assert.deepEqual(video, {
    track: timeline.tracks.find((track) => track.kind === 'video'),
    start: 180,
    duration: 300,
  });
  assert.equal(timelineDomain.planTrackAppend(timeline, assets.lib_1).duration, 150);
  const audio = timelineDomain.planTrackAppend(timeline, { ...main, kind: 'audio', duration: 1.5 });
  assert.deepEqual(audio, {
    track: timeline.tracks.find((track) => track.kind === 'audio'),
    start: 0,
    duration: 45,
  });
  assert.equal(timeline.clips.length, 2);
});

test('自动上轨跳过隐藏、静音与空镜轨，不能越过片段和工程时长限制', () => {
  const timeline = emptyTimeline();
  const track = timeline.tracks.find((track) => track.kind === 'video');
  timeline.tracks.unshift(
    { ...track, hidden: true, id: 'hidden' },
    { ...track, muted: true, id: 'muted' },
    { ...track, id: 'overlay_demo' }
  );
  assert.equal(timelineDomain.planTrackAppend(timeline, main).track.id, 'v1');
  const maxFrames = 7200 * timeline.fps;
  timeline.clips = [{ ...clip, start: maxFrames - clip.duration - main.duration * timeline.fps }];
  const appended = timelineDomain.planTrackAppend(timeline, main);
  assert.equal(appended.start + appended.duration, maxFrames);
  timeline.clips[0].start++;
  assert.throws(() => timelineDomain.planTrackAppend(timeline, main), /120 分钟/);
  timeline.clips = Array.from({ length: 999 }, (_, index) => ({
    ...clip,
    id: 'clip_' + index,
    start: index * clip.duration,
  }));
  assert.equal(timelineDomain.planTrackAppend(timeline, main).start, 999 * clip.duration);
  timeline.clips.push({ ...clip, start: 999 * clip.duration });
  assert.throws(() => timelineDomain.planTrackAppend(timeline, main), /1000 个片段/);
  timeline.clips = [];
  track.hidden = true;
  assert.throws(() => timelineDomain.planTrackAppend(timeline, main), /轨道/);
});

test('自动入库后再次手动上轨只把工程别名带到剪辑对话', async () => {
  const { appendImportedMedia } = await import('@/lib/editorMedia');
  const digest = 'a'.repeat(64);
  const asset = {
    kind: 'video',
    path: '/local/privacy/' + digest + '.mp4',
    sha256: digest,
    asset_id: digest + '.mp4',
    duration: 4,
    name: '本地视频 01',
  };
  const next = appendImportedMedia(emptyTimeline(), { lib_1: asset }, [{ ...asset, name: '家庭住址.mp4' }]);
  assert.equal(next.assets[next.timeline.clips[0].asset].name, '本地视频 01');
  const snapshot = captureTimeline(
    { ...next, editing: normalizeEditing(), subtitles: false, editorRevision: 'r' },
    'round',
    0,
    { kind: 'all' }
  );
  assert.equal(snapshot.context.assets[0].name, '本地视频 01');
  assert.doesNotMatch(JSON.stringify(snapshot.context), /家庭住址|privacy|aaaaaaa|candidateId|grantId/);
});
