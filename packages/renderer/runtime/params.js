/** Shared by preview startup, live parameter edits and frame export. */
import { timeSeconds } from './time-values.js';
export function coerce(def, value) {
  if (def.type === 'scenes') {
    let scenes;
    try {
      scenes = typeof value === 'string' ? JSON.parse(value) : value;
    } catch {
      throw new Error('场景 JSON 无法解析，请检查括号、引号和逗号。预览保留上一次有效结果。');
    }
    // Empty cards are a draft, not invalid video input. Keep validating every
    // supplied item so malformed edits cannot silently replace the preview.
    if (
      !Array.isArray(scenes) ||
      scenes.some(
        (scene) =>
          !scene ||
          typeof scene !== 'object' ||
          Array.isArray(scene) ||
          !Number.isFinite(scene.start) ||
          !Number.isFinite(scene.end) ||
          scene.start < 0 ||
          scene.end <= scene.start,
      )
    )
      throw new Error('场景须为 JSON 数组，每项须有有效的 start、end 秒数；尚无内容卡时可使用 []。预览保留上一次有效结果。');
    return scenes;
  }
  if (def.type === 'boolean') {
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : value;
    if (normalized === true || normalized === 1 || normalized === 'true' || normalized === '1') return true;
    if (normalized === false || normalized === 0 || normalized === 'false' || normalized === '0') return false;
    return def.default === true;
  }
  if (def.type === 'time') return timeSeconds(value);
  if (def.type === 'number') {
    const n = Number(value);
    return Number.isFinite(n) ? n : def.default;
  }
  return value;
}
