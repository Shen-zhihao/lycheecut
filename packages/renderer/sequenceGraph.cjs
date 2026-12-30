// 校验任务携带的平铺子序列，按依赖顺序计算每条时间线的可用输出帧。
const { timelineFps, MAX_TIMELINE_SECONDS } = require('./clipClock.cjs');
const { normalizeEditing } = require('./runtime/editing.js');
const { createTimeMap } = require('./runtime/automation.js');
const { sequenceLayers } = require('./runtime/timelineBounds.js');

const record = (value) =>
  value !== null &&
  typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const identifier = (value) =>
  typeof value === 'string' &&
  /^[a-zA-Z0-9_-]{1,64}$/.test(value) &&
  !['constructor', 'prototype', '__proto__'].includes(value);
const fields = (value, allowed) => record(value) && Object.keys(value).every((key) => allowed.includes(key));
const instanceFields = [
  'id',
  'sourceId',
  'start',
  'in',
  'duration',
  'muted',
  'disabled',
  'volumeDb',
  'transparent',
];
const timelineFields = [
  'version',
  'fps',
  'width',
  'height',
  'tracks',
  'clips',
  'graphics',
  'master',
  'adjustments',
  'markers',
  'inFrame',
  'outFrame',
  'nested',
  'transcriptSource',
  'inactiveMode',
  'originals',
];
const editingFields = [
  'automation',
  'captions',
  'caption_tracks',
  'caption_style',
  'caption_primary_enabled',
];

// 文字作为正文交给已有排版器。素材槽、图层和效果中均不接受任务配置或文件定位字段。
function checkSnapshot(value, depth = 0) {
  if (value === null || typeof value !== 'object') return;
  if (depth > 16 || (!Array.isArray(value) && !record(value))) throw Error('子序列快照格式无效。');
  if (Array.isArray(value)) {
    for (const item of value) checkSnapshot(item, depth + 1);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    const motion =
      key === 'motionPath' &&
      Array.isArray(item) &&
      item.length > 0 &&
      item.length <= 32 &&
      item.every(
        (point) =>
          fields(point, ['frame', 'x', 'y']) &&
          Number.isSafeInteger(point.frame) &&
          Number.isFinite(point.x) &&
          Number.isFinite(point.y)
      );
    if (
      !motion &&
      /^(?:__proto__|prototype|constructor|job|assets|asset_?id|output|delivery|sequenceSources|work|workDir|resume_from|env|args|command|file|filename)$|(?:paths?|url|uri|directory)$/i.test(
        key
      )
    )
      throw Error('子序列不能指定任务、素材表或文件路径。');
    checkSnapshot(item, depth + 1);
  }
}

function readSource(source, fps) {
  if (
    !fields(source, ['timeline', 'editing', 'subtitles']) ||
    !fields(source.timeline, timelineFields) ||
    !fields(source.editing, editingFields) ||
    typeof source.subtitles !== 'boolean'
  )
    throw Error('子序列快照必须只包含时间线、编辑配置和字幕开关。');
  checkSnapshot(source);
  if (source.timeline.fps !== fps) throw Error('嵌套时间线的帧率必须一致。');
  if (source.editing.caption_style !== undefined && !record(source.editing.caption_style))
    throw Error('子序列字幕样式无效。');
  return {
    timeline: source.timeline,
    editing: normalizeEditing(source.editing),
    subtitles: source.subtitles,
  };
}

function checkSwitches(timeline) {
  const boolean = (value) => value === undefined || typeof value === 'boolean';
  const effects = (value) => record(value) && [value.disabled, value.reverse, value.voice].every(boolean);
  if (
    timeline.tracks.some((track) => !boolean(track.hidden) || !boolean(track.solo)) ||
    timeline.clips.some((clip) => clip.effects !== undefined && !effects(clip.effects)) ||
    (timeline.adjustments !== undefined &&
      (!Array.isArray(timeline.adjustments) ||
        timeline.adjustments.some(
          (layer) => !record(layer) || !boolean(layer.disabled) || !effects(layer.effects)
        )))
  )
    throw Error('嵌套时间线的轨道开关或效果配置无效。');
}

function mediaSlots(timeline) {
  if (
    !Array.isArray(timeline?.clips) ||
    (timeline.graphics !== undefined && !Array.isArray(timeline.graphics))
  )
    throw Error('子序列素材列表无效。');
  const slots = new Set(timeline.clips.map((clip) => clip?.asset));
  for (const graphic of timeline.graphics ?? []) if (graphic?.kind === 'image') slots.add(graphic.asset);
  return slots;
}

function planSequences(root, assets, validateBase) {
  const fps = timelineFps(root);
  const sources = root.sequenceSources;
  if (!record(sources) || !root.nested?.length || root.fps === undefined)
    throw Error('嵌套时间线缺少帧率、引用或子序列快照。');
  const visiting = new Set();
  const order = new Map();
  function visit(timeline, depth) {
    const { nested = [] } = timeline;
    if (!Array.isArray(nested) || nested.length > 64) throw Error('每条时间线最多允许 64 个嵌套实例。');
    const ids = new Set();
    let height = 0;
    let sourceTotal = validateBase(timeline, assets, nested.length);
    checkSwitches(timeline);
    for (const instance of nested) {
      if (
        !fields(instance, instanceFields) ||
        !identifier(instance.id) ||
        ids.has(instance.id) ||
        !identifier(instance.sourceId)
      )
        throw Error('嵌套实例标识或字段无效。');
      const { id, sourceId, start, in: from, duration, muted, disabled, volumeDb = 0 } = instance;
      ids.add(id);
      if (
        ![start, from, duration].every(Number.isSafeInteger) ||
        start < 0 ||
        from < 0 ||
        duration < 1 ||
        Math.max(start, from) + duration > MAX_TIMELINE_SECONDS * fps ||
        !Number.isFinite(volumeDb) ||
        volumeDb < -60 ||
        volumeDb > 12 ||
        [muted, disabled, instance.transparent].some(
          (flag) => flag !== undefined && typeof flag !== 'boolean'
        )
      )
        throw Error('嵌套实例的时间、音量或启用状态无效。');
      if (!Object.hasOwn(sources, sourceId)) throw Error('找不到引用的子序列。');
      if (visiting.has(sourceId)) throw Error('嵌套时间线存在循环引用。');
      if (depth >= 4) throw Error('子序列最多嵌套 4 层。');
      if (!order.has(sourceId)) {
        const source = readSource(sources[sourceId], fps);
        visiting.add(sourceId);
        const plan = visit(source.timeline, depth + 1);
        visiting.delete(sourceId);
        const map = createTimeMap(source.editing.automation, plan.sourceTotal / fps, fps);
        order.set(sourceId, { ...source, ...plan, total: Math.max(1, Math.round(map.duration * fps)) });
      }
      const child = order.get(sourceId);
      // 共享节点先在较浅的路径访问时，仍须把它的整个子树计入后续路径。
      height = Math.max(height, 1 + child.height);
      if (depth + height > 4) throw Error('子序列最多嵌套 4 层。');
      if (from + duration > child.total) throw Error('子序列引用范围超过变速后的可用时长。');
      sourceTotal = Math.max(sourceTotal, start + duration);
    }
    return { sourceTotal, height, layers: sequenceLayers(nested, timeline.tracks.length) };
  }
  const { sourceTotal, layers } = visit(root, 0);
  if (order.size !== Object.keys(sources).length) throw Error('任务包含未引用的子序列快照。');
  return { sourceTotal, sequences: { order, layers } };
}
module.exports = { planSequences, mediaSlots };
