// 时间线合成允许的混合模式和存档字段。
export const blendModes: readonly [
  'normal',
  'screen',
  'multiply',
  'overlay',
  'darken',
  'lighten',
  'addition',
  'difference',
  'softlight',
  'hardlight',
  'exclusion',
];
export function validCompositing(effects: unknown): boolean;
export function validLayerBindings(timeline: object): boolean;
