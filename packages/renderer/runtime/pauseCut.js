// 桌面预览与实际渲染共用半开帧区间。字幕占用不足一整帧时保留该帧。
import { trimSubjectMask } from './subjectMask.js';
const tolerance = 1e-9;
export function pauseBounds(captions, scope) {
  const { start, end, fps, keepFrames } = scope;
  const index = captions.findIndex(
    (caption, position) =>
      Math.round(caption.end * fps) === start && Math.round(captions[position + 1]?.start * fps) === end
  );
  if (index < 0) throw Error('停顿与字幕边界不一致，请重新核对。');
  const leftEnd = Math.max(start, Math.ceil(captions[index].end * fps - tolerance));
  const rightStart = Math.min(end, Math.floor(captions[index + 1].start * fps + tolerance));
  if (rightStart - leftEnd <= keepFrames) throw Error('停顿过短，无法完整保留两侧台词。');
  return { leftEnd, rightStart };
}

export function pauseCut(bounds, keepFrames, sourceFrames, previous) {
  let start = bounds.leftEnd + Math.floor(keepFrames / 2);
  let end = bounds.rightStart - Math.ceil(keepFrames / 2);
  if (previous) {
    const margin = Math.ceil((end - start) / 4);
    if (previous.tail === 'clipped') start += margin;
    if (previous.head === 'clipped') end -= margin;
  }
  return { start, end, sourceFrames, music: false };
}

export function projectPause(clips, captions, cut, fps = 30) {
  const { start, end } = cut;
  if (captions.some((item) => item.start * fps < end - tolerance && start + tolerance < item.end * fps)) {
    throw Error('候选切点会截断字幕，请先校对时间。');
  }
  const removed = end - start;
  const shift = (seconds) => (seconds * fps - removed) / fps;
  return {
    clips: clips.flatMap((clip) => {
      const finish = clip.start + clip.duration;
      const kept = [];
      if (clip.start < start) kept.push({ ...clip, duration: Math.min(finish, start) - clip.start });
      if (finish > end) {
        const from = Math.max(clip.start, end);
        kept.push({
          ...clip,
          id: kept.length ? crypto.randomUUID() : clip.id,
          start: from - removed,
          in: clip.in + from - clip.start,
          duration: finish - from,
        });
      }
      for (const part of kept) {
        if (part.effects?.subjectMask) {
          part.effects = {
            ...part.effects,
            subjectMask: trimSubjectMask(part.effects.subjectMask, part.in, part.duration),
          };
        }
      }
      return kept;
    }),
    captions: captions.map((caption) => {
      if (caption.end * fps <= start + tolerance) return caption;
      // 字幕和逐词高亮使用同一条工程时钟。逐刀移动时保持时间表与原句绑定。
      const line = { ...caption, start: shift(caption.start), end: shift(caption.end) };
      const timing = caption.word_timing;
      if (timing && timing.start === caption.start && timing.end === caption.end) {
        line.word_timing = {
          start: line.start,
          end: line.end,
          words: timing.words.map((word) => ({ ...word, start: shift(word.start), end: shift(word.end) })),
        };
      } else delete line.word_timing;
      return line;
    }),
  };
}
