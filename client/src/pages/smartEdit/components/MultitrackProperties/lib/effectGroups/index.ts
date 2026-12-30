// 复制和重置只涉及当前组，切点、片段位置及整体旁路状态始终留在原片段。
import type { ClipEffects, TimelineClip } from '@/domain/timeline';

export const effectGroups = {
  transform: {
    label: '构图与运动',
    keys: ['fit', 'scale', 'x', 'y', 'rotation', 'opacity', 'motion', 'motionOffset', 'motionLength'],
  },
  playback: { label: '变速与倒放', keys: ['reverse', 'ramp', 'speedRamp'] },
  freeze: { label: '定格画面', keys: ['freeze'] },
  grade: {
    label: '调色与 LUT',
    keys: [
      'colorGrade',
      'look',
      'lut',
      'intensity',
      'exposure',
      'contrast',
      'saturation',
      'temperature',
      'tint',
      'shadows',
      'midtones',
      'highlights',
    ],
  },
  texture: { label: '颗粒与混合', keys: ['grain', 'blend', 'alphaMode'] },
  mask: { label: '遮罩与阴影', keys: ['mask', 'feather', 'shadow', 'regionMask'] },
  chroma: {
    label: '绿幕抠像',
    keys: ['chroma', 'similarity', 'chromaSoftness', 'spillSuppression', 'invertKey'],
  },
  audioFade: { label: '声音淡变', keys: ['audioIn', 'audioOut', 'audioCurve'] },
  equalizer: { label: '三段均衡', keys: ['bass', 'mid', 'treble'] },
  voice: { label: '对白与配乐', keys: ['denoise', 'voice', 'duck'] },
} as const satisfies Record<string, { label: string; keys: readonly (keyof ClipEffects)[] }>;

export type EffectGroup = keyof typeof effectGroups;
export type EffectCopy = { group: EffectGroup; values: ClipEffects };

export function mergeEffects(current: ClipEffects | undefined, changes: ClipEffects) {
  const next = { ...current, ...changes };
  for (const key of Object.keys(changes) as (keyof ClipEffects)[]) {
    if (next[key] === undefined) delete next[key];
  }
  // 旧工程关闭抠像后可能仍带有相似度，不能让这些值随其他属性再次写入。
  if (!next.chroma) {
    for (const key of effectGroups.chroma.keys) delete next[key];
  }
  return Object.keys(next).length ? next : undefined;
}

// 空字段也参与覆盖，防止目标的旧 LUT、定格帧或独立淡变残留。
export function groupValues(group: EffectGroup, effects: ClipEffects = {}): ClipEffects {
  const source = group === 'chroma' && !effects.chroma ? undefined : effects;
  return Object.fromEntries(effectGroups[group].keys.map((key) => [key, source?.[key]]));
}

export function pasteProblem(clip: TimelineClip, copy: EffectCopy) {
  const { values, group } = copy;
  if (group === 'mask' && values.regionMask?.keyframes?.some((key) => key.frame >= clip.duration))
    return '蒙版关键帧超出当前片段，请先延长片段。';
  if (group === 'freeze' && values.freeze !== undefined && values.freeze >= clip.duration) {
    return '定格帧超出当前片段，请先延长片段。';
  }
  if (
    group === 'audioFade' &&
    (values.audioIn ?? clip.fade_in) + (values.audioOut ?? clip.fade_out) > clip.duration
  ) {
    return '声音淡入和淡出之和超过当前片段时长。';
  }
  return '';
}
