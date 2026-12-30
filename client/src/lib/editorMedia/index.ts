// 剪辑工程的素材校验、素材库去重与槽位绑定。
import type { LocalAsset } from '@/native';
import type { TimelineBook } from '@/domain/timelineBook';
import { checkedMediaDuration } from '../../../../packages/renderer/runtime/mediaDuration.js';
import type { TemplateSelection } from '@/templates';
import type { MultitrackTimeline } from '../../../../packages/editor-core/src/multitrack.ts';
import { planTrackAppend, timelineAssetSlot } from '../../../../packages/editor-core/src/timeline.ts';

export type ImportedOutput = LocalAsset & { video_duration?: number };
// 成片导入按视频轨时长裁齐；缺少视频轨时长时才沿用容器时长。
export function importedAsset(file: ImportedOutput): LocalAsset & { duration: number } {
  if (file?.kind !== 'video') throw Error('成片缺少视频轨道，请重新选择。');
  const { video_duration, ...asset } = file;
  return { ...asset, duration: checkedMediaDuration(asset.duration, video_duration, file.kind) };
}
export const mediaKey = (asset: LocalAsset) => asset.asset_id || asset.sha256 || asset.path;
export const libraryAssets = (assets: Record<string, LocalAsset>) => [
  ...new Map(Object.values(assets).map((a) => [mediaKey(a), a])).values(),
];
export function keepLibraryName(assets: Record<string, LocalAsset>, file: LocalAsset) {
  const key = mediaKey(file);
  const existing = Object.values(assets).find((asset) => mediaKey(asset) === key);
  return existing && existing.name !== file.name ? { ...file, name: existing.name } : file;
}

export const accepts = (kind: string, asset: LocalAsset) =>
  kind === 'media' ? asset.kind !== 'audio' : kind === asset.kind;

// Reserved library entries keep unbound media in the existing, path-free project format.
export function retainMedia(assets: Record<string, LocalAsset>, timeline?: MultitrackTimeline) {
  const next = { ...assets };
  const names = new Map<string, string>();
  // 重新关联和模板切换时，已经入库的显示名优先于新选文件的名称。
  for (const [slot, asset] of Object.entries(assets)) {
    if (slot.startsWith('lib_') && !names.has(mediaKey(asset))) names.set(mediaKey(asset), asset.name);
  }
  for (const [slot, asset] of Object.entries(assets)) {
    const name = names.get(mediaKey(asset));
    if (name && name !== asset.name) next[slot] = { ...asset, name };
  }
  for (const asset of libraryAssets(next)) {
    if (Object.entries(next).some(([key, a]) => key.startsWith('lib_') && mediaKey(a) === mediaKey(asset)))
      continue;
    let index = 1;
    while (timeline?.clips.some((clip) => clip.asset === 'lib_' + index) || next[`lib_${index}`]) index++;
    if (Object.keys(next).length >= 1024) throw Error(slotLimit);
    next['lib_' + index] = asset;
  }
  return next;
}

const slotLimit = '工程素材位置已满，请保存后新建工程或打开其他工程。';

function reserveLibrarySlot(
  assets: Record<string, LocalAsset>,
  file: LocalAsset,
  timeline?: MultitrackTimeline
) {
  if (Object.keys(assets).length >= 1024) throw Error(slotLimit);
  let index = 1;
  while (assets['lib_' + index] || timeline?.clips.some((clip) => clip.asset === 'lib_' + index)) index++;
  return { ...assets, ['lib_' + index]: file };
}

export function relinkLibraryAsset(
  assets: Record<string, LocalAsset>,
  slot: string,
  file: LocalAsset,
  timeline?: MultitrackTimeline,
  book?: TimelineBook
) {
  const previous = assets[slot];
  const usesSourceFrames = (source?: MultitrackTimeline) =>
    source?.clips.some((clip) => clip.asset === slot && (clip.effects?.subjectMask || clip.effects?.reframe));
  if (
    (!previous || mediaKey(previous) !== mediaKey(file)) &&
    (usesSourceFrames(timeline) || book?.tabs.some((tab) => usesSourceFrames(tab.draft?.timeline)))
  )
    throw Error('请在引用这份素材的时间线移除主体蒙版和智能构图，再关联不同的素材。');
  const chosen = keepLibraryName(assets, file);
  let next = { ...assets, [slot]: chosen };
  for (const [key, item] of Object.entries(assets)) {
    if (item.missing && mediaKey(item) === mediaKey(chosen)) next[key] = chosen;
  }
  if (previous && !Object.values(next).some((item) => mediaKey(item) === mediaKey(previous))) {
    next = reserveLibrarySlot(next, previous, timeline);
  }
  if (
    !Object.entries(next).some(([key, item]) => key.startsWith('lib_') && mediaKey(item) === mediaKey(chosen))
  ) {
    next = reserveLibrarySlot(next, chosen, timeline);
  }
  if (Object.keys(next).length > 1024 || libraryAssets(next).length > 1024) throw Error(slotLimit);
  return next;
}

export function appendTrackAsset(assets: Record<string, LocalAsset>, asset: LocalAsset) {
  const file = keepLibraryName(assets, asset);
  const match = Object.entries(assets).filter(([, item]) => mediaKey(item) === mediaKey(file));
  const slot =
    match.find(([key]) => key.startsWith('asset_'))?.[0] ||
    (Object.keys(assets).length >= 1024 && match.find(([key]) => key.startsWith('lib_'))?.[0]) ||
    timelineAssetSlot();
  const next = { ...assets, [slot]: file };
  if (Object.keys(next).length > 1024) throw Error(slotLimit);
  return { slot, assets: next };
}

export function appendImportedMedia(
  timeline: MultitrackTimeline,
  currentAssets: Record<string, LocalAsset>,
  files: LocalAsset[],
  autoAppend = true
) {
  let assets = currentAssets,
    nextTimeline = timeline;
  let notice = '',
    accepted = 0,
    appended = 0;
  const failures: { file: string; message: string }[] = [];
  for (const selected of files) {
    const file = keepLibraryName(assets, selected);
    const key = mediaKey(file);
    const existing = Object.entries(assets).filter(([, item]) => mediaKey(item) === key);
    if (!existing.length && libraryAssets(assets).length >= 1024) {
      failures.push({ file: file.name, message: '工程素材库最多保留 1024 个素材。' });
      continue;
    }
    const restoring = existing.some(([, item]) => item.missing);
    if (!existing.length) {
      if (Object.keys(assets).length >= 1024) {
        failures.push({ file: file.name, message: slotLimit });
        continue;
      }
      assets = reserveLibrarySlot(assets, file, timeline);
    } else if (restoring) {
      assets = { ...assets };
      for (const [slot, asset] of existing) if (asset.missing) assets[slot] = file;
    }
    accepted++;
    if (restoring || !autoAppend) {
      notice = restoring
        ? '已重新关联缺失素材，原片段的位置保持不变。'
        : '素材已加入工程素材库，可随时手动加入轨道。';
      continue;
    }
    try {
      const { track, start, duration } = planTrackAppend(nextTimeline, file);
      const binding = appendTrackAsset(assets, file);
      const clip = {
        id: crypto.randomUUID(),
        asset: binding.slot,
        track: track.id,
        start,
        in: 0,
        duration,
        volume_db: 0,
        fade_in: 0,
        fade_out: 0,
      };
      assets = binding.assets;
      nextTimeline = { ...nextTimeline, clips: [...nextTimeline.clips, clip] };
      appended++;
      notice = `素材已加入「${track.name}」末尾，可撤销。`;
    } catch (error) {
      failures.push({
        file: file.name,
        message: `已保留在素材库，未加入时间线。${error instanceof Error ? error.message : '请检查轨道和片段数量。'}`,
      });
    }
  }
  const summary = `已导入 ${accepted} 个素材，${appended} 个加入轨道。`;
  return {
    assets,
    timeline: nextTimeline,
    accepted,
    appended,
    failures,
    summary,
    notice: failures.length ? '' : accepted > 1 ? summary : notice,
  };
}
export function switchTemplateMedia(
  assets: Record<string, LocalAsset>,
  previous: TemplateSelection,
  next: TemplateSelection,
  timeline?: MultitrackTimeline
) {
  const result = retainMedia(assets, timeline);
  // Only known semantic matches are carried across. Never fill other camera slots with the main video.
  for (const slot of previous.manifest.slots) delete result[slot.id];
  for (const slot of next.manifest.slots) {
    const old = previous.manifest.slots.find((s) => s.id === slot.id);
    const asset = assets[slot.id];
    if (
      asset &&
      accepts(slot.kind, asset) &&
      (slot.id === 'main' || (old?.label === slot.label && old.kind === slot.kind))
    )
      result[slot.id] = asset;
  }
  // The primary video remains available after a temporary visit to an animation-only template.
  if (assets.main?.kind === 'video') result.source_main = assets.main;
  const main = next.manifest.slots.find((s) => s.id === 'main');
  if (main && !result.main && result.source_main && accepts(main.kind, result.source_main))
    result.main = result.source_main;
  return result;
}
