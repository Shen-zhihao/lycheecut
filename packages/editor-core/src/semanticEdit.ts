// 词级语义候选：只使用本机可信词时码，验证保护词并生成可试听的多轨副本。
import type { Timeline } from './timeline.ts';
import type { TimelineSpeech } from './timelineSpeech.ts';
import { cutTimelineRanges, type FrameRange } from './multitrack.ts';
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
const AMOUNT_PATTERN = /[¥￥$]?\s*(?:百分之)?[0-9０-９零〇一二两三四五六七八九十百千万亿]+(?:[.点][0-9０-９零〇一二两三四五六七八九]+)?\s*(?:%|％|元|块|年|月|日|岁|次|个|遍|天|小时|分钟|秒)?/gu;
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
  return text.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '');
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
      for (const owner of owners.slice(match.index ?? 0, (match.index ?? 0) + match[0].length)) if (!found.has(owner)) found.set(owner, 'negation');
    }
    for (const match of joined.matchAll(AMOUNT_PATTERN)) {
      const raw = match[0].trim();
      if (!raw) continue;
      const compact = raw.replace(/[¥￥$\s]/g, '');
      const body = compact.replace(MEASURE, '');
      const likely = DIGIT.test(compact) || /[十百千万亿]/u.test(compact) || MEASURE.test(compact) || (body.length > 1 && NUMERIC.test(body));
      if (!likely) continue;
      for (const owner of owners.slice(match.index ?? 0, (match.index ?? 0) + match[0].length)) found.set(owner, 'amount');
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

export function semanticWords(speech: TimelineSpeech, captions: Caption[]): SemanticWord[] {
  const words = speech.words.map((word, index): SemanticWord => ({
    wordId: 'w' + (index + 1),
    index,
    captionId: captionForWord(word, captions),
    start: word.start,
    end: word.end,
    startFrame: Math.floor(word.start * 30),
    endFrame: Math.ceil(word.end * 30),
    text: word.text,
    level: word.level,
  }));
  assignProtected(words);
  return words;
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

export function planSemanticEdits(
  timeline: Timeline,
  editing: Editing,
  words: SemanticWord[],
  requests: SemanticCutRequest[],
  blockedRanges: FrameRange[] = [],
) {
  const fps = timeline.fps;
  const sourceFrames = Math.max(0, ...timeline.clips.map(clip => clip.start + clip.duration));
  if (!Array.isArray(requests) || requests.length > 20) invalid('一次最多提交 20 处语义剪辑。');
  if (!requests.length) {
    return { timeline, editing: { ...editing, captions: normalizeCaptions(editing.captions) }, cuts: [] as SemanticCut[], sourceFrames, frames: sourceFrames, words };
  }
  const byId = new Map(words.map(word => [word.wordId, word]));
  const used = new Set<string>();
  const candidates: { index: number; reason: SemanticReason; ids: string[]; first: SemanticWord; last: SemanticWord; words: SemanticWord[]; start: number; end: number }[] = [];
  const seenIndexes = new Set<number>();
  for (const [position, request] of requests.entries()) {
    if (!request || typeof request !== 'object' || !SEMANTIC_REASONS.includes(request.reason) ||
      !Array.isArray(request.wordIds) || !request.wordIds.length || request.wordIds.length > 100) {
      invalid('语义剪辑原因或词段无效。');
    }
    const index = request.index ?? position;
    if (!Number.isSafeInteger(index) || index < 0 || seenIndexes.has(index)) invalid('语义剪辑编号无效。');
    seenIndexes.add(index);
    const resolved = request.wordIds.map(id => {
      if (typeof id !== 'string' || !/^w[1-9][0-9]{0,4}$/.test(id) || used.has(id)) invalid('词编号重复或格式无效。');
      used.add(id);
      const word = byId.get(id);
      if (!word) invalid('词编号不属于本轮实录。');
      return word;
    }).sort((left, right) => left.index - right.index);
    for (let position = 1; position < resolved.length; position++) {
      if (resolved[position].index !== resolved[position - 1].index + 1) invalid('每处语义剪辑只能选择连续词段。');
    }
    if (resolved.some(word => !word.captionId) || resolved.some(word => word.level !== 'token' || word.end <= word.start)) {
      notReady('词级时码不完整，请先重新转写或改用整句删减。');
    }
    const protectedWord = resolved.find(word => word.protected);
    if (protectedWord) invalid('语义剪辑不能删除数字、金额或否定词。');
    const first = resolved[0], last = resolved.at(-1)!;
    const previous = words[first.index - 1], next = words[last.index + 1];
    const start = Math.max(previous ? Math.ceil(previous.end * fps) : 0, Math.floor(first.start * fps));
    const end = Math.min(next ? Math.floor(next.start * fps) : sourceFrames, Math.ceil(last.end * fps));
    if (start >= end || start >= Math.ceil(first.end * fps) || end <= Math.floor(last.start * fps)) {
      notReady('词边界无法落在完整帧上，请改用整句删减或人工定位。');
    }
    if (blockedRanges.some(range => range.start < end && range.end > start)) {
      notReady('词段位于识别时码待核对区间，请先试听或重新转写。');
    }
    candidates.push({ index, reason: request.reason, ids: resolved.map(word => word.wordId), first, last, words: resolved, start, end });
  }
  candidates.sort((left, right) => left.start - right.start);
  for (let index = 1; index < candidates.length; index++) {
    if (candidates[index].start < candidates[index - 1].end) invalid('语义剪辑区间不能重叠。');
  }
  const ranges = candidates.map(cut => ({ start: cut.start, end: cut.end }));
  const removed = new Set(candidates.flatMap(cut => cut.words.map(word => word.index)));
  const nextCaptions: Caption[] = [];
  for (const [captionIndex, caption] of editing.captions.entries()) {
    const captionId = 's' + (captionIndex + 1);
    const ownWords = words.filter(word => word.captionId === captionId);
    const captionStart = Math.round(caption.start * fps), captionEnd = Math.round(caption.end * fps);
    const affected = ranges.some(range => range.start < captionEnd && range.end > captionStart);
    const removedWords = ownWords.filter(word => removed.has(word.index));
    if (!removedWords.length) {
      if (affected) notReady('字幕与词级实录不一致，请先校正字幕或重新转写。');
      nextCaptions.push({ ...caption, start: mapTime(caption.start, ranges, fps), end: mapTime(caption.end, ranges, fps) });
      continue;
    }
    if (normalizedText(joinSemanticWords(ownWords)) !== normalizedText(caption.text)) {
      notReady('字幕文字与词级实录不一致，请先校正字幕或重新转写。');
    }
    const kept = ownWords.filter(word => !removed.has(word.index));
    if (!kept.length) continue;
    const start = mapTime(kept[0].start, ranges, fps);
    const end = mapTime(kept.at(-1)!.end, ranges, fps);
    if (end <= start) notReady('删减后字幕时间无效。');
    nextCaptions.push({ ...caption, start, end, text: joinSemanticWords(kept) });
  }
  const captions = normalizeCaptions(nextCaptions);
  for (let index = 1; index < captions.length; index++) {
    if (captions[index].start < captions[index - 1].end - 1e-6) notReady('删减后字幕发生重叠，请改用整句删减或人工定位。');
  }
  const shifted = cutTimelineRanges(timeline, editing.automation, ranges);
  const frames = Math.max(0, ...shifted.clips.map(clip => clip.start + clip.duration));
  const cuts: SemanticCut[] = candidates.map(cut => ({
    index: cut.index,
    reason: cut.reason,
    wordIds: cut.ids,
    text: joinSemanticWords(cut.words),
    start: cut.start,
    end: cut.end,
    outputFrame: mapFrame(cut.start, ranges),
  }));
  return {
    timeline: { ...timeline, clips: shifted.clips },
    editing: { ...editing, captions, automation: shifted.automation },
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
    ...(script ? { text: word.text, ...(word.captionId ? { captionId: word.captionId } : {}), ...(word.protected ? { protected: word.protected } : {}) } : {}),
  };
}

export function semanticComparisonRange(sourceFrames: number, frames: number, cuts: SemanticCut[], from: number, to: number) {
  const start = Math.max(0, from), end = Math.min(sourceFrames, to);
  const project = (frame: number) => {
    let removed = 0;
    for (const cut of cuts) removed += Math.max(0, Math.min(frame, cut.end) - cut.start);
    return Math.max(0, Math.min(frames, frame - removed));
  };
  return { original: [start, end], candidate: [project(start), project(end)] };
}
