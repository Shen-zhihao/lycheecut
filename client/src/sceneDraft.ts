import type { Scene } from './sceneTypes';

/** Create an empty editable scene; never invent content or exceed the source. */
export function newScene(type: string, scenes: Scene[], intro: number, duration?: number): Scene {
  const limit = Math.floor(Math.min(duration ?? 600, 600) * 10) / 10;
  const boundary = Math.max(intro + 0.7, ...scenes.map(scene => scene.end));
  const start = Math.ceil(Number((boundary * 10).toFixed(8))) / 10;
  if (!Number.isFinite(start) || !Number.isFinite(limit) || start >= limit)
    throw Error(scenes.length ? '视频剩余时间不足，请先缩短已有场景，再添加场景。' : '开场已占满视频，请在“开场与全局”中缩短开场时间。');
  return { type, start, end: Math.min(Number((start + 5).toFixed(1)), limit) };
}
