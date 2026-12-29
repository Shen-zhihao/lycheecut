// 空镜只能使用核对前后仍对应同一段原画面的台词。旧工程缺少可比记录时请用户核对。
import type { MultitrackTimeline } from '@/domain/multitrack';
import { timelineLimits, validateSpeedRamp, type TimelineFps } from '@/domain/timeline';
import { timelineContextLimits } from '@/domain/timelineEditing';

type Range = { asset: string; start: number; end: number; offset: number; rate: number; nonlinear: boolean };

function readRanges(source: string | undefined, fps: TimelineFps): Range[] {
  if (typeof source !== 'string' || !source) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(source);
  } catch {
    return [];
  }
  // 原有 30 帧记录是数组。其他工程必须有与当前帧率一致的核对记录。
  if (fps !== 30) {
    if (!rows || typeof rows !== 'object' || !('fps' in rows) || rows.fps !== fps || !('ranges' in rows))
      return [];
    rows = rows.ranges;
  }
  if (!Array.isArray(rows) || rows.length > timelineContextLimits.clips) return [];
  const ranges: Range[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 4 || row.length > 6) return [];
    const [asset, start, input, duration, fifth, sixth]: unknown[] = row;
    // 旧记录的第五项是倒放或曲线，常速变速会先记录实际消耗的素材帧数。
    const used = typeof fifth === 'number' ? fifth : duration;
    const playback = typeof fifth === 'number' ? sixth : fifth;
    if (row.length === 6 && typeof fifth !== 'number') return [];
    // 自由变速记录同时携带倒放标记。只跳过相交的非线性区间，其他片段仍可比对。
    if (playback && typeof playback === 'object') {
      if (
        Object.keys(playback).length !== 2 ||
        !('speedRamp' in playback) ||
        !('reverse' in playback) ||
        typeof playback.reverse !== 'boolean'
      )
        return [];
      try {
        validateSpeedRamp(playback.speedRamp);
      } catch {
        return [];
      }
    } else if (
      playback !== undefined &&
      playback !== 'reverse' &&
      playback !== 'slowMiddle' &&
      playback !== 'fastMiddle'
    )
      return [];
    if (
      typeof asset !== 'string' ||
      !asset ||
      typeof start !== 'number' ||
      typeof input !== 'number' ||
      typeof duration !== 'number' ||
      typeof used !== 'number' ||
      ![start, input, duration, used].every(Number.isSafeInteger) ||
      start < 0 ||
      input < 0 ||
      duration <= 0 ||
      used <= 0 ||
      start + duration > timelineContextLimits.seconds * fps ||
      input + used > timelineLimits.assetSeconds * fps
    )
      return [];
    const rate = used / duration;
    ranges.push({
      asset,
      start,
      end: start + duration,
      offset: input - start * rate,
      rate,
      nonlinear: playback !== undefined,
    });
  }
  return ranges;
}

export function checkOverlayTiming(timeline: MultitrackTimeline, currentSource: string) {
  const current = readRanges(currentSource, timeline.fps);
  const previous =
    timeline.transcriptSource === currentSource
      ? current
      : readRanges(timeline.transcriptSource, timeline.fps);
  const main = timeline.tracks.find((track) => track.kind === 'video');
  // 只比较与该句相交的部分，保留叠化的两侧，不能把空白时段认作可用画面。
  function project(ranges: Range[], start: number, end: number) {
    return ranges.flatMap((range) =>
      range.start < end && start < range.end
        ? [
            {
              ...range,
              start: Math.max(start, range.start),
              end: Math.min(end, range.end),
            },
          ]
        : []
    );
  }
  return (start: number, end: number) => {
    const original = project(previous, start, end);
    const next = project(current, start, end);
    if (!main || main.hidden || !next.length || original.length !== next.length) return false;
    let covered = start;
    for (const [index, range] of next.entries()) {
      const old = original[index];
      if (
        range.nonlinear ||
        old.nonlinear ||
        range.start > covered ||
        range.asset !== old.asset ||
        range.start !== old.start ||
        range.end !== old.end ||
        range.rate !== old.rate ||
        range.offset !== old.offset
      )
        return false;
      covered = Math.max(covered, range.end);
    }
    return covered === end;
  };
}
