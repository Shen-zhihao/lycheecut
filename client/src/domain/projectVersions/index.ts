// 工程版本领域模型。版本内容仍由工程副本保存，本模块只管理可恢复的索引和差异摘要。
export type ProjectVersionRecord = {
  id: string;
  sourceProjectId: string;
  revision: string;
  name: string;
  note: string;
  createdAt: number;
};

type DraftLike = {
  timeline?: { clips?: { id: string; asset: string; start: number; duration: number }[] } | null;
  editing?: { captions?: { id: string; text: string }[] } | null;
  assets?: Record<string, unknown>;
  paramsText?: string;
  subtitles?: boolean;
};

export function createVersionRecord(input: ProjectVersionRecord): ProjectVersionRecord {
  return {
    id: input.id,
    sourceProjectId: input.sourceProjectId,
    revision: input.revision,
    name: input.name.trim().slice(0, 120) || '未命名版本',
    note: input.note.trim().slice(0, 240),
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : Date.now(),
  };
}

export function sortVersionRecords(records: ProjectVersionRecord[]) {
  return [...records].sort((left, right) => right.createdAt - left.createdAt);
}

function validRecord(value: unknown): value is ProjectVersionRecord {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string' && typeof item.sourceProjectId === 'string' && typeof item.revision === 'string' &&
    typeof item.name === 'string' && typeof item.note === 'string' && typeof item.createdAt === 'number';
}

export function readVersionIndex(raw: string | null) {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter(validRecord).map(createVersionRecord) : [];
  } catch {
    return [];
  }
}

export function compareVersionDrafts(before: DraftLike, after: DraftLike) {
  const beforeClips = new Map((before.timeline?.clips ?? []).map((clip) => [clip.id, JSON.stringify(clip)]));
  const afterClips = new Map((after.timeline?.clips ?? []).map((clip) => [clip.id, JSON.stringify(clip)]));
  const addedClips = [...afterClips.keys()].filter((id) => !beforeClips.has(id)).length;
  const removedClips = [...beforeClips.keys()].filter((id) => !afterClips.has(id)).length;
  const changedClips = [...afterClips.keys()].filter((id) => beforeClips.has(id) && beforeClips.get(id) !== afterClips.get(id)).length;
  const beforeCaptions = new Map((before.editing?.captions ?? []).map((caption) => [caption.id, caption.text]));
  const afterCaptions = new Map((after.editing?.captions ?? []).map((caption) => [caption.id, caption.text]));
  const captionChanges = [...new Set([...beforeCaptions.keys(), ...afterCaptions.keys()])].filter((id) => beforeCaptions.get(id) !== afterCaptions.get(id)).length;
  const beforeAssets = before.assets ?? {};
  const afterAssets = after.assets ?? {};
  const assetChanges = [...new Set([...Object.keys(beforeAssets), ...Object.keys(afterAssets)])].filter((id) => JSON.stringify(beforeAssets[id]) !== JSON.stringify(afterAssets[id])).length;
  const settingsChanged = Number(before.paramsText !== after.paramsText) + Number(before.subtitles !== after.subtitles);
  return { addedClips, removedClips, changedClips, captionChanges, assetChanges, settingsChanged, totalChanges: addedClips + removedClips + changedClips + captionChanges + assetChanges + settingsChanged };
}
