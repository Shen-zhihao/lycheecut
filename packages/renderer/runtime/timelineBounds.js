// 预览、编辑与渲染均按半开帧区间检查同轨叠化。
export function validClipOverlaps(clips) {
  const tracks = new Map();
  for (const clip of clips) {
    if (!tracks.has(clip.track)) tracks.set(clip.track, []);
    tracks.get(clip.track).push(clip);
  }
  for (const lane of tracks.values()) {
    lane.sort((left, right) => left.start - right.start);
    for (let index = 1; index < lane.length; index++) {
      const previous = lane[index - 1];
      const current = lane[index];
      const overlap = previous.start + previous.duration - current.start;
      if (overlap <= 0) continue;
      if (overlap !== current.fade_in || overlap >= previous.duration || overlap >= current.duration) return false;
      const earlier = lane[index - 2];
      if (earlier && earlier.start + earlier.duration > current.start) return false;
    }
  }
  return true;
}
