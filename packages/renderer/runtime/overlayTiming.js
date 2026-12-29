// 按原节目帧统一收拢图文和附加语言轨。桌面、AI 和无界面候选共用同一时间映射。
export function frameAfterCuts(frame, ordered) {
  let remaining = frame;
  for (const range of ordered) {
    if (frame <= range.start) break;
    remaining -= Math.min(frame, range.end) - range.start;
  }
  return remaining;
}

export function cutGraphics(graphics, ordered) {
  return graphics?.flatMap((layer) => {
    const start = frameAfterCuts(layer.start, ordered);
    const duration = frameAfterCuts(layer.start + layer.duration, ordered) - start;
    if (duration < 1) return [];
    if (start === layer.start && duration === layer.duration) return [layer];
    const next = { ...layer, start, duration };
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
