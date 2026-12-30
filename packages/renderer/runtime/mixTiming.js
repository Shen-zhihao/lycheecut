// 工程源帧上的通道自动化。移除区间保留两端的声音边界，插入区间保持原值。
export function mixAt(points, frame) {
  const next = points.findIndex((point) => point.frame > frame);
  const left = points[next === -1 ? points.length - 1 : Math.max(0, next - 1)];
  const right = next > 0 ? points[next] : left;
  const part =
    right === left || left.curve === 'hold' ? 0 : (frame - left.frame) / (right.frame - left.frame);
  return {
    frame,
    gainDb: left.gainDb + (right.gainDb - left.gainDb) * part,
    pan: left.pan + (right.pan - left.pan) * part,
    curve: left.curve ?? 'linear',
  };
}
export function shiftMix(timeline, cuts, trackIds, program = true) {
  function move(channel) {
    let points = channel?.mixAutomation;
    if (!points?.length) return channel;
    for (const { start, end, insert = 0 } of [...cuts].reverse()) {
      if (points.at(-1).frame < start) continue;
      const offset = insert + start - end;
      const before = points.filter((point) => point.frame < start - 1);
      const after = points
        .filter((point) => point.frame > end)
        .map((point) => ({ ...point, frame: point.frame + offset }));
      if (start > 0) before.push({ ...mixAt(points, start - 1), curve: 'hold' });
      const boundary = mixAt(points, end);
      if (insert) before.push({ ...boundary, frame: start, curve: 'hold' });
      points = [...before, { ...boundary, frame: start + insert }, ...after];
    }
    if (points.length > 64 || points.at(-1).frame > 7200 * (timeline.fps ?? 30))
      throw Error('剪辑后自动化点超出范围，请先精简通道关键帧。');
    return points === channel.mixAutomation ? channel : { ...channel, mixAutomation: points };
  }
  const tracks = timeline.tracks.map((track) => (!trackIds || trackIds.has(track.id) ? move(track) : track));
  const master = program ? move(timeline.master) : timeline.master;
  const buses = program ? master?.buses?.map(move) : undefined;
  const changed = buses?.some((bus, i) => bus !== master.buses[i]);
  return {
    ...(tracks.some((track, i) => track !== timeline.tracks[i]) && { tracks }),
    ...(changed || master !== timeline.master ? { master: changed ? { ...master, buses } : master } : {}),
  };
}
