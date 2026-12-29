// 时间线共用的渲染器接口位于 client/src 别名范围外，集中保留跨包引用。
export {
  createTimeMap,
  extendedOutput,
  extendedSource,
  hasAutomation,
  type TimeMap,
} from '../../../../../../packages/renderer/runtime/automation.js';
export {
  captionHighlightColor,
  normalizeCaptions,
  normalizeCaptionTracks,
  maxLanguageCaptionTracks,
  remapCaptions,
} from '../../../../../../packages/renderer/runtime/editing.js';
export { captionDisplayEnd } from '../../../../../../packages/renderer/runtime/caption-layer.js';
export { sampleKeyframes } from '../../../../../../packages/renderer/runtime/clipKeyframes.js';
export { validClipOverlaps } from '../../../../../../packages/renderer/runtime/timelineBounds.js';
