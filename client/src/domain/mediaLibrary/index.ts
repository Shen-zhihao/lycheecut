// 素材库领域模型。项目素材、对话附件和外部生成结果保持独立来源。
export type MediaKind = 'video' | 'audio' | 'image';
export type MediaSource = 'project' | 'attachment' | 'generated';
export type MediaStatus = 'ready' | 'processing' | 'missing' | 'attached' | 'imported' | 'cancelled';

export type MediaReference = { id: string; name: string; kind?: MediaKind };
export type MediaAttachment = MediaReference & { status: 'attached' | 'imported' | 'cancelled'; assetId?: string };
export type MediaGeneratedOutput = MediaReference & { status: 'ready' | 'processing' | 'missing'; assetId?: string };
export type MediaLibraryAsset = Omit<MediaReference, 'id'> & { path?: string; duration?: number; missing?: boolean; asset_id?: string };
export type MediaLibraryItem = MediaReference & {
  source: MediaSource;
  status: MediaStatus;
  onTimeline: boolean;
  usageCount: number;
  assetId?: string;
  path?: string;
  duration?: number;
};

export type MediaLibraryFilter = {
  query: string;
  kind: MediaKind | 'all';
  status: MediaStatus | 'all';
  onTimeline: 'all' | 'yes' | 'no';
};

export function normalizeMediaLibrary(
  assets: Record<string, MediaLibraryAsset>,
  timeline: { clips?: { asset: string }[] } | undefined,
  attachments: MediaAttachment[],
  generated: MediaGeneratedOutput[],
): MediaLibraryItem[] {
  const usage = new Map<string, number>();
  for (const clip of timeline?.clips ?? []) usage.set(clip.asset, (usage.get(clip.asset) ?? 0) + 1);
  const projectItems = Object.entries(assets).map(([slot, asset]) => ({
    id: slot,
    name: asset.name,
    kind: asset.kind,
    source: 'project' as const,
    status: asset.missing ? 'missing' as const : 'ready' as const,
    onTimeline: (usage.get(slot) ?? 0) > 0,
    usageCount: usage.get(slot) ?? 0,
    assetId: asset.asset_id,
    path: asset.path,
    duration: asset.duration,
  }));
  const attachmentItems = attachments.map((item) => ({
    ...item,
    source: 'attachment' as const,
    status: item.status,
    onTimeline: false,
    usageCount: 0,
    assetId: item.assetId,
  }));
  const generatedItems = generated.map((item) => ({
    ...item,
    source: 'generated' as const,
    status: item.status,
    onTimeline: false,
    usageCount: 0,
    assetId: item.assetId,
  }));
  return [...projectItems, ...attachmentItems, ...generatedItems];
}

export function filterMediaLibrary(items: MediaLibraryItem[], filter: MediaLibraryFilter) {
  const query = filter.query.trim().toLocaleLowerCase();
  return items.filter((item) =>
    (!query || item.name.toLocaleLowerCase().includes(query)) &&
    (filter.kind === 'all' || item.kind === filter.kind) &&
    (filter.status === 'all' || item.status === filter.status) &&
    (filter.onTimeline === 'all' || filter.onTimeline === 'yes' && item.onTimeline || filter.onTimeline === 'no' && !item.onTimeline)
  );
}

export function mergeMediaReferences(existing: MediaReference[], incoming: MediaReference[]) {
  const seen = new Set(existing.map((item) => item.id));
  return [...existing, ...incoming.filter((item) => !seen.has(item.id) && (seen.add(item.id), true))];
}

export function confirmMediaImport(attachment: MediaAttachment, assetId: string): MediaAttachment {
  if (!assetId.trim()) throw Error('素材入库标识不能为空。');
  return { ...attachment, status: 'imported', assetId };
}

export function cancelMediaAttachment(attachment: MediaAttachment): MediaAttachment {
  return { ...attachment, status: 'cancelled' };
}
