// 混合选项沿用剪辑核心的顺序与取值，检查器只维护显示名称和幕色预设。
import { blendModes, type ClipEffects } from '@/domain/timeline';

const blendLabels = {
  normal: '正常',
  screen: '滤色',
  multiply: '正片叠底',
  overlay: '叠加',
  darken: '变暗',
  lighten: '变亮',
  addition: '相加',
  difference: '差值',
  softlight: '柔光',
  hardlight: '强光',
  exclusion: '排除',
} satisfies Record<NonNullable<ClipEffects['blend']>, string>;

export const blendOptions = blendModes.map((mode) => [mode, blendLabels[mode]] as const);
export const alphaOptions = [
  ['straight', '直通（未预乘）'],
  ['premultiplied', '预乘'],
  ['opaque', '忽略原始透明度'],
] as const satisfies readonly (readonly [NonNullable<ClipEffects['alphaMode']>, string])[];

export const greenScreen = '#00FF00';
export const chromaPresets = [
  [greenScreen, '绿幕'],
  ['#0000FF', '蓝幕'],
] as const;
