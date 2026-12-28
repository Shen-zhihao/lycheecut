import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
const hooks = registerHooks({ resolve(name, context, next) {
  if (!name.startsWith('@/')) return next(name, context);
  return { shortCircuit: true, url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href };
} });
const { availableEditWorkflows, buildWorkflowPrompt, changedTracks, assertWorkflowRevision } = await import('../src/domain/editWorkflows/index.ts');
hooks.deregister();

test('workflow cards require their media and caption context', () => {
  const all = availableEditWorkflows({ hasVideo: true, hasCaptions: true, selectedClip: true, selectedCaption: true });
  assert.ok(all.some((item) => item.id === 'cleanup-pauses'));
  assert.ok(all.some((item) => item.id === 'vertical-short'));
  const noCaption = availableEditWorkflows({ hasVideo: true, hasCaptions: false, selectedClip: true, selectedCaption: false });
  assert.equal(noCaption.some((item) => item.id === 'caption-proofread'), false);
});

test('workflow prompt includes selected clip, caption and material references', () => {
  const workflow = availableEditWorkflows({ hasVideo: true, hasCaptions: true, selectedClip: true, selectedCaption: true }).find((item) => item.id === 'selected-edit');
  assert.ok(workflow);
  assert.match(buildWorkflowPrompt(workflow, { clipIds: ['c1'], captionIds: ['s2'], assetIds: ['a3'] }), /c1/);
  assert.match(buildWorkflowPrompt(workflow, { clipIds: ['c1'], captionIds: ['s2'], assetIds: ['a3'] }), /s2/);
  assert.match(buildWorkflowPrompt(workflow, { clipIds: ['c1'], captionIds: ['s2'], assetIds: ['a3'] }), /a3/);
});

test('stale workflow revision is rejected before running', () => {
  assert.throws(() => assertWorkflowRevision('old', 'current'), /snapshot_stale/);
  assert.doesNotThrow(() => assertWorkflowRevision('same', 'same'));
});

test('candidate summary reports every affected track', () => {
  assert.deepEqual(changedTracks([{ track: 'v1' }, { track: 'a1' }, { track: 'v1' }]), ['a1', 'v1']);
});
