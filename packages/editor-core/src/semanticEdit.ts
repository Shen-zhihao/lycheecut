// 词级语义候选：只使用本机可信词时码，验证保护词并生成可试听的多轨副本。
import { timelineFrames, type Timeline } from './timeline.ts';
import type { TimelineSpeech } from './timelineSpeech.ts';
import {
  cutTimelineRanges,
  shiftLanguageCaptions,
  shiftProgramPoints,
  type FrameRange,
} from './multitrack.ts';
import { normalizeCaptions, type Caption, type Editing } from '../../renderer/runtime/editing.js';

export const SEMANTIC_REASONS = ['filler', 'retake', 'repetition', 'tangent'] as const;
export type SemanticReason = (typeof SEMANTIC_REASONS)[number];
export type SemanticProtected = 'amount' | 'negation';

export type SemanticWord = {
  wordId: string;
  index: number;
  captionId?: string;
  start: number;
  end: number;
  startFrame: number;
  endFrame: number;
  text: string;
  level: 'token' | 'segment';
  protected?: SemanticProtected;
};

export type SemanticCutRequest = { index?: number; reason: SemanticReason; wordIds: string[] };

export type SemanticCut = {
  index: number;
  reason: SemanticReason;
  wordIds: string[];
  text: string;
  start: number;
  end: number;
  outputFrame: number;
};

export class SemanticEditError extends Error {
  code: 'invalid_input' | 'not_ready';
  constructor(code: 'invalid_input' | 'not_ready', message: string) {
    super(message);
    this.name = 'SemanticEditError';
    this.code = code;
  }
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const PUNCTUATION = /^[\s，。！？、；：,.!?;:…"'“”‘’（）()【】\[\]—–-]+$/;
const NUMERIC = /[0-9０-９零〇一二两三四五六七八九十百千万亿]/;
const DIGIT = /[0-9０-９]/;
const MEASURE = /(?:%|％|元|块|年|月|日|岁|次|个|遍|天|小时|分钟|秒)$/;
const AMOUNT_PATTERN =
  /[¥￥$]?\s*(?:百分之)?[0-9０-９零〇一二两三四五六七八九十百千万亿]+(?:[.点][0-9０-９零〇一二两三四五六七八九]+)?\s*(?:%|％|元|块|年|月|日|岁|次|个|遍|天|小时|分钟|秒)?/gu;
const NEGATION_PATTERN = /(?:不要|不能|不会|不是|不用|不行|不必|没有|没|不|别|未|非|无|勿|莫)/gu;

export function joinSemanticWords(words: Pick<SemanticWord, 'text'>[]) {
  let text = '';
  for (const word of words) {
    if (!text) {
      text = word.text;
      continue;
    }
    const left = text.slice(-1);
    const right = word.text[0];
    text += (!CJK.test(left) && !CJK.test(right) && !PUNCTUATION.test(right) ? ' ' : '') + word.text;
  }
  return text;
}

function normalizedText(text: string) {
  // 标点可以手校，正负号、币种和百分号必须与实录一致。
  return text.normalize('NFKC').replace(/(?![-%])[\s\p{P}]/gu, '');
}

function assignProtected(words: SemanticWord[]) {
  const groups = new Map<string, SemanticWord[]>();
  for (const word of words) {
    if (!word.captionId) continue;
    const group = groups.get(word.captionId) ?? [];
    group.push(word);
    groups.set(word.captionId, group);
  }
  for (const group of groups.values()) {
    let joined = '';
    const owners: number[] = [];
    for (const word of group) {
      for (const char of word.text) {
        joined += char;
        owners.push(word.index);
      }
    }
    const found = new Map<number, SemanticProtected>();
    for (const match of joined.matchAll(NEGATION_PATTERN)) {
      for (const owner of owners.slice(match.index ?? 0, (match.index ?? 0) + match[0].length))
        if (!found.has(owner)) found.set(owner, 'negation');
    }
    for (const match of joined.matchAll(AMOUNT_PATTERN)) {
      const raw = match[0].trim();
      if (!raw) continue;
      const compact = raw.replace(/[¥￥$\s]/g, '');
      const body = compact.replace(MEASURE, '');
      const likely =
        DIGIT.test(compact) ||
        /[十百千万亿]/u.test(compact) ||
        MEASURE.test(compact) ||
        (body.length > 1 && NUMERIC.test(body));
      if (!likely) continue;
      for (const owner of owners.slice(match.index ?? 0, (match.index ?? 0) + match[0].length))
        found.set(owner, 'amount');
    }
    for (const word of group) {
      const kind = found.get(word.index);
      if (kind) word.protected = kind;
    }
  }
}

function captionForWord(word: { start: number; end: number }, captions: Caption[]) {
  let best: { id: string; overlap: number } | undefined;
  for (const [index, caption] of captions.entries()) {
    const overlap = Math.min(word.end, caption.end) - Math.max(word.start, caption.start);
    if (overlap > 0 && (!best || overlap > best.overlap)) best = { id: 's' + (index + 1), overlap };
  }
  return best?.id;
}

export function semanticWords(speech: TimelineSpeech, captions: Caption[], fps = 30): SemanticWord[] {
  const words = speech.words.map((word, index): SemanticWord => ({
    wordId: 'w' + (index + 1),
    index,
    captionId: captionForWord(word, captions),
    start: word.start,
    end: word.end,
    startFrame: Math.floor(word.start * fps),
    endFrame: Math.ceil(word.end * fps),
    text: word.text,
    level: word.level,
  }));
  assignProtected(words);
  return words;
}

const FRAME_EPSILON = 1e-7;
const MAX_EDGE_SHIFT = 5;

// 低能量段以秒计。原词界已经安全时不扩剪，否则在词外五帧内找离两端最远的整帧。
function quietEdge(
  target: number,
  lower: number,
  upper: number,
  intervals: readonly { start: number; end: number }[],
  fps: number
) {
  let best: number | undefined;
  let margin = 0;
  for (const gap of intervals) {
    const from = gap.start * fps,
      to = gap.end * fps;
    // 两端各留一帧后还要有一帧连续低能量，排除短促气声之间的瞬时低谷。
    if (to - from < 3 - FRAME_EPSILON) continue;
    const start = Math.ceil(Math.max(lower, from + 1) - FRAME_EPSILON);
    const end = Math.floor(Math.min(upper, to - 1) + FRAME_EPSILON);
    for (let frame = start; frame <= end; frame++) {
      const distance = Math.abs(frame - target);
      if (distance <= FRAME_EPSILON) return frame;
      const clearance = Math.min(frame - from, to - frame);
      if (
        best === undefined ||
        clearance > margin + FRAME_EPSILON ||
        (Math.abs(clearance - margin) <= FRAME_EPSILON && distance < Math.abs(best - target))
      ) {
        best = frame;
        margin = clearance;
      }
    }
  }
  return best;
}

// 初次定位和重新勾选共用相同的实录边界。手动指定词段也必须能整词落在原片帧上。
function speechBounds(
  words: SemanticWord[],
  selected: SemanticWord[],
  frames: number,
  acoustic: boolean,
  fps: number
) {
  const first = selected[0],
    last = selected.at(-1);
  if (!first || !last || !Number.isSafeInteger(frames) || frames <= 0) return;
  for (const [offset, word] of selected.entries()) {
    const source = words[first.index + offset];
    if (
      !source ||
      !word ||
      word.index !== first.index + offset ||
      source.index !== word.index ||
      !word.wordId ||
      word.wordId !== source.wordId ||
      word.start !== source.start ||
      word.end !== source.end ||
      word.text !== source.text ||
      typeof word.text !== 'string' ||
      !word.text.trim() ||
      !word.captionId ||
      word.captionId !== source.captionId ||
      word.level !== 'token' ||
      source.level !== 'token' ||
      source.protected
    )
      return;
    if (
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < 0 ||
      word.end * fps > frames + FRAME_EPSILON ||
      word.end <= word.start ||
      (offset && word.start < selected[offset - 1].end - FRAME_EPSILON)
    )
      return;
  }
  const from = first.start * fps,
    to = last.end * fps;

  // 跨过多词的重叠也要保护。低置信或不足两帧的邻词不能用作切点附近的可靠边界。
  let lower = Math.max(0, from - MAX_EDGE_SHIFT),
    upper = Math.min(frames, to + MAX_EDGE_SHIFT);
  for (const [index, word] of words.entries()) {
    if (index >= first.index && index <= last.index) continue;
    if (!word || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end < word.start) return;
    const reliable =
      word.level === 'token' && word.captionId && (word.end - word.start) * fps >= 2 - FRAME_EPSILON;
    const padding = !acoustic ? 0 : reliable ? 1 : MAX_EDGE_SHIFT + 1;
    if (index < first.index) lower = Math.max(lower, word.end * fps + padding);
    else upper = Math.min(upper, word.start * fps - padding);
  }
  if (lower > from + FRAME_EPSILON || upper < to - FRAME_EPSILON) return;
  return { from, to, lower, upper };
}

export function safeSpeechRange(
  words: SemanticWord[],
  selected: SemanticWord[],
  speech: { unverified: readonly FrameRange[]; quietEdges?: readonly { start: number; end: number }[] },
  frames: number,
  fps = 30
): FrameRange | undefined {
  if (!Array.isArray(speech?.quietEdges) || !Array.isArray(speech.unverified)) return;
  const bounds = speechBounds(words, selected, frames, true, fps);
  if (!bounds) return;
  const { from, to } = bounds;
  let { lower, upper } = bounds;
  for (const span of speech.unverified) {
    if (
      !Number.isSafeInteger(span?.start) ||
      !Number.isSafeInteger(span.end) ||
      span.start < 0 ||
      span.end > frames ||
      span.end <= span.start
    )
      return;
    if (span.end < from) lower = Math.max(lower, span.end + 1);
    else if (span.start > to) upper = Math.min(upper, span.start - 1);
    else return;
  }
  // 扣掉词段中已知的低能量部分，避免把仅剩一瞬的气声当成完整发音。
  let remaining = to - from;
  for (const gap of speech.quietEdges) {
    if (
      !Number.isFinite(gap?.start) ||
      !Number.isFinite(gap.end) ||
      gap.start < 0 ||
      gap.end <= gap.start ||
      gap.end * fps > frames + FRAME_EPSILON
    )
      return;
    remaining -= Math.max(0, Math.min(to, gap.end * fps) - Math.max(from, gap.start * fps));
  }
  if (remaining < 2 - FRAME_EPSILON) return;
  const start = from === 0 ? 0 : quietEdge(from, lower, from, speech.quietEdges, fps);
  const end =
    Math.abs(to - frames) <= FRAME_EPSILON ? frames : quietEdge(to, to, upper, speech.quietEdges, fps);
  if (start === undefined || end === undefined || end - start < 2 || end - start === frames) return;
  return { start, end };
}

function removedBefore(frame: number, ranges: FrameRange[]) {
  let removed = 0;
  for (const range of ranges) {
    if (frame <= range.start) break;
    removed += Math.max(0, Math.min(frame, range.end) - range.start);
  }
  return removed;
}

function mapFrame(frame: number, ranges: FrameRange[]) {
  return Math.max(0, frame - removedBefore(frame, ranges));
}

function mapTime(time: number, ranges: FrameRange[], fps: number) {
  return mapFrame(time * fps, ranges) / fps;
}

function invalid(message: string): never {
  throw new SemanticEditError('invalid_input', message);
}

function notReady(message: string): never {
  throw new SemanticEditError('not_ready', message);
}

// 无逐词表时只在核对过的原句上删字，保留手工标点，不从字符数推算时间。
function keptCaptionText(text: string, words: SemanticWord[], removed: ReadonlySet<number>) {
  const owners = words.flatMap((word) =>
    Array.from({ length: normalizedText(word.text).length }, () => word.index)
  );
  let offset = 0,
    result = '',
    afterCut = false;
  for (const char of text) {
    const length = normalizedText(char).length;
    if (length) {
      afterCut = removed.has(owners[offset]);
      offset += length;
      if (afterCut) continue;
    } else if (afterCut) {
      // 只处理被删词内部和接缝处的分隔符，其他位置的标点、空格和换行照录。
      if (removed.has(owners[offset])) continue;
      if (!result && /[\s，,、；;：:。.!?！？…]/u.test(char)) continue;
      if (/[，,、；;]/u.test(char) && /[，,、；;]$/u.test(result)) continue;
      if (/[ \t]/u.test(char) && /[ \t]$/u.test(result)) continue;
    }
    result += char;
  }
  return result;
}

export function planSemanticEdits(
  timeline: Timeline,
  editing: Editing,
  words: SemanticWord[],
  requests: SemanticCutRequest[],
  blockedRanges: FrameRange[] = [],
  acousticRanges?: ReadonlyMap<number, FrameRange>
) {
  const fps = timeline.fps;
  const sourceFrames = timelineFrames(timeline);
  if (!Array.isArray(requests) || requests.length > 20) invalid('一次最多提交 20 处语义剪辑。');
  if (!requests.length) {
    return {
      timeline,
      editing: { ...editing, captions: normalizeCaptions(editing.captions) },
      cuts: [] as SemanticCut[],
      sourceFrames,
      frames: sourceFrames,
      words,
    };
  }
  const byId = new Map(words.map((word) => [word.wordId, word]));
  const used = new Set<string>();
  const candidates: {
    index: number;
    reason: SemanticReason;
    ids: string[];
    words: SemanticWord[];
    start: number;
    end: number;
  }[] = [];
  const seenIndexes = new Set<number>();
  for (const [position, request] of requests.entries()) {
    if (
      !request ||
      typeof request !== 'object' ||
      !SEMANTIC_REASONS.includes(request.reason) ||
      !Array.isArray(request.wordIds) ||
      !request.wordIds.length ||
      request.wordIds.length > 100
    ) {
      invalid('语义剪辑原因或词段无效。');
    }
    const index = request.index ?? position;
    if (!Number.isSafeInteger(index) || index < 0 || seenIndexes.has(index)) invalid('语义剪辑编号无效。');
    seenIndexes.add(index);
    const resolved = request.wordIds
      .map((id) => {
        if (typeof id !== 'string' || !/^w[1-9][0-9]{0,4}$/.test(id) || used.has(id))
          invalid('词编号重复或格式无效。');
        used.add(id);
        const word = byId.get(id);
        if (!word) invalid('词编号不属于本轮实录。');
        return word;
      })
      .sort((left, right) => left.index - right.index);
    for (let position = 1; position < resolved.length; position++) {
      if (resolved[position].index !== resolved[position - 1].index + 1)
        invalid('每处语义剪辑只能选择连续词段。');
    }
    const protectedWord = resolved.find((word) => word.protected);
    if (protectedWord) invalid('语义剪辑不能删除数字、金额或否定词。');
    const bounds = speechBounds(words, resolved, sourceFrames, acousticRanges !== undefined, fps);
    if (!bounds) notReady('词级时码不完整或切点与相邻词重叠，请先核对原声。');
    const { from, to, lower, upper } = bounds;
    const range = acousticRanges
      ? acousticRanges.get(index)
      : {
          start: Math.floor(from + FRAME_EPSILON),
          end: Math.ceil(to - FRAME_EPSILON),
        };
    if (
      !range ||
      !Number.isSafeInteger(range.start) ||
      !Number.isSafeInteger(range.end) ||
      range.start < lower - FRAME_EPSILON ||
      range.end > upper + FRAME_EPSILON ||
      range.start > from + FRAME_EPSILON ||
      range.end < to - FRAME_EPSILON ||
      range.end <= range.start
    )
      notReady('切点缺少可靠的原声边界。');
    const { start, end } = range;
    if (blockedRanges.some((span) => span.start <= end && span.end >= start)) {
      notReady('词段位于识别时码待核对区间，请先试听或重新转写。');
    }
    candidates.push({
      index,
      reason: request.reason,
      ids: resolved.map((word) => word.wordId),
      words: resolved,
      start,
      end,
    });
  }
  candidates.sort((left, right) => left.start - right.start);
  for (let index = 1; index < candidates.length; index++) {
    if (candidates[index].start < candidates[index - 1].end) invalid('语义剪辑区间不能重叠。');
  }
  const ranges = candidates.map((cut) => ({ start: cut.start, end: cut.end }));
  const removed = new Set(candidates.flatMap((cut) => cut.words.map((word) => word.index)));
  const at = (time: number) => mapTime(time, ranges, fps);
  const nextCaptions: Caption[] = [];
  for (const [captionIndex, caption] of editing.captions.entries()) {
    const captionId = 's' + (captionIndex + 1);
    const ownWords = words.filter((word) => word.captionId === captionId);
    const kept = ownWords.filter((word) => !removed.has(word.index));
    // 单句校验原表，避免按时间重排后把原稿编号绑定到别的句子。
    let timed = caption.word_timing && normalizeCaptions([caption])[0].word_timing?.words;
    let { text, start, end } = caption;
    if (kept.length === ownWords.length) {
      if (
        ranges.some(
          (range) => range.start < end * fps - FRAME_EPSILON && range.end > start * fps + FRAME_EPSILON
        )
      )
        notReady('字幕与词级实录不一致，请先校正字幕或重新转写。');
    } else {
      if (normalizedText(joinSemanticWords(ownWords)) !== normalizedText(text))
        notReady('字幕文字与词级实录不一致，请先校正字幕或重新转写。');
      // 手校分词可以和实录不同。只移除被原片切口完整覆盖的词，不截短或重分配其余词的时长。
      timed = timed?.filter((word) => {
        const from = word.start * fps,
          to = word.end * fps;
        const cut = ranges.find(
          (range) => range.start < to - FRAME_EPSILON && range.end > from + FRAME_EPSILON
        );
        if (!cut) return true;
        if (cut.start > from + FRAME_EPSILON || cut.end < to - FRAME_EPSILON)
          notReady('切点会截断已校字幕中的词，请先核对词级时码。');
        return false;
      });
      text = timed ? timed.map((word) => word.text).join('') : keptCaptionText(text, ownWords, removed);
      const remainingText = normalizedText(text);
      if ((kept.length && !remainingText) || remainingText !== normalizedText(joinSemanticWords(kept)))
        notReady('切点与已校字幕的词级时码不一致，请先核对。');
      if (!kept.length) continue;
      const surviving = timed ?? kept;
      start = surviving[0].start;
      end = surviving.at(-1)!.end;
    }
    start = at(start);
    end = at(end);
    if (end <= start) notReady('删减后字幕时间无效。');
    const mapped: Caption = { id: caption.id, start, end, text };
    if (timed)
      mapped.word_timing = {
        start,
        end,
        words: timed.map((word) => ({ ...word, start: at(word.start), end: at(word.end) })),
      };
    nextCaptions.push(mapped);
  }
  const captions = normalizeCaptions(nextCaptions);
  for (let index = 1; index < captions.length; index++) {
    if (captions[index].start < captions[index - 1].end - 1e-6)
      notReady('删减后字幕发生重叠，请改用整句删减或人工定位。');
  }
  const shifted = cutTimelineRanges(timeline, editing.automation, ranges);
  const frames = timelineFrames(shifted);
  if (frames !== mapFrame(sourceFrames, ranges)) notReady('剪辑后音画时长与切口不符，请先核对时间线。');
  const cuts: SemanticCut[] = candidates.map((cut) => ({
    index: cut.index,
    reason: cut.reason,
    wordIds: cut.ids,
    text: joinSemanticWords(cut.words),
    start: cut.start,
    end: cut.end,
    outputFrame: mapFrame(cut.start, ranges),
  }));
  return {
    timeline: shiftProgramPoints(
      {
        ...timeline,
        clips: shifted.clips,
        ...(shifted.tracks && { tracks: shifted.tracks }),
        ...(shifted.master && { master: shifted.master }),
        ...(shifted.nested && { nested: shifted.nested }),
        ...(shifted.graphics && { graphics: shifted.graphics }),
        ...(shifted.adjustments && { adjustments: shifted.adjustments }),
      },
      ranges,
      frames
    ),
    editing: {
      ...editing,
      ...shiftLanguageCaptions(editing, ranges, timeline.fps),
      captions,
      automation: shifted.automation,
    },
    cuts,
    sourceFrames,
    frames,
    words,
  };
}

export function semanticWordItem(word: SemanticWord, script: boolean) {
  return {
    wordId: word.wordId,
    startFrame: word.startFrame,
    endFrame: word.endFrame,
    level: word.level,
    ...(script
      ? {
          text: word.text,
          ...(word.captionId ? { captionId: word.captionId } : {}),
          ...(word.protected ? { protected: word.protected } : {}),
        }
      : {}),
  };
}

export function semanticComparisonRange(
  sourceFrames: number,
  frames: number,
  cuts: SemanticCut[],
  from: number,
  to: number
) {
  const start = Math.max(0, from),
    end = Math.min(sourceFrames, to);
  const project = (frame: number) => {
    let removed = 0;
    for (const cut of cuts) removed += Math.max(0, Math.min(frame, cut.end) - cut.start);
    return Math.max(0, Math.min(frames, frame - removed));
  };
  return { original: [start, end], candidate: [project(start), project(end)] };
}
