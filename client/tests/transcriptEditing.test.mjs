import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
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
const {
  captureTranscriptSelection,
  planTranscriptCut,
  planTranscriptTextChange,
  summarizeTranscriptCandidate,
} = await import('../src/domain/transcriptEditing/index.ts');
const { emptyTimeline } = await import('@/domain/timeline');
const { normalizeEditing } = await import('../../packages/renderer/runtime/editing.js');

function fixture() {
  const timeline = {
    ...emptyTimeline(),
    clips: [
      {
        id: 'clip-1',
        track: 'v1',
        asset: 'main',
        start: 0,
        in: 0,
        duration: 60,
        volume_db: 0,
        fade_in: 0,
        fade_out: 0,
      },
      {
        id: 'clip-2',
        track: 'v1',
        asset: 'main',
        start: 60,
        in: 60,
        duration: 60,
        volume_db: 0,
        fade_in: 0,
        fade_out: 0,
      },
    ],
  };
  const editing = normalizeEditing({
    captions: [
      { id: 's1', start: 0, end: 1, text: '第一句' },
      { id: 's2', start: 1, end: 2, text: '第二句' },
    ],
  });
  return { timeline, editing };
}

test('captureTranscriptSelection returns ordered ids and time window', () => {
  const { editing } = fixture();
  assert.deepEqual(captureTranscriptSelection(editing, ['s2', 's1'], 'rev-a'), {
    revision: 'rev-a',
    ids: ['s1', 's2'],
    start: 0,
    end: 2,
  });
});

test('planTranscriptCut returns a new timeline and duration summary', () => {
  const { timeline, editing } = fixture();
  const result = planTranscriptCut({
    timeline,
    editing,
    selectedIds: ['s1'],
    expectedRevision: 'rev-a',
    actualRevision: 'rev-a',
  });
  assert.notEqual(result.timeline, timeline);
  assert.equal(result.editing.captions[0].id, 's2');
  assert.equal(result.summary.removedCount, 1);
  assert.equal(result.summary.afterSeconds, 3);
});

test('stale transcript revision rejects the candidate', () => {
  const { timeline, editing } = fixture();
  assert.throws(
    () =>
      planTranscriptCut({
        timeline,
        editing,
        selectedIds: ['s1'],
        expectedRevision: 'old',
        actualRevision: 'current',
      }),
    /snapshot_stale/
  );
});

test('text change leaves the media timeline unchanged', () => {
  const { timeline, editing } = fixture();
  const result = planTranscriptTextChange({
    timeline,
    editing,
    captionId: 's2',
    text: '修改后的第二句',
    expectedRevision: 'rev-a',
    actualRevision: 'rev-a',
  });
  assert.deepEqual(result.timeline, timeline);
  assert.equal(result.editing.captions[1].text, '修改后的第二句');
});

test('summarizeTranscriptCandidate reports the selected range and duration delta', () => {
  const { timeline, editing } = fixture();
  const selection = captureTranscriptSelection(editing, ['s1'], 'rev-a');
  const result = summarizeTranscriptCandidate(timeline, selection, 2, 1);
  assert.deepEqual(result, {
    count: 1,
    start: 0,
    end: 1,
    beforeSeconds: 2,
    afterSeconds: 1,
    deltaSeconds: -1,
  });
});

test('删句后按原节目时钟同步移动标记、入点与半开出点，全部被删除的选区失效', () => {
  const { timeline, editing } = fixture();
  timeline.markers = [5, 35, 115].map((frame) => ({
    id: 'mark' + frame,
    frame,
    label: '片段',
    color: '#FFFFFF',
  }));
  timeline.inFrame = 36;
  timeline.outFrame = 120;
  const run = () =>
    planTranscriptCut({ timeline, editing, selectedIds: ['s1'], expectedRevision: 'r', actualRevision: 'r' });
  const before = structuredClone(timeline);
  const first = run();
  assert.deepEqual(
    first.timeline.markers.map((m) => m.frame),
    [0, 5, 85]
  );
  assert.deepEqual([first.timeline.inFrame, first.timeline.outFrame], [6, 90]);
  assert.deepEqual(timeline, before);
  timeline.inFrame = 0;
  timeline.outFrame = 30;
  const cleared = run();
  assert.ok(!('inFrame' in cleared.timeline));
  assert.ok(!('outFrame' in cleared.timeline));
});

test('文稿删句候选按变速后的播放时长显示，图文和嵌套片尾保留完整的源时钟', () => {
  for (const kind of ['graphics', 'nested']) {
    const { timeline, editing } = fixture();
    timeline[kind] = [{ id: 'outro', start: 120, duration: 60, in: 0, sourceId: 'nested' }];
    editing.automation = { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] };
    const next = planTranscriptCut({
      timeline,
      editing,
      selectedIds: ['s2'],
      expectedRevision: 'r',
      actualRevision: 'r',
    });
    assert.deepEqual(
      [next.summary.beforeSeconds, next.summary.afterSeconds, next.summary.deltaSeconds],
      [3, 2.5, -0.5]
    );
    assert.equal(next.timeline[kind][0].start, 90);
    assert.equal(next.sourceDuration, 5);
    assert.equal(next.timeMap.toSource(2.5), 5);
  }
});
