export const cacheResourceIds = ['media_processing', 'media_preview', 'template_packages'] as const;

export type CacheResource = (typeof cacheResourceIds)[number];

export type CacheUsage = {
  resource: CacheResource;
  bytes: number | null;
  error: string | null;
};

export type CacheInventory = {
  root: string;
  resources: CacheUsage[];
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
  const inventory = record(value);
  if (typeof inventory.root !== 'string' || !inventory.root.trim() || !Array.isArray(inventory.resources)) {
    throw new Error('缓存统计结果格式无效，请重新统计。');
  }

  const resources = inventory.resources.map((item): CacheUsage => {
    const usage = record(item);
    const resource = cacheResourceIds.find(resource => resource === usage.resource);
    if (!resource) {
      throw new Error('缓存统计结果格式无效，请重新统计。');
    }
    if (usage.bytes === null && typeof usage.error === 'string' && usage.error.trim()) {
      return { resource, bytes: null, error: usage.error };
    }
    if (!nonNegativeInteger(usage.bytes) || usage.error !== null) {
      throw new Error('缓存统计结果格式无效，请重新统计。');
    }
    return { resource, bytes: usage.bytes, error: null };
  });

  if (resources.length !== cacheResourceIds.length ||
    new Set(resources.map(item => item.resource)).size !== cacheResourceIds.length) {
    throw new Error('缓存统计结果格式无效，请重新统计。');
  }
  return { root: inventory.root, resources };
}

export function parseCacheClearResult(value: unknown): CacheClearResult {
  const result = record(value);
  if (!nonNegativeInteger(result.removed_bytes) || !nonNegativeInteger(result.failed_entries)) {
    throw new Error('缓存清理结果格式无效，请重新统计。');
  }
  return { removed_bytes: result.removed_bytes, failed_entries: result.failed_entries };
}
