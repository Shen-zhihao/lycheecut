// 按原节目帧统一收拢图文和附加语言轨。桌面、AI 和无界面候选共用同一时间映射。
import { bindGraphic, motionAt } from './graphics.js';
export function frameAfterCuts(frame, ordered) {
  let remaining = frame;
  for (const range of ordered) {
    if (frame <= range.start) break;
    remaining -= Math.min(frame, range.end) - range.start;
  }
  return remaining;
}

// 标记指向可见帧，节目出点可以位于片尾的后一帧。各入口在所有轨道完成剪切后再映射一次。
export function shiftProgramPoints(timeline, ordered, total) {
  if (
    !ordered.length ||
    (!timeline.markers?.length && timeline.inFrame === undefined && timeline.outFrame === undefined)
  )
    return timeline;
  const next = { ...timeline };
  if (timeline.markers)
    next.markers = timeline.markers.map((marker) => ({
      ...marker,
      frame: Math.min(total - 1, frameAfterCuts(marker.frame, ordered)),
    }));
  if (timeline.inFrame !== undefined) next.inFrame = frameAfterCuts(timeline.inFrame, ordered);
  if (timeline.outFrame !== undefined)
    next.outFrame = Math.min(total, frameAfterCuts(timeline.outFrame, ordered));
  if ((next.inFrame ?? 0) >= (next.outFrame ?? total)) {
    delete next.inFrame;
    delete next.outFrame;
  }
  return next;
}

export function cutGraphics(graphics, ordered) {
  const removed = new Set(
    graphics
      ?.filter(
        (item) => frameAfterCuts(item.start + item.duration, ordered) === frameAfterCuts(item.start, ordered)
      )
      .map((item) => item.id)
  );
  return graphics?.flatMap((item) => {
    if (removed.has(item.id)) return [];
    const layer = removed.has(item.parentId) ? bindGraphic(graphics, item, undefined, item.start) : item;
    const start = frameAfterCuts(layer.start, ordered);
    const duration = frameAfterCuts(layer.start + layer.duration, ordered) - start;
    if (duration < 1) return [];
    if (start === layer.start && duration === layer.duration) return [layer];
    const next = { ...layer, start, duration };
    if (layer.motionPath?.length && layer.duration !== duration) {
      const keyframes = new Map();
      const times = new Set([0, layer.duration - 1, ...layer.motionPath.map((point) => point.frame)]);
      for (const cut of ordered) {
        times.add(cut.start - layer.start - 1);
        times.add(cut.end - layer.start);
      }
      for (const time of [...times].sort((a, b) => a - b)) {
        if (time < 0 || time >= layer.duration) continue;
        const original = layer.start + time;
        if (ordered.some((cut) => cut.start <= original && cut.end > original)) continue;
        const point = motionAt(layer.motionPath, time);
        const frame = frameAfterCuts(original, ordered) - start;
        if (frame >= 0 && frame < duration) keyframes.set(frame, { ...point, frame });
      }
      if (keyframes.size > 32) throw Error('剪切后图文跟踪超过 32 个位置，请先解除跟踪或缩短范围。');
      next.motionPath = [...keyframes.values()];
    }
    if (next.entrance && next.exit && duration === 1) delete next.exit;
    const count = Number(Boolean(next.entrance)) + Number(Boolean(next.exit));
    if (next.motionFrames && count)
      next.motionFrames = Math.min(next.motionFrames, Math.floor(duration / count));
    return [next];
  });
}

export function shiftLanguageCaptions(editing, ranges, fps) {
  if (!editing.caption_tracks?.length || !ranges.length) return {};
  const ordered = [...ranges].sort((a, b) => a.start - b.start);
  const time = (seconds) => frameAfterCuts(seconds * fps, ordered) / fps;
  return {
    caption_tracks: editing.caption_tracks.map((track) => ({
      ...track,
      captions: track.captions.flatMap((caption) => {
        const start = time(caption.start),
          end = time(caption.end);
        if (end - start < 1e-7) return [];
        if (start === caption.start && end === caption.end) return [caption];
        const next = { ...caption, start, end };
        if (caption.word_timing) {
          const words = caption.word_timing.words.map((word) => ({
            ...word,
            start: time(word.start),
            end: time(word.end),
          }));
          if (words.some((word) => word.end <= word.start)) delete next.word_timing;
          else next.word_timing = { start, end, words };
        }
        return [next];
      }),
    })),
  };
}
