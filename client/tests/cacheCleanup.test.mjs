// 新旧桌面缓存清单和清理回执只使用合成数据，不调用本机缓存命令。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCacheClearResult, parseCacheInventory } from '../src/domain/cacheCleanup/index.ts';

const legacy = ['media_processing', 'media_preview', 'template_packages'].map((resource) => ({
  resource,
  bytes: 1024,
  error: null,
}));
const scene = { resource: 'scene_index', bytes: 0, error: null };
const current = { root: '工作区 A', scope: 'session-A', resources: [scene, ...legacy] };

test('旧版三类清单保持原结构，不能将媒体处理缓存视为语义索引', () => {
  const previous = { root: current.root, resources: legacy };
  assert.deepEqual(parseCacheInventory(previous), previous);
  assert.throws(() => parseCacheInventory({ ...previous, scope: current.scope }));
});

test('新版接受任意顺序的完整清单，原样保留工作目录和范围，允许零字节与单项统计失败', () => {
  assert.deepEqual(parseCacheInventory(current), current);
  const failed = { ...scene, bytes: null, error: '统计失败' };
  const inventory = { ...current, resources: [...legacy, failed] };
  assert.deepEqual(parseCacheInventory(inventory), inventory);
});

test('拒绝缺失或无效的工作目录和范围', () => {
  for (const value of [undefined, null, '', '  ', 4, [], {}]) {
    assert.throws(() => parseCacheInventory({ ...current, root: value }));
    assert.throws(() => parseCacheInventory({ ...current, scope: value }));
  }
});

test('清单缺项、重复、混合未知类型或格式错误时不可清理', () => {
  for (const resources of [
    null,
    [],
    [scene, ...legacy.slice(1)],
    [scene, scene, ...legacy.slice(1)],
    [...legacy, scene, scene],
    [{ ...scene, resource: 'unknown' }, ...legacy],
    [null, ...legacy],
    [{ ...scene, bytes: null, error: ' ' }, ...legacy],
    [{ ...scene, error: '矛盾的结果' }, ...legacy],
    [{ ...scene, bytes: null }, ...legacy],
  ]) {
    assert.throws(() => parseCacheInventory({ ...current, resources }));
  }
});

test('占用和清理回执只接受非负安全整数，保留部分失败数量', () => {
  const partial = { removed_bytes: 735, failed_entries: 2 };
  assert.deepEqual(parseCacheClearResult(partial), partial);
  const empty = { removed_bytes: 0, failed_entries: 0 };
  assert.deepEqual(parseCacheClearResult(empty), empty);
  for (const invalid of [null, undefined, -1, 1.2, '42', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() =>
      parseCacheInventory({ ...current, resources: [{ ...scene, bytes: invalid }, ...legacy] })
    );
    assert.throws(() => parseCacheClearResult({ ...partial, removed_bytes: invalid }));
    assert.throws(() => parseCacheClearResult({ ...partial, failed_entries: invalid }));
  }
});
