// 节目插入随动字幕和标记；覆盖保留节目时钟，只移除被完整覆盖的字幕。
import { mapCaptionTime, type MultitrackTimeline } from '@/domain/multitrack';
import { timelineFrames, timelineLimits } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

export function editProgram(
  timeline: MultitrackTimeline,
  editing: EditorController['editing'],
  mode: 'insert' | 'overwrite',
  start: number,
  duration: number
) {
  const { fps } = timeline;
  const first = start / fps;
  const last = (start + duration) / fps;
  const epsilon = 1e-7;
  const offset = duration / fps;
  const maxFrames = timelineLimits.projectSeconds * fps;
  const programDuration = timelineFrames(timeline) / fps;
  let removedCaptions = 0;
  let movedCaptions = false;
  const transform = (rows: EditorController['editing']['captions']) =>
    rows.flatMap((caption) => {
      if (caption.end <= first + epsilon) return [caption];
      if (mode === 'insert') {
        if (caption.start < first - epsilon) throw Error('插入剪点跨越字幕，请先调整字幕时间。');
        const moved = mapCaptionTime(caption, (seconds) => seconds + offset);
        if (moved.end > programDuration + epsilon) throw Error('随动字幕将超出时间线，请先调整字幕或轨道。');
        movedCaptions = true;
        return [moved];
      }
      if (caption.start >= last - epsilon) return [caption];
      if (caption.start < first - epsilon || caption.end > last + epsilon)
        throw Error('覆盖边界跨越字幕，请先调整字幕时间。');
      removedCaptions++;
      return [];
    });
  const captions = transform(editing.captions);
  const extra = editing.caption_tracks?.map((track) => ({ ...track, captions: transform(track.captions) }));
  const nextEditing =
    movedCaptions || removedCaptions
      ? { ...editing, captions, ...(extra && { caption_tracks: extra }) }
      : editing;
  if (mode === 'insert') {
    const points = editing.automation?.points;
    if (
      points?.some((point, index) => {
        const previous = points[index - 1];
        return (
          point.at > first && previous && (point.speed !== previous.speed || point.gain !== previous.gain)
        );
      })
    )
      throw Error('插入会错开全局速度或音量曲线，请先调整曲线。');

    const movePoint = (frame: number, inclusive = true, max = maxFrames - 1) => {
      const next = frame > start || (inclusive && frame === start) ? frame + duration : frame;
      if (next > max) throw Error('随动标记或节目区间将超过 120 分钟。');
      return next;
    };
    if (timeline.markers?.some((marker) => marker.frame >= start))
      timeline.markers = timeline.markers.map((marker) =>
        marker.frame >= start ? { ...marker, frame: movePoint(marker.frame) } : marker
      );
    if (timeline.inFrame !== undefined) timeline.inFrame = movePoint(timeline.inFrame);
    if (timeline.outFrame !== undefined) timeline.outFrame = movePoint(timeline.outFrame, false, maxFrames);
    if (timeline.nested) {
      timeline.nested = timeline.nested.flatMap((instance) => {
        const end = instance.start + instance.duration;
        if (end <= start) return [instance];
        if (end + duration > maxFrames) throw Error('随动子序列将超过时间线上限。');
        if (instance.start >= start) return [{ ...instance, start: instance.start + duration }];
        const left = start - instance.start;
        return [
          { ...instance, duration: left },
          {
            ...instance,
            id: crypto.randomUUID(),
            start: start + duration,
            in: instance.in + left,
            duration: instance.duration - left,
          },
        ];
      });
      if (
        timeline.nested.length > 64 ||
        timeline.clips.length + timeline.nested.length > timelineLimits.clips
      )
        throw Error('插入后嵌套或片段数量超出上限。');
    }
    if (timeline.graphics)
      timeline.graphics = timeline.graphics.map((layer) => {
        if (layer.start + layer.duration <= start) return layer;
        if (layer.motionPath?.length && layer.start < start)
          throw Error('跟踪图文跨越插入点，请先调整片段范围或解除跟踪。');
        if (layer.start + layer.duration + duration > maxFrames)
          throw Error('随动图文将超过时间线上限，请先缩短图文。');
        return layer.start >= start
          ? { ...layer, start: layer.start + duration }
          : { ...layer, duration: layer.duration + duration };
      });
    if (timeline.adjustments?.some((layer) => layer.start + layer.duration > start)) {
      timeline.adjustments = timeline.adjustments.map((layer) => {
        if (layer.start + layer.duration <= start) return layer;
        if (layer.start < start) throw Error('调整层跨越插入剪点，请先调整图层范围。');
        if (layer.start + duration + layer.duration > maxFrames) throw Error('随动调整层将超过 120 分钟。');
        return { ...layer, start: layer.start + duration };
      });
    }
  }
  return { editing: nextEditing, removedCaptions };
}
