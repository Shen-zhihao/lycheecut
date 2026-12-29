// 与剪辑点菜单共用三种基础样式的本机帧数，柔和叠化单独收藏。
import { readPresets, savePreset } from '@/pages/smartEdit/components/EditPointMenu/lib/transitionPresets';
import type { TransitionPreset } from './index';

type Favorites = Partial<Record<TransitionPreset, number>>;
const prefix = 'lycheecut.transition-preset.v1.';

export function readFavorites(storage: Pick<Storage, 'getItem'>): Favorites {
  const favorites: Favorites = {};
  for (const { transition, frames } of readPresets(storage)) favorites[transition] = frames;
  const smooth = storage.getItem(prefix + 'smoothDissolve');
  if (smooth && /^[1-9]\d*$/.test(smooth) && Number(smooth) <= 108000)
    favorites.smoothDissolve = Number(smooth);
  return favorites;
}

export function updateFavorite(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  preset: TransitionPreset,
  frames?: number
) {
  if (frames === undefined) return storage.removeItem(prefix + preset);
  if (!Number.isSafeInteger(frames) || frames < 1 || frames > 108000)
    throw Error('收藏时长须为 1 至 108000 帧。');
  if (preset === 'smoothDissolve') storage.setItem(prefix + preset, String(frames));
  else savePreset(preset, frames, storage);
}
