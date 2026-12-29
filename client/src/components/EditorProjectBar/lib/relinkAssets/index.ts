// 按存档中的素材标识核对目录重连回执，仅替换仍离线且摘要相同的引用。
import { timelineLimits } from '@/domain/timeline';
import type { LocalAsset } from '@/native';
import { matchesSource, type SmartEditSource } from '@/smartEditResult';

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isProjectAsset(file: unknown): file is LocalAsset {
  return (
    record(file) &&
    typeof file.asset_id === 'string' &&
    !!file.asset_id &&
    typeof file.name === 'string' &&
    typeof file.path === 'string' &&
    (file.kind === 'image' || file.kind === 'video' || file.kind === 'audio') &&
    (file.missing === undefined || typeof file.missing === 'boolean') &&
    (file.missing ? !file.path : !!file.path.trim()) &&
    (file.sha256 === undefined || (typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256))) &&
    (file.duration === undefined ||
      (typeof file.duration === 'number' &&
        Number.isFinite(file.duration) &&
        file.duration > 0 &&
        file.duration <= timelineLimits.assetSeconds)) &&
    (file.has_audio === undefined || typeof file.has_audio === 'boolean')
  );
}

export function readRelinkReport(
  value: unknown,
  assets: Record<string, LocalAsset>,
  source?: SmartEditSource
) {
  const invalid = Error('重连结果与离线素材不一致，当前工程未更改。请重新核对素材。');
  if (!record(value) || !record(value.assets)) throw invalid;
  const matched = new Map<string, LocalAsset>();
  const seen = new Set<string>();
  function offline(slot: unknown) {
    if (typeof slot !== 'string' || !Object.hasOwn(assets, slot) || seen.has(slot)) throw invalid;
    const file = assets[slot];
    if (!file.missing || !file.asset_id) throw invalid;
    seen.add(slot);
    return file.asset_id;
  }
  for (const [slot, file] of Object.entries(value.assets)) {
    const id = offline(slot);
    if (
      !isProjectAsset(file) ||
      file.asset_id !== id ||
      file.kind !== assets[slot].kind ||
      file.missing !== false ||
      !file.sha256 ||
      !id.startsWith(file.sha256 + '.')
    )
      throw invalid;
    const previous = matched.get(id);
    if (
      previous &&
      (previous.path !== file.path ||
        previous.duration !== file.duration ||
        previous.has_audio !== file.has_audio)
    )
      throw invalid;
    matched.set(id, {
      ...assets[slot],
      path: file.path,
      missing: false,
      sha256: file.sha256,
      duration: file.duration ?? assets[slot].duration,
      has_audio: file.has_audio ?? assets[slot].has_audio,
    });
  }
  const classified = new Set(matched.keys());
  function count(slots: unknown) {
    if (!Array.isArray(slots)) throw invalid;
    const ids = new Set(slots.map(offline));
    for (const id of ids) {
      if (classified.has(id)) throw invalid;
      classified.add(id);
    }
    return ids.size;
  }
  const missing = count(value.missing_slots);
  const ambiguous = count(value.ambiguous_slots);
  const failed = count(value.invalid_slots);
  const next = { ...assets };
  // 旧工程的主轨绑定可能在打开时生成新槽位。同一素材的不同显示名和在线引用均保留。
  for (const [slot, original] of Object.entries(assets)) {
    if (!original.missing || !original.asset_id) continue;
    const linked = matched.get(original.asset_id);
    if (!linked) continue;
    const expected = source?.assets[slot];
    if (
      original.kind !== linked.kind ||
      (original.sha256 && original.sha256 !== linked.sha256) ||
      (expected && !matchesSource(linked, expected))
    )
      throw invalid;
    next[slot] = { ...linked, name: original.name };
  }
  return { assets: next, found: matched.size, missing, ambiguous, failed };
}
