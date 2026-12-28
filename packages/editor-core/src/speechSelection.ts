// 将口播文稿中的精确删减建议映射到可信词段，并保持字幕和源时间一致。
import type { Timeline } from './timeline.ts';
import type { TimelineSpeech } from './timelineSpeech.ts';
import type { Editing } from '../../renderer/runtime/editing.js';
import type { TimelineContext, TimelineSkillProposal } from './timelineEditing.ts';
import { planSemanticEdits, semanticWords, type SemanticCutRequest } from './semanticEdit.ts';
import { cutSentences } from './multitrack.ts';

export type SpeechSelectionInput = {
  timeline: Timeline;
  editing: Editing;
  speech: TimelineSpeech;
  contextCaptions: TimelineContext['captions'];
  captionIds: ReadonlyMap<string, string>;
  decisions: TimelineSkillProposal['decisions'];
  excluded: readonly number[];
  removeFillers: boolean;
  scopeAll: boolean;
  expectedDurationFrames: number;
};

export type SpeechSelectionCut = {
  index: number;
  start: number;
  end: number;
  outputFrame: number;
};

export type SpeechSelectionResult = {
  timeline: Timeline;
  editing: Editing;
  cuts: SpeechSelectionCut[];
  frames: number;
  warnings: number[];
};

type FrameSpan = { start: number; end: number };

function ordered(ranges: readonly FrameSpan[]) {
  return [...ranges].sort((left, right) => left.start - right.start);
}

export function mapFrameAcrossRanges(frame: number, ranges: readonly FrameSpan[]) {
  let removed = 0;
  for (const range of ordered(ranges)) {
    if (frame <= range.start) break;
    removed += Math.min(frame, range.end) - range.start;
  }
  return Math.max(0, frame - removed);
}

export function mapFrameBackAcrossRanges(frame: number, ranges: readonly FrameSpan[]) {
  let removed = 0;
  let result = frame;
  for (const range of ordered(ranges)) {
    const start = range.start - removed;
    if (result < start) break;
    result += range.end - range.start;
    removed += range.end - range.start;
  }
  return result;
}

export function subtractFrameRanges(start: number, end: number, ranges: readonly FrameSpan[]) {
  let pieces: [number, number][] = start < end ? [[start, end]] : [];
  for (const range of ordered(ranges)) {
    const next: [number, number][] = [];
    for (const [from, to] of pieces) {
      if (range.end <= from || range.start >= to) {
        next.push([from, to]);
        continue;
      }
      if (range.start > from) next.push([from, Math.min(range.start, to)]);
      if (range.end < to) next.push([Math.max(range.end, from), to]);
    }
    pieces = next;
  }
  return pieces;
}

const compact = (text: string) => text.replace(/[\s，。！？、；：,.!?;:…“”‘’]/gu, '');

export function protectedText(text: string) {
  const value = text.normalize('NFKC').replace(/\s/gu, '');
  const tokens =
    /(?:[+负−-])?(?:百分之)?(?:[\d零〇一二两三四五六七八九十百千万亿]+(?:[.点][\d零〇一二两三四五六七八九]+)?|\.\d+)(?:%|元|块|年|月|日|岁|次|个|遍|天|小时|分钟|秒)?|[¥$]|每[天日周月年]|不要|不能|不会|不是|不用|不行|不必|没有|不止|不到|没|不|别|未|非|无|勿|莫|(?:no|never|not)\b/giu;
  return Array.from(
    value.matchAll(tokens),
    (match) => value.slice(0, match.index).replace(/\p{P}/gu, '').length + ':' + match[0],
  ).join('|');
}

export function resolveOmissions(input: SpeechSelectionInput): SpeechSelectionResult | undefined {
  const {
    timeline,
    editing,
    speech,
    contextCaptions,
    captionIds,
    decisions,
    excluded,
    removeFillers,
    scopeAll,
    expectedDurationFrames,
  } = input;
  if (!timeline || !editing || !speech?.words) throw Error('请先核对时间线和本机实录。');
  if (decisions.length > 20) throw Error('每轮最多 20 处建议。');
  const words = semanticWords(speech, editing.captions);
  const requests: SemanticCutRequest[] = [];
  const sentences: string[] = [];
  const anchors = new Map<string, { start: number; end: number; selected: boolean }[]>();
  const cuts: { index: number; start: number; end: number }[] = [];
  let totalWords = 0;
  for (const [index, item] of decisions.entries()) {
    if (item.type === 'no_change') continue;
    const row = contextCaptions.find((caption) => caption.id === item.captionId);
    const captionId = captionIds.get(item.captionId);
    if (!row || !captionId || (!scopeAll && !row.selected))
      throw Error('删重复建议超出本轮选区。');
    if (item.type === 'flag') continue;
    if (editing.captions.find((caption) => caption.id === captionId)?.text !== row.text)
      throw Error('原句已变化，请重新分析。');
    if (item.type !== 'omit' || (!removeFillers && item.reason === 'filler'))
      throw Error('建议与本轮删减设置不符。');
    if (protectedText(item.quote) || /[\p{N}%％¥￥$]/u.test(item.quote))
      throw Error('数字和否定内容不能自动删除，请人工核对。');
    let start = -1;
    for (let count = 0; count < item.occurrence; count++) {
      start = row.text.indexOf(item.quote, start < 0 ? 0 : start + item.quote.length);
      if (start < 0) throw Error('无法在原句中定位这次重复，请重新分析。');
    }
    const end = start + item.quote.length;
    const spans = anchors.get(captionId) ?? [];
    if (spans.some((span) => span.start < end && start < span.end))
      throw Error('同一处台词不能重复删除。');
    spans.push({ start, end, selected: !excluded.includes(index) && item.quote !== row.text });
    anchors.set(captionId, spans);
    if (excluded.includes(index)) continue;
    const from = compact(row.text.slice(0, start)).length;
    const to = from + compact(item.quote).length;
    const own = words.filter((word) => word.captionId === item.captionId);
    let offset = 0;
    const selected = own.filter((word) => {
      const left = offset;
      offset += compact(word.text).length;
      return offset > from && left < to;
    });
    if (
      from === to ||
      compact(own.map((word) => word.text).join('')) !== compact(row.text) ||
      compact(selected.map((word) => word.text).join('')) !== compact(item.quote) ||
      selected.some(
        (word) =>
          word.start * 30 < row.startFrame - 0.5 ||
          word.end * 30 > row.endFrame + 0.5 ||
          word.protected,
      )
    )
      throw Error('无法将原文对应到完整词段，请核对本机实录。');
    totalWords += selected.length;
    if (selected.length > 100 || totalWords > 200 || sentences.length + requests.length >= 20)
      throw Error('一次最多剪 20 处，每处 100 词，合计 200 词。请减少勾选。');
    if (item.quote === row.text) {
      if (
        (speech.unverified ?? []).some(
          (span) => span.start < row.endFrame && span.end > row.startFrame,
        ) ||
        words.some(
          (word) =>
            word.captionId !== row.id &&
            word.start * 30 < row.endFrame &&
            word.end * 30 > row.startFrame,
        ) ||
        editing.captions.some(
          (caption) =>
            caption.id !== captionId &&
            caption.start * 30 < row.endFrame &&
            caption.end * 30 > row.startFrame,
        ) ||
        own.some((word) => word.end <= word.start) ||
        !speech.captions.some(
          (caption) =>
            compact(caption.text) === compact(row.text) &&
            Math.round(caption.start * 30) === row.startFrame &&
            Math.round(caption.end * 30) === row.endFrame,
        )
      )
        throw Error('整句与实录时码不一致或位于待核对区，请保留原句。');
      sentences.push(captionId);
      cuts.push({ index, start: row.startFrame, end: row.endFrame });
      continue;
    }
    if (selected.length === own.length)
      throw Error('整句删减须完整引用原句，请重新分析。');
    requests.push({ index, reason: item.reason, wordIds: selected.map((word) => word.wordId) });
  }
  if (!requests.length && !sentences.length) return;
  const edited = planSemanticEdits(timeline, editing, words, requests, speech.unverified ?? []);
  for (const cut of edited.cuts) {
    const decision = decisions[cut.index];
    const row =
      decision.type === 'omit'
        ? contextCaptions.find((caption) => caption.id === decision.captionId)
        : undefined;
    if (!row || cut.start < row.startFrame || cut.end > row.endFrame)
      throw Error('实际切口超出当前台词范围。');
    cuts.push({ index: cut.index, start: cut.start, end: cut.end });
  }
  cuts.sort((left, right) => left.start - right.start);
  if (cuts.some((cut, index) => index > 0 && cut.start < cuts[index - 1].end))
    throw Error('删减区间不能重叠。');
  const captions = edited.editing.captions.map((caption) => {
    const spans = anchors.get(caption.id)?.filter((span) => span.selected);
    if (!spans?.length) return caption;
    let text = editing.captions.find((original) => original.id === caption.id)!.text;
    for (const span of spans.sort((left, right) => right.start - left.start))
      text = text.slice(0, span.start) + text.slice(span.end);
    text = text
      .trim()
      .replace(/^[，、,；;]+\s*/u, '')
      .replace(/([，、,；;])[，、,；;]+/gu, '$1');
    if (!compact(text)) throw Error('请保留完整表达，不能拼接删除整句。');
    return { ...caption, text };
  });
  if (
    [...anchors].some(
      ([id, spans]) =>
        spans.some((span) => span.selected) && !captions.some((caption) => caption.id === id),
    )
  )
    throw Error('请保留完整表达，不能拼接删除整句。');
  const wordEdit = { ...edited.editing, captions };
  const next = sentences.length
    ? cutSentences(edited.timeline, wordEdit, sentences)
    : { timeline: edited.timeline, editing: wordEdit };
  const frames = Math.max(...next.timeline.clips.map((clip) => clip.start + clip.duration));
  if (frames !== expectedDurationFrames - cuts.reduce((total, cut) => total + cut.end - cut.start, 0))
    throw Error('剪辑后时长与所选切口不符。');
  let removed = 0;
  const resolved = cuts.map((cut) => {
    const outputFrame = cut.start - removed;
    removed += cut.end - cut.start;
    return { ...cut, outputFrame };
  });
  return {
    timeline: next.timeline,
    editing: next.editing,
    cuts: resolved,
    frames,
    warnings: [],
  };
}
