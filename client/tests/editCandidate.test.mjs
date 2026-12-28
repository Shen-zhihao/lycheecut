// 使用内存中的十秒工程验证 AI 逐项采纳、轨道摘要和历史对话隔离。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return { shortCircuit: true, url: new URL(`../src/${name.slice(2)}/index.ts`, import.meta.url).href };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');
const { transcriptSource } = await import('@/domain/multitrack');
const { captureTimeline } = await import('@/pages/smartEdit/lib/editProposal');
const { changeLabel, conversationStorageKey, conversationSummary, parseProposal, planSelectedChanges } =
  await import('@/pages/smartEdit/components/LocalEditAssistant/lib/editCandidate');
const { normalizeEditing } = await import('../../packages/renderer/runtime/editing.js');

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
