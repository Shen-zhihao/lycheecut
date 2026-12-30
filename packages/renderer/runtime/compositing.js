// 编辑器和渲染器使用相同的颜色、混合及输入透明度约束。
export const blendModes = Object.freeze([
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
]);
const optionalRange = (value, minimum) =>
  value === undefined || (Number.isFinite(value) && value >= minimum && value <= 100);
export function validLayerBindings(timeline) {
  for (const items of [timeline.clips, timeline.tracks, timeline.adjustments]) {
    if (items === undefined) continue;
    if (
      !Array.isArray(items) ||
      items.some(
        (item) =>
          !item ||
          typeof item !== 'object' ||
          Object.hasOwn(item, 'parentId') ||
          Object.hasOwn(item, 'parentAnchor')
      )
    )
      return false;
  }
  return !timeline.adjustments?.some((layer) => !validCompositing(layer.effects));
}
export function validCompositing(effects) {
  if (effects === undefined) return true;
  if (!effects || typeof effects !== 'object' || Array.isArray(effects)) return false;
  const { chroma, similarity, chromaSoftness, spillSuppression, invertKey, alphaMode, blend } = effects;
  return (
    (chroma === undefined || (typeof chroma === 'string' && /^#[0-9a-f]{6}$/i.test(chroma))) &&
    optionalRange(similarity, 1) &&
    optionalRange(chromaSoftness, 0) &&
    optionalRange(spillSuppression, 0) &&
    (invertKey === undefined || typeof invertKey === 'boolean') &&
    (alphaMode === undefined || ['straight', 'premultiplied', 'opaque'].includes(alphaMode)) &&
    (blend === undefined || blendModes.includes(blend))
  );
}
