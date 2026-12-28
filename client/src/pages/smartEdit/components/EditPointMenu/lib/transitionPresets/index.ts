// 每种画面转场只在本机保存帧数，不携带工程、片段或移动方式。
import type { ClipEffects } from '@/domain/timeline';

type Transition = NonNullable<ClipEffects['transition']>;
export const transitionOptions = [
  ['dissolve', '叠化'],
  ['black', '过黑'],
  ['wipe', '擦除'],
] as const satisfies readonly (readonly [Transition, string])[];

const prefix = 'lycheecut.transition-preset.v1.';

export function readPresets(storage: Pick<Storage, 'getItem'>) {
  return transitionOptions.flatMap(([transition]) => {
    const stored = storage.getItem(prefix + transition);
    if (!stored || !/^[1-9]\d*$/.test(stored)) return [];
    const frames = Number(stored);
    return frames <= 108000 ? [{ transition, frames }] : [];
  });
}

export function savePreset(transition: Transition, frames: number, storage: Pick<Storage, 'setItem'>) {
  storage.setItem(prefix + transition, String(frames));
}
