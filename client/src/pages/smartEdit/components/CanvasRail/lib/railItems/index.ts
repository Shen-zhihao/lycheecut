// 以可见主轨的时间顺序生成镜头，未在主轨出现的工程素材按媒体标识去重。
import type { Timeline } from '@/domain/timeline';
import { availableMedia, libraryItems } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { TrackItem } from '@/pages/smartEdit/lib/timelineRows';

export type RailItem = TrackItem & {
  number?: string;
  frames: number;
  missing: boolean;
};

export function railItems(
  timeline: Timeline,
  assets: EditorController['assets'],
  timeMap: EditorController['timeMap']
) {
  const { tracks, clips, fps } = timeline;
  const track = tracks.find(
    (row) => row.kind === 'video' && !row.hidden && clips.some((clip) => clip.track === row.id)
  );
  const shots = clips
    .filter((clip) => clip.track === track?.id)
    .sort((left, right) => left.start - right.start)
    .map((clip, index) => {
      const asset = assets[clip.asset];
      const start = timeMap.toOutput(clip.start / fps);
      const end = timeMap.toOutput((clip.start + clip.duration) / fps);
      return {
        id: clip.id,
        number: String(index + 1).padStart(2, '0'),
        name: asset?.name || '缺失素材',
        missing: !availableMedia(asset),
        frames: Math.max(1, Math.round(end * fps) - Math.round(start * fps)),
        clip,
        asset,
        start,
        end,
        timeMap,
        originalStart: clip.start / fps,
        offset: clip.in / fps,
      };
    });
  const slots = new Set(shots.map((item) => item.clip.asset));
  const media = new Set(shots.map((item) => item.asset?.asset_id));
  const sources = libraryItems(assets, timeline)
    .filter((item) => !slots.has(item.id) && !(item.assetId && media.has(item.assetId)))
    .map((item) => {
      const asset = assets[item.id];
      const image = asset.kind === 'image';
      const frames = image ? 0 : sourceFrames(asset, fps);
      return {
        id: item.id,
        name: item.name,
        asset,
        frames,
        missing: item.status === 'missing',
        start: 0,
        end: image ? 1 : frames / fps,
      };
    });
  return { shots, sources };
}

export function filterRailItems(items: RailItem[], query: string) {
  const normalized = (text: string) => text.normalize('NFKC').trim().toLocaleLowerCase();
  const term = normalized(query);
  if (!term) return items;
  const ordinal = /^镜头\s*(\d+)$/.exec(term);
  return items.filter((item) => {
    if (ordinal && Number(item.number) === Number(ordinal[1])) return true;
    const kind = item.asset?.kind === 'image' ? '图片' : item.asset?.kind === 'audio' ? '音频' : '视频';
    return normalized(
      [item.name, item.number, kind, item.missing && '素材离线', item.clip?.disabled && '已禁用']
        .filter(Boolean)
        .join(' ')
    ).includes(term);
  });
}
