import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
const hooks = registerHooks({ resolve(name, context, next) {
  if (!name.startsWith('@/')) return next(name, context);
  return { shortCircuit: true, url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href };
} });
const { cancelMediaAttachment, confirmMediaImport, filterMediaLibrary, mergeMediaReferences, normalizeMediaLibrary } = await import('../src/domain/mediaLibrary/index.ts');
hooks.deregister();

const assets = {
  video: { asset_id: 'video.mp4', name: '主视频', kind: 'video', path: '/video.mp4', duration: 10 },
  audio: { asset_id: 'music.mp3', name: '配乐', kind: 'audio', path: '/music.mp3', duration: 20 },
  missing: { asset_id: 'missing.png', name: '缺失图片', kind: 'image', path: '', missing: true },
};
const timeline = { clips: [
  { asset: 'video', track: 'v1', start: 0, duration: 90 },
  { asset: 'video', track: 'v1', start: 90, duration: 90 },
] };

test('normalizeMediaLibrary separates project, attachment and generated sources', () => {
  const items = normalizeMediaLibrary(assets, timeline, [
    { id: 'attachment-1', name: '参考图', kind: 'image', status: 'attached' },
  ], [
    { id: 'generated-1', name: '生成空镜', kind: 'video', status: 'ready' },
  ]);
  assert.equal(items.find((item) => item.id === 'video')?.source, 'project');
  assert.equal(items.find((item) => item.id === 'attachment-1')?.source, 'attachment');
  assert.equal(items.find((item) => item.id === 'generated-1')?.source, 'generated');
  assert.equal(items.find((item) => item.id === 'video')?.usageCount, 2);
  assert.equal(items.find((item) => item.id === 'missing')?.status, 'missing');
});

test('filterMediaLibrary searches by name and status', () => {
  const items = normalizeMediaLibrary(assets, timeline, [], []);
  assert.deepEqual(filterMediaLibrary(items, { query: '配乐', kind: 'all', status: 'all', onTimeline: 'all' }).map((item) => item.id), ['audio']);
  assert.deepEqual(filterMediaLibrary(items, { query: '', kind: 'all', status: 'missing', onTimeline: 'all' }).map((item) => item.id), ['missing']);
  assert.deepEqual(filterMediaLibrary(items, { query: '', kind: 'video', status: 'all', onTimeline: 'yes' }).map((item) => item.id), ['video']);
});

test('mergeMediaReferences deduplicates attachment ids without reordering', () => {
  assert.deepEqual(mergeMediaReferences([{ id: 'a', name: 'A' }], [{ id: 'a', name: 'A2' }, { id: 'b', name: 'B' }]), [
    { id: 'a', name: 'A' }, { id: 'b', name: 'B' },
  ]);
});

test('confirmMediaImport changes an attachment into a project reference', () => {
  const attachment = { id: 'a', name: 'A', kind: 'image', status: 'attached' };
  assert.deepEqual(confirmMediaImport(attachment, 'asset-a'), { ...attachment, status: 'imported', assetId: 'asset-a' });
  assert.deepEqual(cancelMediaAttachment(attachment), { ...attachment, status: 'cancelled' });
});
