// 旧版清单仍可读取，只有新版独立索引清单能提供清理所需的工作区范围。
const legacyCacheResourceIds = ['media_processing', 'media_preview', 'template_packages'] as const;
export const sceneIndexResource = 'scene_index';
export const cacheResourceIds = [...legacyCacheResourceIds, sceneIndexResource] as const;

export type CacheResource = (typeof cacheResourceIds)[number];

export type CacheUsage = {
  resource: CacheResource;
  bytes: number | null;
  error: string | null;
};

export type CacheInventory = {
  root: string;
  resources: CacheUsage[];
  scope?: string;
};

export type CacheClearResult = {
  removed_bytes: number;
  failed_entries: number;
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('缓存数据格式无效，请重新统计。');
  }
  return value as Record<string, unknown>;
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function parseCacheInventory(value: unknown): CacheInventory {
  const { root, resources: rawResources, scope } = record(value);
  const invalidInventory = '缓存统计结果格式无效，请重新统计。';
  if (typeof root !== 'string' || !root.trim() || !Array.isArray(rawResources)) {
    throw new Error(invalidInventory);
  }

  const resources = Array.from(rawResources, (item: unknown): CacheUsage => {
    const usage = record(item);
    const resource = cacheResourceIds.find((id) => id === usage.resource);
    if (!resource) throw new Error(invalidInventory);
    if (usage.bytes === null && typeof usage.error === 'string' && usage.error.trim()) {
      return { resource, bytes: null, error: usage.error };
    }
    if (!nonNegativeInteger(usage.bytes) || usage.error !== null) {
      throw new Error(invalidInventory);
    }
    return { resource, bytes: usage.bytes, error: null };
  });

  const resourceIds = new Set(resources.map((item) => item.resource));
  const hasSceneIndex = resourceIds.has(sceneIndexResource);
  const expectedCount = hasSceneIndex ? cacheResourceIds.length : legacyCacheResourceIds.length;
  if (resources.length !== expectedCount || resourceIds.size !== expectedCount) {
    throw new Error(invalidInventory);
  }
  if (hasSceneIndex && typeof scope === 'string' && scope.trim()) return { root, resources, scope };
  if (!hasSceneIndex && scope === undefined) return { root, resources };
  throw new Error(invalidInventory);
}

export function parseCacheClearResult(value: unknown): CacheClearResult {
  const result = record(value);
  if (!nonNegativeInteger(result.removed_bytes) || !nonNegativeInteger(result.failed_entries)) {
    throw new Error('缓存清理结果格式无效，请重新统计。');
  }
  return { removed_bytes: result.removed_bytes, failed_entries: result.failed_entries };
}
