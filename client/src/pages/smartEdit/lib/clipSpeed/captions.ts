// 只在字幕可唯一归属到原声片段时重排，前后都复核归属，保留逐词间隙。
import { transcriptSource, type MultitrackTimeline } from '@/domain/multitrack';
import type { TimelineClip } from '@/domain/timeline';
import type { ClipProject } from '@/pages/smartEdit/lib/clipOperations/selection.ts';
import { normalizeCaptions } from '@/pages/smartEdit/lib/timelineInteraction/runtime.ts';

export function retimeCaptions(app: ClipProject, before: MultitrackTimeline, timeline: MultitrackTimeline) {
  const { editing, assets } = app;
  const reviewed = before.transcriptSource === transcriptSource(before, assets);
  const main = before.tracks.find((track) => track.kind === 'video')?.id;
  const mainIds = new Set(before.clips.filter((item) => item.track === main).map((item) => item.id));
  const voices = before.clips.flatMap((item, index) => {
    const primary = item.detachedFrom
      ? mainIds.has(item.detachedFrom)
      : item.track === main && !item.audioDetached;
    return primary ? [{ original: item, next: timeline.clips[index] }] : [];
  });
  const total = Math.max(...timeline.clips.map((item) => item.start + item.duration)) / timeline.fps;
  const fps = timeline.fps;
  const intersects = (clip: TimelineClip, start: number, end: number) =>
    start < (clip.start + clip.duration) / fps - 1e-7 && end > clip.start / fps + 1e-7;
  let count = 0;
  const captions = editing.captions.map((caption) => {
    const { start, end } = caption;
    const hits = voices.filter(({ original }) => intersects(original, start, end));
    const affected = hits.find(({ original, next }) => original !== next);
    if (!affected) {
      if (
        end > total + 1e-7 ||
        voices.some(({ original, next }) => original !== next && intersects(next, start, end))
      )
        throw Error('变速会使字幕越界或与其他原声重叠，请先调整字幕。');
      return caption;
    }
    if (!reviewed) throw Error('受影响的字幕尚未核对，请先核对字幕时间。');
    const { original, next } = affected;
    if (
      hits.length !== 1 ||
      start < original.start / fps - 1e-7 ||
      end > (original.start + original.duration) / fps + 1e-7
    )
      throw Error('字幕跨越剪辑点或转场，请先拆分或调整字幕。');
    // 曲线和倒放均保留原进度，只缩放片内的时间坐标。
    const at = (time: number) => {
      const offset = Math.min(original.duration, Math.max(0, time * fps - original.start));
      return (next.start + (offset * next.duration) / original.duration) / fps;
    };
    const moved = { ...caption, start: at(start), end: at(end) };
    if (
      moved.start >= moved.end ||
      voices.some((voice) => voice !== affected && intersects(voice.next, moved.start, moved.end))
    )
      throw Error('变速后字幕与其他原声重叠或时长不足，请先调整字幕。');
    if (caption.word_timing) {
      const timing = normalizeCaptions([caption])[0].word_timing;
      delete moved.word_timing;
      if (timing) {
        const words = timing.words.map((word) => ({ ...word, start: at(word.start), end: at(word.end) }));
        if (words.some((word) => word.end <= word.start))
          throw Error('变速后逐词字幕时长不足，请先调整字幕。');
        moved.word_timing = { start: moved.start, end: moved.end, words };
      }
    }
    count++;
    return moved;
  });
  const nextSource = transcriptSource(timeline, assets);
  const result = { ...timeline };
  if (reviewed) result.transcriptSource = nextSource;
  else if (result.transcriptSource === nextSource) delete result.transcriptSource;
  return { timeline: result, editing: count ? { ...editing, captions } : editing, captions: count };
}
