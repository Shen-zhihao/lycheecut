// 工程读取和渲染共用的混音取值约束。没有混音参数的旧工程继续使用原有默认值。
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const range = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const optional = (value, min, max) => value === undefined || range(value, min, max);

export function validMixChannel(channel) {
  if (!object(channel)) return false;
  const { gainDb, pan, compressor, limiterDb, deEss, reverb, muted, bypass } = channel;
  return (
    optional(gainDb, -60, 12) &&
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
