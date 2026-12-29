// 原稿按原始分段版本和素材源区间定位。字幕是用户编辑结果，不作为原声正确的依据。
import { sourceRanges, speechWindow, type MultitrackTimeline } from './multitrack.ts';
import type { TimelineSpeech } from './timelineSpeech.ts';
import type { EditorAsset } from './types.ts';
import type { Caption } from '../../renderer/runtime/editing.js';
import { validClipOverlaps } from '../../renderer/runtime/timelineBounds.js';
import type { ReviewRow } from '../../renderer/runtime/wholeEdit.js';

export const originalTextLimit = 2000;

export function validOriginalId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

export type OriginalSegment = {
  projectId: string;
  segmentId: string;
  versionId: string;
  number: number;
  slot: string;
  sha256: string;
  start: number;
  end: number;
  text: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function readOriginals(value: unknown): OriginalSegment[] | undefined {
  if (value === undefined) return;
  const invalid = Error('原稿关联无效，请检查工程版本。');
  if (!Array.isArray(value) || value.length > 100) throw invalid;
  const slots = new Set<string>();
  return value.map((entry: unknown) => {
    if (!isRecord(entry)) throw invalid;
    const { projectId, segmentId, versionId, number, slot, sha256, start, end, text } = entry;
    if (
      !validOriginalId(projectId) ||
      !validOriginalId(segmentId) ||
      !validOriginalId(versionId) ||
      typeof slot !== 'string' ||
      !/^asset_[a-zA-Z0-9_-]+$/.test(slot) ||
      slots.has(slot) ||
      typeof number !== 'number' ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      number > 100 ||
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > originalTextLimit ||
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > 108000
    )
      throw invalid;
    slots.add(slot);
    return { projectId, segmentId, versionId, number, slot, sha256, start, end, text };
  });
}

// 按亿、万、个分组。无法确定读法时保留数字串，不丢弃单位或用浮点近似。
function quantity(value: string) {
  const digits = '零一二三四五六七八九';
  const number = value
    .replaceAll('两', '二')
    .replaceAll('〇', '零')
    .replaceAll('点', '.')
    .replace(/[零一二三四五六七八九]/gu, (digit) => String(digits.indexOf(digit)));
  const [integer, fraction] = number.split('.');
  if (!/[十百千万亿]/u.test(integer)) return number;
  const groups = /^(?:([0-9千百十]+)亿)?(?:([0-9千百十]+)万)?([0-9千百十]*)$/u.exec(integer);
  if (!groups) return number;
  let total = 0;
  for (const [index, group] of groups.slice(1).entries()) {
    if (!group) continue;
    const scale = [100000000, 10000, 1][index];
    if (/^\d{1,4}$/u.test(group)) {
      // 一万五与一万零五的末位分别是千位和个位。
      const abbreviated = index === 2 && total > 0 && group.length === 1 && !fraction;
      total += Number(group) * (abbreviated ? (groups[2] ? 1000 : 10000000) : scale);
      continue;
    }
    const parts = /^(?:([1-9])千)?(?:0?([1-9])百)?(?:0?([1-9]?)十)?(0?[1-9])?$/u.exec(group);
    if (!parts) return number;
    const [, thousands, hundreds, tens, ones] = parts;
    const high = Number(thousands ?? 0) * 1000 + Number(hundreds ?? 0) * 100;
    const ten = tens === undefined ? 0 : Number(tens || '1') * 10;
    // 一百五 = 150，一百零五 = 105。明确的零位不能按省略单位处理。
    const short = !fraction && !ten && ones?.length === 1;
    total += (high + ten + Number(ones ?? 0) * (short ? (hundreds ? 10 : 100) : 1)) * scale;
  }
  return String(total) + (fraction ? '.' + fraction : '');
}
function representation(text: string) {
  const values: string[] = [];
  const normalized = text
    .normalize('NFKC')
    .replace(
      /(?:([负−-])\s*)?(百分之)?([0-9零〇一二两三四五六七八九十百千万亿]+(?:[.点][0-9零〇一二两三四五六七八九]+)?)(?:\s*(%))?/gu,
      (
        _,
        sign: string | undefined,
        percent: string | undefined,
        amount: string,
        suffix: string | undefined
      ) => {
        values.push((sign ? '-' : '') + quantity(amount) + (percent || suffix ? '%' : ''));
        return '数值';
      }
    )
    .replace(/[\s\p{P}]/gu, '');
  return { numbers: values.join('|'), normalized };
}
function difference(left: string, right: string) {
  const first = representation(left),
    second = representation(right);
  if (first.numbers !== second.numbers) return 'number_difference';
  if (first.normalized !== second.normalized) return 'wording_difference';
}

export function reviewLines(
  timeline: MultitrackTimeline | undefined,
  assets: Record<string, EditorAsset>,
  captions: Caption[],
  speech: TimelineSpeech | undefined,
  captionProblem: boolean
) {
  const fps = timeline?.fps ?? 30;
  let compared = 0,
    cursor = 0;
  const phrases = speech?.captions ?? [];
  const lines = phrases.map((phrase, index) => {
    while (cursor < captions.length && captions[cursor].end <= phrase.start) cursor++;
    const current = captions[cursor];
    const startFrame = Math.floor(phrase.start * fps),
      endFrame = Math.ceil(phrase.end * fps);
    const overlapping = current && current.start < phrase.end;
    const ambiguous =
      captionProblem ||
      (overlapping &&
        (Math.abs(current.start - phrase.start) > 0.25 ||
          Math.abs(current.end - phrase.end) > 0.25 ||
          phrases[index - 1]?.end > current.start ||
          phrases[index + 1]?.start < current.end ||
          captions[cursor + 1]?.start < phrase.end));
    if (overlapping && !ambiguous) compared++;
    return {
      startFrame,
      endFrame,
      spoken: phrase.text,
      caption: overlapping ? current : undefined,
      kind: ambiguous
        ? 'alignment_unchecked'
        : !overlapping
          ? 'missing_caption'
          : difference(phrase.text, current.text),
    } as const;
  });
  const track = timeline?.tracks.find((item) => item.kind === 'video');
  const trackClips = timeline?.clips.filter((clip) => clip.track === track?.id) ?? [];
  const ranges = sourceRanges(trackClips);
  const projected = ranges.map(speechWindow);
  // 合法叠化两侧各让一半仍能核对；其他重叠无法确定台词来源，保持待核对。
  const transitions = validClipOverlaps(trackClips);
  const segments = (timeline?.originals ?? []).map((original) => {
    const matches = ranges.filter((clip) => clip.asset === original.slot);
    const clip = matches[0],
      file = assets[original.slot];
    const { start: startFrame, end: endFrame } = projected[ranges.indexOf(clip)] ?? { start: 0, end: 0 };
    const overlaps = (item: Caption) =>
      item.start * fps < endFrame - 1e-6 && item.end * fps > startFrame + 1e-6;
    const contained = (item: Caption) =>
      item.start * fps >= startFrame - 1e-6 && item.end * fps <= endFrame + 1e-6;
    const actual = phrases.filter(overlaps);
    const subtitles = captionProblem ? [] : captions.filter(contained);
    const linked =
      matches.length === 1 &&
      file?.sha256 === original.sha256 &&
      !file.missing &&
      file.kind === 'video' &&
      file.has_audio !== false &&
      track &&
      !track.muted &&
      !track.hidden &&
      clip.in === original.start &&
      clip.in + clip.duration === original.end &&
      transitions;
    const complete =
      linked &&
      actual.length > 0 &&
      actual.every(contained) &&
      !speech?.unverified.some((span) => span.clipId === clip.id);
    const spoken = linked ? actual.map((item) => item.text).join('') : '';
    const issue = complete && difference(original.text, spoken);
    const kind = !complete ? 'script_unchecked' : issue ? 'script_' + issue : undefined;
    return { original, startFrame, endFrame, spoken, subtitles, kind, linked };
  });
  return { compared, lines, segments };
}

export function comparisonRange(
  result: { sourceFrames: number; frames: number; rows: ReviewRow[] },
  from: number,
  to: number
) {
  const start = Math.max(0, from),
    end = Math.min(result.sourceFrames, to);
  const project = (frame: number) => {
    let removed = 0;
    for (const row of result.rows) {
      if (row.status === 'preserved') continue;
      const cut = row.attempts[row.attempts.length - 1];
      removed += Math.max(0, Math.min(frame, cut.end) - cut.start);
    }
    return Math.min(result.frames, frame - removed);
  };
  return { original: [start, end], candidate: [project(start), project(end)] };
}
