// 预览、编辑与渲染均按半开帧区间检查同轨叠化。
const masterPrefix = 'multicam_master_';
const masterPattern = new RegExp('^' + masterPrefix + '[0-9a-f]{32}$');
export function multicamMasterId() {
  return masterPrefix + crypto.randomUUID().replaceAll('-', '');
}
export function isMulticamMasterId(id) {
  return typeof id === 'string' && masterPattern.test(id);
}

// 后插入的实例显示在重叠实例上方，首尾相接可复用原轨。
export function sequenceLayers(instances, tracks) {
  const layers = [];
  for (const item of instances) {
    let layer = 0;
    for (let index = 0; index < layers.length; index++) {
      const prior = instances[index];
      if (prior.start < item.start + item.duration && item.start < prior.start + prior.duration)
        layer = Math.max(layer, layers[index] + 1);
    }
    if (tracks + layer >= 24) throw Error('嵌套合成后最多支持 24 条轨道。');
    layers.push(layer);
  }
  return layers;
}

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
      if (overlap !== current.fade_in || overlap >= previous.duration || overlap >= current.duration)
        return false;
      const earlier = lane[index - 2];
      if (earlier && earlier.start + earlier.duration > current.start) return false;
    }
  }
  return true;
}
