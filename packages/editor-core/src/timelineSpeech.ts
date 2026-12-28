// 主轨按素材识别、按使用区间投影。只从本机已核对的素材摘要恢复源识别结果。
import type { EditorAsset } from './types.ts';
import type { Timeline, TimelineClip } from './timeline.ts';
import {
  alignTranscript,
  clipFitsSource,
  clipTimeProjection,
  mainAudioClips,
  speechWindow,
} from './multitrack.ts';
import { normalizeCaptions, type Caption } from '../../renderer/runtime/editing.js';
import type { TimeMap } from '../../renderer/runtime/automation.js';

const mediaKey = (asset: EditorAsset) => asset.sha256 || asset.asset_id || asset.path;

type Interval = { start: number; end: number };
type SpeechWord = Interval & { text: string; level: 'token' | 'segment' };
export interface SourceSpeech {
  noSpeech?: true;
  reviewRanges?: Interval[];
  words: SpeechWord[];
  captions: Caption[];
  silence: Interval[];
}
export type TimelineSpeech = ReturnType<typeof projectSpeech>;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function interval(value: unknown, allowPoint = false) {
  if (
    !object(value) ||
    typeof value.start !== 'number' ||
    typeof value.end !== 'number' ||
    !Number.isFinite(value.start) ||
    !Number.isFinite(value.end) ||
    value.start < 0 ||
    value.end > 3600 ||
    value.end < value.start ||
    (!allowPoint && value.start === value.end)
  ) {
    throw Error('本地转写时间无效，请核对音轨。');
  }
  return { start: value.start, end: value.end };
}

export function readSpeech(value: unknown): SourceSpeech {
  if (
    !object(value) ||
    !Array.isArray(value.words) ||
    !Array.isArray(value.silence) ||
    !Array.isArray(value.captions)
  ) {
    throw Error('本地转写结果不完整。');
  }
  const words = value.words.map((word: unknown): SpeechWord => {
    const range = interval(word, true);
    if (
      !object(word) ||
      typeof word.text !== 'string' ||
      !word.text.trim() ||
      (word.level !== 'token' && word.level !== 'segment')
    )
      throw Error('识别词或时间精度无效。');
    return { ...range, text: word.text, level: range.end === range.start ? 'segment' : word.level };
  });
  const silence = value.silence.map((item: unknown) => interval(item));
  if (
    words.some((word, index) => index > 0 && word.start < words[index - 1].start) ||
    silence.some((span, index) => index > 0 && span.start < silence[index - 1].end)
  ) {
    throw Error('原声分析时序异常，请重新核对素材。');
  }
  const captions = normalizeCaptions(value.captions);
  if (value.noSpeech === true) {
    if (words.length || captions.length) throw Error('本地转写结果不一致。');
    // 无人声的片段保留在时间线上，不参与前后两段之间的静音判断。
    return { words, captions, silence: [], noSpeech: true };
  }
  if (!captions.length || !words.length) throw Error('素材中没有识别到可用语音。');
  if (value.reviewRanges === undefined) return { words, silence, captions };
  if (!Array.isArray(value.reviewRanges)) throw Error('原声待核对区间无效。');
  return {
    words,
    silence,
    captions,
    reviewRanges: value.reviewRanges.map((item: unknown) => interval(item)),
  };
}

export function restoredSpeech(value: unknown, assets: Record<string, EditorAsset>) {
  const sources = new Map<string, SourceSpeech>();
  let incomplete = value !== undefined && !object(value);
  const known = new Set(
    Object.values(assets)
      .filter((item) => item.kind === 'video' && !item.missing)
      .map((item) => item.sha256)
  );
  if (object(value))
    for (const [digest, entry] of Object.entries(value)) {
      if (!known.has(digest) || !/^[a-f0-9]{64}$/.test(digest)) {
        incomplete = true;
        continue;
      }
      try {
        sources.set(digest, readSpeech(entry));
      } catch {
        incomplete = true;
      }
    }
  return { sources, incomplete };
}

// 逐词时间轴可独立于完整字幕编辑。即使某一行时码尚未填完，也要保护原文。
export function templateWordUpdate(paramsText: string, speech: SourceSpeech) {
  let params: unknown;
  try {
    params = JSON.parse(paramsText);
  } catch {
    throw Error('请先修正逐词字幕模板的参数格式。');
  }
  if (!object(params) || ('words' in params && typeof params.words !== 'string')) {
    throw Error('请先修正逐词字幕模板的参数格式。');
  }
  const replacesWords = typeof params.words === 'string' && params.words.trim().length > 0;
  const timed = speech.words.some((word) => word.level !== 'token') ? speech.captions : speech.words;
  const words = timed
    .map((item) => item.start.toFixed(2) + ' ' + item.end.toFixed(2) + ' ' + item.text)
    .join('\n');
  return {
    replacesWords,
    paramsText: JSON.stringify({ ...params, words, subtitles_enabled: true }, null, 2),
  };
}

function speechFile(clip: TimelineClip, assets: Record<string, EditorAsset>) {
  // 正播识别结果不能证明倒放后的台词。
  if (clip.effects?.reverse && !clip.effects.disabled) return;
  const file = assets[clip.asset];
  if (
    file?.kind === 'video' &&
    !file.missing &&
    file.path &&
    file.has_audio !== false &&
    clipFitsSource(clip, file)
  )
    return file;
}

export function speechSources(timeline: Timeline, assets: Record<string, EditorAsset>) {
  const sources = new Map<string, EditorAsset>();
  for (const clip of mainAudioClips(timeline)) {
    const file = speechFile(clip, assets);
    if (file) sources.set(mediaKey(file), file);
  }
  return sources;
}

export function projectSpeech(
  timeline: Timeline,
  assets: Record<string, EditorAsset>,
  sources: ReadonlyMap<string, SourceSpeech>
) {
  const clips = mainAudioClips(timeline);
  const words: (SpeechWord & { asset: string; sourceStart: number; sourceEnd: number })[] = [];
  const silence: Interval[] = [];
  const captions: Caption[] = [];
  const unverified: {
    clipId: string;
    start: number;
    end: number;
    reason: 'unavailable' | 'no_speech' | 'alignment_unchecked';
  }[] = [];
  for (const [index, clip] of clips.entries()) {
    const file = speechFile(clip, assets);
    const source = file && sources.get(mediaKey(file));
    if (!source) {
      unverified.push({
        clipId: clip.id,
        start: clip.start,
        end: clip.start + clip.duration,
        reason: 'unavailable',
      });
      continue;
    }
    const window = speechWindow(clip, index, clips);
    const { fadeIn, fadeOut } = window;
    if (
      (fadeIn && fadeIn !== clip.fade_in) ||
      (fadeOut && fadeOut !== clips[index + 1].fade_in) ||
      fadeIn + fadeOut > clip.duration ||
      window.end <= window.start
    ) {
      unverified.push({
        clipId: clip.id,
        start: clip.start,
        end: clip.start + clip.duration,
        reason: 'alignment_unchecked',
      });
      continue;
    }
    const projection = clipTimeProjection(clip);
    const toSource = (frame: number) => projection.sourceFrameAt(frame) / 30;
    const start = toSource(window.start),
      end = toSource(window.end);
    const toTimeline = (time: number) => {
      if (time === start) return window.start / 30;
      if (time === end) return window.end / 30;
      return projection.timelineFrameAt(time * 30) / 30;
    };
    const projected = alignTranscript(source.captions, [clip], source.words, window);
    if (!projected.length)
      unverified.push({
        clipId: clip.id,
        start: clip.start,
        end: clip.start + clip.duration,
        reason: 'no_speech',
      });
    else
      for (const span of source.reviewRanges ?? []) {
        const from = Math.max(start, span.start),
          to = Math.min(end, span.end);
        if (to > from)
          unverified.push({
            clipId: clip.id,
            start: Math.floor(toTimeline(from) * 30 + 1e-9),
            end: Math.ceil(toTimeline(to) * 30 - 1e-9),
            reason: 'alignment_unchecked',
          });
      }
    for (const caption of projected) {
      if (captions.length >= 2000) throw Error('转写超过 2000 句，请拆分工程后再转写。');
      captions.push({ ...caption, id: 'speech_' + index + '_' + captions.length });
    }
    for (const word of source.words) {
      if (word.end < start || word.start >= end || (word.end === start && word.end > word.start)) continue;
      words.push({
        ...word,
        asset: clip.asset,
        sourceStart: word.start,
        sourceEnd: word.end,
        level: word.start < start || word.end > end ? 'segment' : word.level,
        start: toTimeline(Math.max(start, word.start)),
        end: toTimeline(Math.min(end, word.end)),
      });
    }
    const quietStart = toSource(clip.start + fadeIn);
    const quietEnd = toSource(clip.start + clip.duration - fadeOut);
    for (const span of source.silence) {
      const begin = toTimeline(Math.max(quietStart, span.start));
      const finish = toTimeline(Math.min(quietEnd, span.end));
      if (finish <= begin) continue;
      const last = silence.at(-1);
      if (last && begin <= last.end + 0.000001) last.end = Math.max(last.end, finish);
      else silence.push({ start: begin, end: finish });
    }
  }
  return {
    captions: normalizeCaptions(captions),
    words,
    silence,
    skipped: unverified.filter((span) => span.reason !== 'alignment_unchecked').length,
    unverified,
  };
}

export function pauseCandidates(captions: Caption[], map: TimeMap, speech?: TimelineSpeech) {
  const candidates: { index: number; duration: number; measured: boolean }[] = [];
  let cursor = 0,
    quiet = 0;
  for (let index = 0; index + 1 < captions.length; index++) {
    const start = captions[index].end,
      end = captions[index + 1].start;
    const duration = map.toOutput(end) - map.toOutput(start);
    if (duration <= 0.4 + 1e-8) continue;
    let measured = false;
    if (speech && !speech.unverified.some((span) => span.start < end * 30 && span.end > start * 30)) {
      while (cursor < speech.words.length && speech.words[cursor].end <= start + 0.000001) cursor++;
      const left = speech.words[cursor - 1],
        right = speech.words[cursor];
      while (quiet < speech.silence.length && speech.silence[quiet].end < start) quiet++;
      const span = speech.silence[quiet];
      measured = Boolean(
        left?.level === 'token' &&
        right?.level === 'token' &&
        left.end >= captions[index].start &&
        right.start >= end - 0.000001 &&
        right.start < captions[index + 1].end &&
        span &&
        span.start <= start + 0.000001 &&
        span.end >= end - 0.000001
      );
    }
    candidates.push({ index, duration, measured });
  }
  return candidates;
}
