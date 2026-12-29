// 工程素材的归类、标签、收藏与动态集合。所有组织信息使用素材标识，独立于槽位和文件路径。
import type { MediaLibraryFilter, MediaLibraryItem } from '@/domain/mediaLibrary';

export const MEDIA_CATALOG_LIMITS = {
  bins: 128,
  depth: 8,
  entries: 1024,
  collections: 64,
  name: 64,
  tagsPerAsset: 16,
  tag: 32,
  query: 200,
} as const;

export const UNFILED_MEDIA_BIN = '__unfiled__';

export type MediaCatalogFilter = MediaLibraryFilter & {
  status: 'all' | 'ready' | 'missing';
  binId: string;
  tag: string;
  favorite: boolean;
};

export type MediaBin = { id: string; name: string; parentId: string | null };
export type MediaCatalogEntry = { binId: string | null; tags: string[]; favorite: boolean };
export type MediaCollection = { id: string; name: string; filter: MediaCatalogFilter };
export type MediaCatalog = {
  bins: MediaBin[];
  entries: Record<string, MediaCatalogEntry>;
  collections: MediaCollection[];
};

export type MediaCatalogEdit =
  | ({ type: 'saveBin' } & MediaBin)
  | { type: 'deleteBin'; id: string }
  | { type: 'moveAssets'; assetIds: readonly string[]; binId: string | null }
  | { type: 'addTag' | 'removeTag'; assetIds: readonly string[]; tag: string }
  | { type: 'setFavorite'; assetIds: readonly string[]; favorite: boolean }
  | ({ type: 'saveCollection' } & MediaCollection)
  | { type: 'deleteCollection'; id: string };

type EditResult = { ok: true; catalog: MediaCatalog } | { ok: false; message: string };

export function emptyMediaCatalog(): MediaCatalog {
  return { bins: [], entries: {}, collections: [] };
}

export function emptyMediaCatalogFilter(): MediaCatalogFilter {
  return { query: '', kind: 'all', status: 'all', onTimeline: 'all', binId: '', tag: '', favorite: false };
}

export function hasMediaCatalogFilter(filter: MediaCatalogFilter): boolean {
  return Boolean(
    filter.query.trim() ||
    filter.kind !== 'all' ||
    filter.status !== 'all' ||
    filter.onTimeline !== 'all' ||
    filter.binId ||
    filter.tag ||
    filter.favorite
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isCatalogId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_-]{1,64}$/u.test(value) &&
    value !== UNFILED_MEDIA_BIN &&
    value !== '__proto__' &&
    value !== 'constructor' &&
    value !== 'prototype'
  );
}

function isAssetKey(id: string): boolean {
  // 归档键还必须在当前工程的素材白名单中。素材槽位名不会作为回退。
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(id) && !Object.hasOwn(Object.prototype, id);
}

export function mediaTagKey(value: string): string {
  return value.normalize('NFKC').toLowerCase();
}

function catalogText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return;
  const text = value.trim();
  if (Array.from(text).length > max) return;
  const comparable = text.normalize('NFKC');
  if (/[\/\\]/u.test(comparable) || /^[A-Za-z]:/u.test(comparable)) return;
  return text;
}

function readFilter(value: unknown, binIds: ReadonlySet<string>): MediaCatalogFilter | undefined {
  if (!isRecord(value)) return;
  const query = catalogText(value.query, MEDIA_CATALOG_LIMITS.query);
  const tag = catalogText(value.tag, MEDIA_CATALOG_LIMITS.tag);
  const { kind, status, onTimeline, binId, favorite } = value;
  if (
    query === undefined ||
    tag === undefined ||
    (kind !== 'all' && kind !== 'video' && kind !== 'audio' && kind !== 'image') ||
    (status !== 'all' && status !== 'ready' && status !== 'missing') ||
    (onTimeline !== 'all' && onTimeline !== 'yes' && onTimeline !== 'no') ||
    (binId !== '' && binId !== UNFILED_MEDIA_BIN && (typeof binId !== 'string' || !binIds.has(binId))) ||
    typeof favorite !== 'boolean'
  )
    return;
  return { query, kind, status, onTimeline, binId, tag, favorite };
}

function readBins(raw: unknown): MediaBin[] {
  if (!Array.isArray(raw)) return [];
  const candidates = new Map<string, MediaBin>();
  for (const value of raw.slice(0, MEDIA_CATALOG_LIMITS.bins)) {
    if (!isRecord(value)) continue;
    const { id, parentId } = value;
    const name = catalogText(value.name, MEDIA_CATALOG_LIMITS.name);
    if (!isCatalogId(id) || candidates.has(id) || !name || (parentId !== null && !isCatalogId(parentId)))
      continue;
    candidates.set(id, { id, name, parentId });
  }
  const accepted = new Set<string>();
  const children = childBins([...candidates.values()]);
  function acceptChildren(parentId: string | null, depth: number) {
    if (depth > MEDIA_CATALOG_LIMITS.depth) return;
    const names = new Set<string>();
    for (const bin of children.get(parentId) ?? []) {
      const name = mediaTagKey(bin.name);
      if (names.has(name)) continue;
      names.add(name);
      accepted.add(bin.id);
      acceptChildren(bin.id, depth + 1);
    }
  }
  // 未连到根的节点包含孤儿和环。它们不会被遍历，也不会引用到有效素材目录。
  acceptChildren(null, 1);
  return [...candidates.values()].filter(({ id }) => accepted.has(id));
}

function childBins(bins: readonly MediaBin[]) {
  const groups = new Map<string | null, MediaBin[]>();
  for (const bin of bins) {
    const siblings = groups.get(bin.parentId);
    if (siblings) siblings.push(bin);
    else groups.set(bin.parentId, [bin]);
  }
  return groups;
}

export function mediaBinPaths(bins: readonly MediaBin[]): (MediaBin & { path: string; depth: number })[] {
  const children = childBins(bins);
  const paths: ReturnType<typeof mediaBinPaths> = [];
  function visit(parentId: string | null, prefix: string, depth: number) {
    for (const bin of children.get(parentId) ?? []) {
      const path = prefix ? prefix + ' › ' + bin.name : bin.name;
      paths.push({ ...bin, path, depth });
      visit(bin.id, path, depth + 1);
    }
  }
  visit(null, '', 1);
  return paths;
}

export function mediaBinBranch(bins: readonly MediaBin[], binId: string): Set<string> {
  const branch = new Set<string>();
  if (!bins.some(({ id }) => id === binId)) return branch;
  const children = childBins(bins);
  function visit(id: string) {
    branch.add(id);
    for (const child of children.get(id) ?? []) visit(child.id);
  }
  visit(binId);
  return branch;
}

function readTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const tags = new Map<string, string>();
  for (const value of raw.slice(0, MEDIA_CATALOG_LIMITS.tagsPerAsset)) {
    const tag = catalogText(value, MEDIA_CATALOG_LIMITS.tag);
    if (!tag) continue;
    const key = mediaTagKey(tag);
    if (!tags.has(key)) tags.set(key, tag);
  }
  return [...tags.values()];
}

function hasEntry({ favorite, binId, tags }: MediaCatalogEntry): boolean {
  return favorite || binId !== null || tags.length > 0;
}

export function readMediaCatalog(raw: unknown, assetIds: readonly (string | undefined)[]): MediaCatalog {
  if (!isRecord(raw)) return emptyMediaCatalog();
  const bins = readBins(raw.bins);
  const binIds = new Set(bins.map(({ id }) => id));
  const entries: MediaCatalog['entries'] = {};
  if (isRecord(raw.entries)) {
    let count = 0;
    for (const id of new Set(assetIds)) {
      if (id === undefined || !isAssetKey(id) || !Object.hasOwn(raw.entries, id)) continue;
      const value = raw.entries[id];
      if (!isRecord(value)) continue;
      const binId = typeof value.binId === 'string' && binIds.has(value.binId) ? value.binId : null;
      const entry = { binId, tags: readTags(value.tags), favorite: value.favorite === true };
      if (!hasEntry(entry)) continue;
      entries[id] = entry;
      if (++count === MEDIA_CATALOG_LIMITS.entries) break;
    }
  }
  const collections: MediaCollection[] = [];
  const collectionIds = new Set<string>();
  const names = new Set<string>();
  if (Array.isArray(raw.collections)) {
    for (const value of raw.collections.slice(0, MEDIA_CATALOG_LIMITS.collections)) {
      if (!isRecord(value)) continue;
      const { id } = value;
      const name = catalogText(value.name, MEDIA_CATALOG_LIMITS.name);
      const filter = readFilter(value.filter, binIds);
      if (!isCatalogId(id) || collectionIds.has(id) || !name || !filter) continue;
      const key = mediaTagKey(name);
      if (names.has(key)) continue;
      collectionIds.add(id);
      names.add(key);
      collections.push({ id, name, filter });
    }
  }
  return { bins, entries, collections };
}

export function getMediaCatalogEntry(catalog: MediaCatalog, assetId?: string): MediaCatalogEntry | undefined {
  return assetId && Object.hasOwn(catalog.entries, assetId) ? catalog.entries[assetId] : undefined;
}

// 只处理素材组织条件。原素材库继续执行名称、转写、类型、文件状态和上轨状态的筛选。
export function filterMediaCatalog(
  items: MediaLibraryItem[],
  catalog: MediaCatalog,
  { binId, tag, favorite }: MediaCatalogFilter
): MediaLibraryItem[] {
  if (!binId && !tag && !favorite) return items;
  const unfiled = binId === UNFILED_MEDIA_BIN;
  const branch = binId && !unfiled ? mediaBinBranch(catalog.bins, binId) : undefined;
  const tagKey = mediaTagKey(tag);
  return items.filter(({ assetId }) => {
    const entry = getMediaCatalogEntry(catalog, assetId);
    if (unfiled && entry?.binId) return false;
    if (branch && (!entry?.binId || !branch.has(entry.binId))) return false;
    if (favorite && !entry?.favorite) return false;
    return !tagKey || Boolean(entry?.tags.some((value) => mediaTagKey(value) === tagKey));
  });
}

function rejected(message: string): EditResult {
  return { ok: false, message };
}

export function editMediaCatalog(
  catalog: MediaCatalog,
  edit: MediaCatalogEdit,
  assetIds: readonly string[]
): EditResult {
  if (edit.type === 'saveBin') {
    const name = catalogText(edit.name, MEDIA_CATALOG_LIMITS.name);
    const { id, parentId } = edit;
    if (!name) return rejected('为素材箱输入 1 至 64 字的名称，避免路径分隔符和控制字符。');
    if (!isCatalogId(id)) return rejected('素材箱标识无效。');
    const existing = catalog.bins.find((bin) => bin.id === id);
    if (!existing && catalog.bins.length >= MEDIA_CATALOG_LIMITS.bins) return rejected('素材箱已达 128 个。');
    if (parentId !== null && !catalog.bins.some((bin) => bin.id === parentId))
      return rejected('上级素材箱已移除。');
    if (parentId === id || (parentId !== null && mediaBinBranch(catalog.bins, id).has(parentId))) {
      return rejected('不能把素材箱移动到它本身或子箱中。');
    }
    if (
      catalog.bins.some(
        (bin) => bin.id !== id && bin.parentId === parentId && mediaTagKey(bin.name) === mediaTagKey(name)
      )
    ) {
      return rejected('同一层级已存在同名素材箱。');
    }
    if (existing?.name === name && existing.parentId === parentId) return { ok: true, catalog };
    const bin = { id, name, parentId };
    const bins = existing
      ? catalog.bins.map((value) => (value.id === id ? bin : value))
      : [...catalog.bins, bin];
    if (mediaBinPaths(bins).some(({ depth }) => depth > MEDIA_CATALOG_LIMITS.depth)) {
      return rejected('素材箱最多嵌套 8 层。');
    }
    return { ok: true, catalog: { ...catalog, bins } };
  }

  if (edit.type === 'deleteBin') {
    const branch = mediaBinBranch(catalog.bins, edit.id);
    if (!branch.size) return { ok: true, catalog };
    const entries = { ...catalog.entries };
    for (const [id, entry] of Object.entries(entries)) {
      if (entry.binId === null || !branch.has(entry.binId)) continue;
      const next = { ...entry, binId: null };
      if (hasEntry(next)) entries[id] = next;
      else delete entries[id];
    }
    return {
      ok: true,
      catalog: {
        bins: catalog.bins.filter(({ id }) => !branch.has(id)),
        entries,
        collections: catalog.collections.filter(({ filter }) => !branch.has(filter.binId)),
      },
    };
  }

  if (edit.type === 'saveCollection') {
    const name = catalogText(edit.name, MEDIA_CATALOG_LIMITS.name);
    if (!name) return rejected('为智能集合输入 1 至 64 字的名称，避免路径分隔符和控制字符。');
    const { id } = edit;
    if (!isCatalogId(id)) return rejected('智能集合标识无效。');
    const existing = catalog.collections.find((collection) => collection.id === id);
    if (!existing && catalog.collections.length >= MEDIA_CATALOG_LIMITS.collections)
      return rejected('智能集合已达 64 个。');
    if (
      catalog.collections.some(
        (collection) => collection.id !== id && mediaTagKey(collection.name) === mediaTagKey(name)
      )
    ) {
      return rejected('已存在同名智能集合。');
    }
    const filter = readFilter(edit.filter, new Set(catalog.bins.map((bin) => bin.id)));
    if (!filter)
      return rejected(
        '无法保存筛选。请检查素材箱、标签和搜索词，搜索词最多 200 字且不能包含路径分隔符或控制字符。'
      );
    if (existing?.name === name && sameMediaCatalogFilter(existing.filter, filter))
      return { ok: true, catalog };
    const collection = { id, name, filter };
    const collections = existing
      ? catalog.collections.map((value) => (value.id === id ? collection : value))
      : [...catalog.collections, collection];
    return { ok: true, catalog: { ...catalog, collections } };
  }

  if (edit.type === 'deleteCollection') {
    const collections = catalog.collections.filter(({ id }) => id !== edit.id);
    return {
      ok: true,
      catalog: collections.length === catalog.collections.length ? catalog : { ...catalog, collections },
    };
  }

  const allowed = new Set(assetIds);
  const selection = new Set(edit.assetIds);
  if (!selection.size || [...selection].some((id) => !isAssetKey(id) || !allowed.has(id))) {
    return rejected('所选素材已移除，请重新选择。');
  }
  if (
    edit.type === 'moveAssets' &&
    edit.binId !== null &&
    !catalog.bins.some(({ id }) => id === edit.binId)
  ) {
    return rejected('目标素材箱已移除。');
  }
  const tag =
    edit.type === 'addTag' || edit.type === 'removeTag'
      ? catalogText(edit.tag, MEDIA_CATALOG_LIMITS.tag)
      : undefined;
  if ((edit.type === 'addTag' || edit.type === 'removeTag') && !tag) {
    return rejected('标签应为 1 至 32 字，避免路径分隔符和控制字符。');
  }
  let entries: MediaCatalog['entries'] | undefined;
  const key = tag && mediaTagKey(tag);
  for (const id of selection) {
    const previous = getMediaCatalogEntry(catalog, id) ?? { binId: null, tags: [], favorite: false };
    let next: MediaCatalogEntry;
    if (edit.type === 'moveAssets') {
      if (previous.binId === edit.binId) continue;
      next = { ...previous, binId: edit.binId };
    } else if (edit.type === 'setFavorite') {
      if (previous.favorite === edit.favorite) continue;
      next = { ...previous, favorite: edit.favorite };
    } else if (edit.type === 'addTag' && tag) {
      if (previous.tags.some((value) => mediaTagKey(value) === key)) continue;
      if (previous.tags.length >= MEDIA_CATALOG_LIMITS.tagsPerAsset)
        return rejected('每项素材最多添加 16 个标签。');
      next = { ...previous, tags: [...previous.tags, tag] };
    } else {
      const tags = previous.tags.filter((value) => mediaTagKey(value) !== key);
      if (tags.length === previous.tags.length) continue;
      next = { ...previous, tags };
    }
    entries ??= { ...catalog.entries };
    if (hasEntry(next)) entries[id] = next;
    else delete entries[id];
  }
  if (entries && Object.keys(entries).length > MEDIA_CATALOG_LIMITS.entries)
    return rejected('素材组织记录已达 1024 条。');
  return { ok: true, catalog: entries ? { ...catalog, entries } : catalog };
}

export function sameMediaCatalogFilter(left: MediaCatalogFilter, right: MediaCatalogFilter): boolean {
  return (
    left.query.trim() === right.query.trim() &&
    left.kind === right.kind &&
    left.status === right.status &&
    left.onTimeline === right.onTimeline &&
    left.binId === right.binId &&
    mediaTagKey(left.tag) === mediaTagKey(right.tag) &&
    left.favorite === right.favorite
  );
}
