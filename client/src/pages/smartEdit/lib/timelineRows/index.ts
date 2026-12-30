// 多轨显示行沿用工程片段和变速映射，原声行不参与保存、计费或渲染。
import type { Timeline, TimelineClip, TimelineFps, TimelineTrack } from '@/domain/timeline';
import type { clipTimeProjection } from '@/domain/multitrack';
import type { LocalAsset } from '@/native';
import type { TimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

export interface TrackItem {
  id: string;
  name: string;
  start: number;
  end: number;
  caption?: string;
  clip?: TimelineClip;
  fps?: TimelineFps;
  timeMap?: TimeMap;
  originalStart?: number;
  originalAudio?: boolean;
  offset?: number;
  asset?: LocalAsset;
  scene?: number;
  selected?: boolean;
}

export interface TrackRow {
  id: string;
  name: string;
  kind: 'video' | 'scene' | 'audio' | 'captions';
  items: TrackItem[];
  readonly?: boolean;
  badge?: string;
  track?: TimelineTrack;
  linked?: boolean;
}

// 预览以输出秒为视口，媒体桥接只接受升序素材秒。倒放仅交换显示方向。
export function projectMediaWindow(
  item: TrackItem,
  kind: TrackRow['kind'],
  start: number,
  end: number,
  projection: ReturnType<typeof clipTimeProjection> | undefined
) {
  const { clip, asset, timeMap, fps = 30, offset = 0, originalStart = clip ? clip.start / fps : 0 } = item;
  const first = Math.max(item.start, start);
  const last = Math.min(item.end, end);
  const sourceAt = (output: number) => {
    const time = timeMap ? timeMap.toSource(output) : output - item.start + originalStart;
    return projection ? projection.sourceFrameAt(time * fps) / fps : time - originalStart + offset;
  };
  const timelineAt = (source: number) =>
    projection ? projection.timelineFrameAt(source * fps) / fps : source - offset + originalStart;
  const outputAt = (source: number) => {
    const time = timelineAt(source);
    return timeMap ? timeMap.toOutput(time) : time - originalStart + item.start;
  };
  const freeze = kind === 'video' && !clip?.effects?.disabled ? clip?.effects?.freeze : undefined;
  const fixed = asset?.kind === 'image' || freeze !== undefined;
  const a = sourceAt(first),
    b = sourceAt(last);
  let from = Math.max(0, Math.min(a, b));
  let until = Math.min(asset?.duration ?? 0, Math.max(a, b));
  if (asset?.kind === 'image') {
    from = 0;
    until = 1;
  } else if (clip && freeze !== undefined) {
    const length = clip.sourceDuration ?? clip.duration;
    const frame = Math.min(length - 1, Math.max(0, Math.floor((freeze * length) / clip.duration)));
    from = (clip.in + frame) / fps;
    until = Math.min(asset?.duration ?? 0, (clip.in + frame + 1) / fps);
  }
  if (last <= first || !Number.isFinite(from) || !Number.isFinite(until) || until <= from) from = until = 0;
  const left = fixed ? first : Math.min(outputAt(from), outputAt(until));
  const span = Math.max(0.001, fixed ? last - first : Math.abs(outputAt(until) - outputAt(from)));
  return { from, until, left, span, fixed, reverse: projection?.reverse ?? false, timelineAt, outputAt };
}

export function timelineRows(
  timeline: Timeline,
  assets: Record<string, LocalAsset>,
  timeMap: TimeMap,
  selected: string
): TrackRow[] {
  const rows: TrackRow[] = [];
  let videos = 0;
  let originals = 0;
  let audio = 0;
  for (const track of timeline.tracks) {
    const video = track.kind === 'video';
    const items = timeline.clips
      .filter((clip) => clip.track === track.id)
      .map((clip) => ({
        id: clip.id,
        clip,
        fps: timeline.fps,
        name:
          (clip.stem === 'voice' ? '人声 · ' : clip.stem === 'background' ? '背景声 · ' : '') +
          (assets[clip.asset]?.name || '缺失素材'),
        asset: assets[clip.asset],
        start: timeMap.toOutput(clip.start / timeline.fps),
        end: timeMap.toOutput((clip.start + clip.duration) / timeline.fps),
        offset: clip.in / timeline.fps,
        originalStart: clip.start / timeline.fps,
        originalAudio: video ? !clip.audioDetached : Boolean(clip.detachedFrom),
        selected: selected === clip.id,
        timeMap,
      }));
    if (
      !items.length &&
      track.id === (video ? 'v1' : 'a1') &&
      !track.muted &&
      !track.hidden &&
      !track.locked &&
      !track.solo &&
      !track.height &&
      !track.color &&
      !track.gainDb &&
      !track.pan &&
      !track.compressor &&
      !track.deEss &&
      !track.busId &&
      !track.equalizer &&
      !track.noiseReduction &&
      !track.dereverb &&
      !track.mixAutomation?.length &&
      !track.reverb &&
      track.limiterDb === undefined &&
      !track.bypass &&
      !track.duckUnder &&
      track.name === (video ? '视频 1' : '音频 1')
    )
      continue;
    if (video) {
      const voice = items.filter(
        ({ asset, originalAudio }) =>
          originalAudio && asset?.kind === 'video' && asset.has_audio && !asset.missing
      );
      if (voice.length)
        rows.unshift({
          id: 'voice:' + track.id,
          kind: 'audio',
          badge: 'A' + ++originals,
          name: '原声',
          track,
          linked: true,
          items: voice,
        });
    }
    rows.unshift({
      id: track.id,
      name: track.name,
      kind: track.kind,
      track,
      items,
      badge: video ? 'V' + ++videos : undefined,
    });
  }
  for (const row of rows) {
    if (row.kind === 'audio' && !row.linked) row.badge = 'A' + (originals + ++audio);
  }
  return rows;
}
