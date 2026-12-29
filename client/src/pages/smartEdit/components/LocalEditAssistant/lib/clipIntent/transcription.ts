// 本机实录使用素材时间。按片段入点、叠化中点和选段边界投影，不重写片外字幕。
import { alignTranscript, transcriptSource, type speechWindow } from '@/domain/multitrack';
import type { SourceSpeech } from '@/domain/timelineSpeech';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { createTimeMap, normalizeCaptions } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

type Source = Pick<EditorController, 'timeline' | 'assets' | 'editing' | 'subtitles'>;
type Captions = SourceSpeech['captions'];

export function selectedTranscript(
  app: Source,
  window: ReturnType<typeof speechWindow>,
  outside: Captions,
  speech?: SourceSpeech
) {
  if (!app.timeline || !speech) throw Error('识别未完成，原字幕已保留，请重试。');
  const { fps } = app.timeline;
  const { range } = window;
  const sourceStart = range.in / fps;
  const sourceEnd = (range.in + (range.sourceDuration ?? range.duration)) / fps;
  if (speech.reviewRanges?.some((span) => span.start < sourceEnd && sourceStart < span.end))
    throw Error('本段原声时码待核对，请检查转写结果。');
  const lines = speech.captions.filter((line) => line.end > sourceStart && line.start < sourceEnd);
  // 跨切点不能使用粗粒度整句代替词时间。
  for (const line of lines) {
    if (line.start >= sourceStart && line.end <= sourceEnd) continue;
    const parts = speech.words.filter((word) => word.start < line.end && word.end > line.start);
    if (!parts.length || parts.some((word) => word.level !== 'token'))
      throw Error('实录跨越切点且缺少逐词时间，请先调整片段边界。');
  }
  const captions = alignTranscript(lines, [range], speech.words, undefined, fps).map((line) => ({
    ...line,
    id: crypto.randomUUID(),
  }));
  if (!captions.length) throw Error('选段内没有可用语音，已保留原字幕。');
  if (captions.length + outside.length > 2000) throw Error('合并后超过 2000 句，请缩短选段。');
  const timeline = { ...app.timeline, transcriptSource: transcriptSource(app.timeline, app.assets) };
  return { timeline, captions, outside, replaced: app.editing.captions.length - outside.length };
}

export function planTranscript(
  app: Source,
  transcript: ReturnType<typeof selectedTranscript>,
  captions: Captions
) {
  const { timeline, outside } = transcript;
  const sourceDuration = Math.max(...timeline.clips.map((item) => item.start + item.duration)) / timeline.fps;
  const merged = [...outside, ...normalizeCaptions(captions, sourceDuration)].sort(
    (left, right) => left.start - right.start
  );
  return {
    timeline,
    editing: { ...app.editing, captions: merged },
    subtitles: app.subtitles || !outside.length,
    sourceDuration,
    timeMap: createTimeMap(app.editing.automation, sourceDuration, timeline.fps),
  };
}
