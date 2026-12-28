import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
const hooks = registerHooks({ resolve(name, context, next) {
  if (!name.startsWith('@/')) return next(name, context);
  return { shortCircuit: true, url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href };
} });
const { compareVersionDrafts, createVersionRecord, readVersionIndex, sortVersionRecords } = await import('../src/domain/projectVersions/index.ts');
hooks.deregister();

test('version records sort by creation time and preserve source project id', () => {
  const records = sortVersionRecords([
    createVersionRecord({ id: 'v1', sourceProjectId: 'p1', revision: 'r1', name: '版本 1', note: '', createdAt: 10 }),
    createVersionRecord({ id: 'v2', sourceProjectId: 'p1', revision: 'r2', name: '版本 2', note: '字幕校对', createdAt: 20 }),
  ]);
  assert.deepEqual(records.map((item) => item.id), ['v2', 'v1']);
  assert.equal(records[0].sourceProjectId, 'p1');
  assert.equal(records[0].note, '字幕校对');
});

test('compareVersionDrafts reports changed clips, captions, assets and settings', () => {
  const before = { timeline: { clips: [{ id: 'c1', asset: 'a1', start: 0, duration: 30 }] }, editing: { captions: [{ id: 's1', text: '旧' }] }, assets: { a1: { name: '原片' } }, paramsText: '{}', subtitles: false };
  const after = { timeline: { clips: [{ id: 'c1', asset: 'a1', start: 10, duration: 30 }, { id: 'c2', asset: 'a2', start: 40, duration: 20 }] }, editing: { captions: [{ id: 's1', text: '新' }] }, assets: { a1: { name: '原片' }, a2: { name: '空镜' } }, paramsText: '{"x":1}', subtitles: true };
  assert.deepEqual(compareVersionDrafts(before, after), {
    addedClips: 1, removedClips: 0, changedClips: 1, captionChanges: 1, assetChanges: 1, settingsChanged: 2, totalChanges: 6,
  });
});

test('readVersionIndex recovers from corrupt local storage', () => {
  assert.deepEqual(readVersionIndex('{broken'), []);
  assert.deepEqual(readVersionIndex(JSON.stringify([{ id: 'v1', sourceProjectId: 'p1', revision: 'r1', name: '版本', note: '', createdAt: 1 }])), [{ id: 'v1', sourceProjectId: 'p1', revision: 'r1', name: '版本', note: '', createdAt: 1 }]);
});
