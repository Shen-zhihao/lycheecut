// 48 kHz 双声道，每 1600 个采样对应一帧。左右声道独立求能量，避免反相抵消。
const bytesPerFrame = 1600 * 4;
function stereoLevel(audio, offset, samples = 1600) {
  let left = 0,
    right = 0;
  for (let cursor = offset; cursor < offset + samples * 4; cursor += 4) {
    left += audio.readInt16LE(cursor) ** 2;
    right += audio.readInt16LE(cursor + 2) ** 2;
  }
  return Math.sqrt(Math.max(left, right) / samples) / 32768;
}
// 按主轨自身的底噪和语音电平收窄静音判定。下限保留原有的 0.003，
// 上限不高于 0.008，避免把真实配乐、环境声或语音尾音当成静音。
function quietThreshold(levels) {
  const values = [];
  for (const value of levels) if (Number.isFinite(value)) values.push(value);
  if (!values.length) return 0.003;
  values.sort((left, right) => left - right);
  const at = (ratio) => values[Math.min(values.length - 1, Math.floor((values.length - 1) * ratio))];
  const floor = at(0.1);
  const speech = at(0.8);
  return Math.max(0.003, Math.min(0.008, floor * 1.8, speech * 0.08));
}
module.exports = { bytesPerFrame, stereoLevel, quietThreshold };
