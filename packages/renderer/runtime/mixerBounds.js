// 工程读取和渲染共用的混音取值约束。没有混音参数的旧工程继续使用原有默认值。
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const range = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const optional = (value, min, max) => value === undefined || range(value, min, max);
export const processors = Object.freeze([
  'noiseReduction',
  'dereverb',
  'equalizer',
  'deEss',
  'compressor',
  'reverb',
]);
const only = (item, keys) => object(item) && Object.keys(item).every((key) => keys.includes(key));
function validIds(ids) {
  return (
    ids === undefined ||
    (Array.isArray(ids) &&
      ids.length <= processors.length &&
      new Set(ids).size === ids.length &&
      ids.every((id) => processors.includes(id)))
  );
}
export function orderedProcessors(channel) {
  const order = channel.processorOrder ?? [];
  return [...order, ...processors.filter((key) => !order.includes(key))];
}
function validEq(eq) {
  return (
    only(eq, ['highPassHz', 'lowPassHz', 'bands']) &&
    optional(eq.highPassHz, 20, 1000) &&
    optional(eq.lowPassHz, 1000, 20000) &&
    !(eq.highPassHz >= eq.lowPassHz) &&
    Array.isArray(eq.bands) &&
    eq.bands.length <= 6 &&
    eq.bands.every(
      (band) =>
        only(band, ['frequencyHz', 'gainDb', 'q', 'disabled']) &&
        range(band.frequencyHz, 20, 20000) &&
        range(band.gainDb, -18, 18) &&
        range(band.q, 0.1, 18) &&
        (band.disabled === undefined || typeof band.disabled === 'boolean')
    )
  );
}
function validPoints(points, fps) {
  return (
    Array.isArray(points) &&
    points.length <= 64 &&
    points.every(
      (point, i) =>
        only(point, ['frame', 'gainDb', 'pan', 'curve']) &&
        Number.isSafeInteger(point.frame) &&
        point.frame >= 0 &&
        point.frame <= 7200 * fps &&
        (!i || points[i - 1].frame < point.frame) &&
        range(point.gainDb, -60, 12) &&
        range(point.pan, -100, 100) &&
        [undefined, 'linear', 'hold'].includes(point.curve)
    )
  );
}
export function validRouting(timeline) {
  const { master, tracks, fps = 30 } = timeline;
  if (!Array.isArray(tracks) || master?.busId !== undefined) return false;
  const buses = master?.buses ?? [];
  if (master?.buses === null || !Array.isArray(buses) || buses.length > 8) return false;
  const ids = new Set();
  for (const bus of buses) {
    if (
      !only(bus, [
        'id',
        'name',
        'muted',
        'gainDb',
        'pan',
        'bypass',
        'limiterDb',
        'mixAutomation',
        'processorOrder',
        'disabledProcessors',
        ...processors,
      ]) ||
      typeof bus.id !== 'string' ||
      !/^bus_[a-zA-Z0-9_-]{1,48}$/.test(bus.id) ||
      ids.has(bus.id) ||
      typeof bus.name !== 'string' ||
      !bus.name.trim() ||
      bus.name.length > 48 ||
      /[\u0000-\u001F\u007F]/.test(bus.name) ||
      !validMixChannel(bus)
    )
      return false;
    ids.add(bus.id);
  }
  return (
    tracks.every(
      (track) =>
        object(track) &&
        track.buses === undefined &&
        !ids.has(track.id) &&
        (track.busId === undefined || ids.has(track.busId))
    ) &&
    [...tracks, ...buses, master ?? {}].every(
      (channel) => channel.mixAutomation === undefined || validPoints(channel.mixAutomation, fps)
    )
  );
}

export function validMixChannel(channel) {
  if (!object(channel)) return false;
  const { gainDb, pan, compressor, limiterDb, deEss, reverb, muted, bypass } = channel;
  return (
    optional(gainDb, -60, 12) &&
    optional(channel.noiseReduction, 0, 100) &&
    optional(channel.dereverb, 0, 100) &&
    validIds(channel.processorOrder) &&
    validIds(channel.disabledProcessors) &&
    (channel.equalizer === undefined || validEq(channel.equalizer)) &&
    optional(pan, -100, 100) &&
    optional(limiterDb, -18, 0) &&
    optional(deEss, 0, 100) &&
    optional(reverb, 0, 100) &&
    (muted === undefined || typeof muted === 'boolean') &&
    (bypass === undefined || typeof bypass === 'boolean') &&
    (compressor === undefined ||
      (object(compressor) && range(compressor.thresholdDb, -48, 0) && range(compressor.ratio, 1, 20)))
  );
}

export function validStem(clip) {
  if (!object(clip)) return false;
  if (clip.stem === undefined) return clip.stemPair === undefined;
  return (
    (clip.stem === 'voice' || clip.stem === 'background') &&
    (clip.stemPair === undefined ||
      (typeof clip.stemPair === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(clip.stemPair)))
  );
}
