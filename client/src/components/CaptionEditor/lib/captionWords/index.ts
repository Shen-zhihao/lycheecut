// 只将当前主轨投影中完整、可核对的原声词绑定到工程字幕。
import type { TimelineSpeech } from '@/domain/timelineSpeech';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

type Editing = EditorController['editing'];
type Caption = Editing['captions'][number];
type WordTiming = NonNullable<Caption['word_timing']>;
// 相邻片段换算源时间时，叠化中点可能有浮点尾差。
const tolerance = 1e-8;

function matchWords(
  caption: Caption,
  displayEnd: number,
  speech: TimelineSpeech,
  first: number
): WordTiming | undefined {
  const { start, end, text } = caption;
  // unverified 使用主轨帧，词和字幕使用变速前的秒数。
  if (
    speech.unverified.some((span) => span.start < end * 30 - tolerance && span.end > start * 30 + tolerance)
  )
    return;
  const words: WordTiming['words'] = [];
  let offset = 0;
  let previous = start;
  for (let index = first; index < speech.words.length; index++) {
    const word = speech.words[index];
    // 后句提前入场时，仍按前句原时码核对全文。排版保留尾词，显示在后句开始时截断。
    if (word.start >= end - tolerance) break;
    if (word.start >= displayEnd - tolerance && (!words.length || !text.slice(offset).trim())) break;
    if (word.level !== 'token' || word.start < previous || word.end <= word.start || word.end > end) return;
    // 保留原句空格、换行和标点，不对同音字、漏字或改写后的文字推算时长。
    const token = word.text.trim();
    const begin = offset;
    while (offset < text.length && /\s/u.test(text[offset])) offset++;
    if (!token || !text.startsWith(token, offset)) return;
    offset += token.length;
    words.push({ start: word.start, end: word.end, text: text.slice(begin, offset), level: 'token' });
    previous = word.end;
  }
  const last = words.at(-1);
  if (!last || text.slice(offset).trim()) return;
  last.text += text.slice(offset);
  return { start, end, words };
}

// 预览与导出均可传入当前主轨的投影。没有新证据时清除旧时码，结果未变则保留引用。
export function withCaptionWords(editing: Editing, speech?: TimelineSpeech): Editing {
  const { word_mode } = editing.caption_style;
  const active = word_mode === 'highlight' || word_mode === 'reveal';
  if (!active && !editing.captions.some((caption) => caption.word_timing)) return editing;
  let first = 0;
  let changed = false;
  const captions = editing.captions.map((caption, index) => {
    const { word_timing, ...line } = caption;
    let timing: WordTiming | undefined;
    if (active && speech) {
      while (
        first < speech.words.length &&
        speech.words[first].end <= line.start + tolerance &&
        speech.words[first].start < line.start - tolerance
      )
        first++;
      const displayEnd = Math.min(line.end, editing.captions[index + 1]?.start ?? Infinity);
      timing = matchWords(line, displayEnd, speech, first);
    }
    if (!timing && !word_timing) return caption;
    if (
      timing &&
      word_timing &&
      timing.start === word_timing.start &&
      timing.end === word_timing.end &&
      timing.words.length === word_timing.words.length &&
      timing.words.every((word, position) => {
        const old = word_timing.words[position];
        return word.text === old.text && word.start === old.start && word.end === old.end;
      })
    )
      return caption;
    changed = true;
    return timing ? { ...line, word_timing: timing } : line;
  });
  return changed ? { ...editing, captions } : editing;
}
