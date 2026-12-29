// 口播精剪只提交有完整词时码的候选。疑似改口、强调和题外话交给审片。
import type { Caption } from '../../renderer/runtime/editing.js';
import type { TimelineSpeech } from './timelineSpeech.ts';
import { semanticWords, type SemanticCutRequest, type SemanticWord } from './semanticEdit.ts';
import { protectedText } from './speechSelection.ts';

type CutReason = 'filler' | 'repetition' | 'retake';
type Line = Pick<Caption, 'start' | 'end' | 'text'>;
export type SemanticCleanupPlan = {
  requests: SemanticCutRequest[];
  flags: { captionId: string; reason: 'tangent' }[];
  stats: Record<CutReason | 'tangent' | 'skippedProtected', number>;
};
export type CaptionCleanupFinding = {
  kind: 'possible_retake' | 'possible_tangent' | 'possible_repeat' | 'possible_filler';
  startFrame: number;
};

const aside =
  /^(?:[顺順]便[说說提](?:一下|一句|下)|题外话|題外話|[說说]句[题題]外[话話]|扯[远遠]了|[说說][远遠]了|另外[说說]一句|[说說]到[这這][个個]|[对對]了[，,])/u;
const restart =
  /^(?:[刚剛]才|[这這]段)?我?(?:[说說][错錯]了|口[误誤]了?|卡了|[讲講][错錯]了)?(?:重[来來]|重[录錄]|重新[来來说說录錄讲講]|我?重[说說讲講])(?:一下|一遍|一次|吧|啊)?$/u;
const hesitation = /^(?:[嗯呃唔]+|um+|uh+)$/iu;
const filler =
  /^(?:[嗯呃唔]+|啊+|那[个個]|就是|[这這][个個]那[个個]|然[后後]呢|[嗯呃]那[个個]|嗯就是|um+|uh+|怎么说呢|怎麼說呢|怎么讲呢|怎麼講呢|就是[说說]|我想想|[让讓]我想想|[该該]怎[么麼][说說]呢)$/iu;
const noiseAsContent =
  /嗯哼|呃逆|[发發]音|[拟擬][声聲][词詞]|[语語][气氣][词詞]|口[头頭][禅禪]|[这這][个個]字/u;
const emphasis =
  /^(?:非常|真的|特别|特別|十分|重要|太多|好像|确实|確實|太好了|一定|[谢謝]{2}(?:大家|各位)?|加油|好的|慢慢|大家好?|我[们們]|[这這][个個]|[这這]些|那[个個]|那些|[左右上下前后後里裡外来來去]+)$/u;
const punctuation = /[，,、：:；;。.!?！？…—-]$/u;
const compact = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');

// “讲一下”是动词补语。与数量、金额和否定表达相邻时仍检查实际选中的词。
export function sensitiveSpeech(text: string) {
  return (
    Boolean(protectedText(text.replace(/(看|聊|说|說|讲|講|介绍|介紹|分享)一下/gu, '$1'))) ||
    /[\p{N}\p{Sc}%％沒無別兩萬億]|(?:^|\s)(?:not|never|no|don't|can't)\b/iu.test(text)
  );
}
export function spokenExample(text: string) {
  return (
    noiseAsContent.test(text) ||
    /[举舉](?:[个個])?例|比如|我[们們]叫|方言|再[说說讲講]一遍|[强強][调調]|重[复複覆]一遍|重要的事|[请請]大家注意|意思是|怎[么麼][说說]的|[“”「」『』]|[?？]/u.test(
      text
    )
  );
}
export function recordingCue(text: string) {
  return restart.test(compact(text));
}
export function fillerPhrase(text: string) {
  return filler.test(compact(text));
}

function adjacent(left: Line, right: Line | undefined) {
  return right && right.start >= left.end - 1e-7 && right.start - left.end <= 2;
}

const unfinished =
  /(?:我想|我[们們]要|[关關][于於]|准[备備]|準備|打算|接下[来來]|[说說]到|[说說]一下|[讲講]一下|聊一下|介[绍紹]一下|[来來][说說]|想[说說])$/u;
function spokenCore(text: string) {
  // 只消除句首过渡和固定的口语变体，保留主语、宾语、程度、日期与结论。
  return compact(text)
    .replace(/^(?:嗯+|呃+|那[么麼]|接下[来來]|然[后後])/u, '')
    .replace(/我[们們][来來](?:看看|看一下)/gu, (match) => match.slice(0, 3) + '看')
    .replace(/(看|聊|[讲講]|介[绍紹])一下/gu, '$1');
}
export function restatement(left: string, right: string) {
  const first = compact(left),
    second = compact(right);
  if (first.length < 4 || second.length < 4 || emphasis.test(first) || /^(.+)\1+$/u.test(first)) return false;
  if (first === second) return true;
  const content = spokenCore(left);
  return content.length >= 6 && content === spokenCore(right);
}

function repeatedLine(left: Line, right: Line | undefined, restartBetween = false): CutReason | undefined {
  if (!right) return;
  const first = compact(left.text),
    second = compact(right.text);
  if (second.length < 4 || aside.test(right.text.trim()) || restart.test(second)) return;
  if (restart.test(first)) return spokenExample(right.text) ? undefined : 'retake';
  if (spokenExample(left.text) || emphasis.test(first)) return;
  if (restatement(left.text, right.text)) return restartBetween ? 'retake' : 'repetition';
  if (
    first.length >= 4 &&
    second.startsWith(first) &&
    second.length - first.length >= 2 &&
    (restartBetween || unfinished.test(first) || /[…—-]$/u.test(left.text.trim()))
  )
    return 'retake';
}

// 同一段话常被识别器分成“开头、口头过渡、完整重说”。只跨过有证据的短过渡。
function continuation(lines: readonly Line[], index: number) {
  const current = lines[index],
    next = lines[index + 1];
  if (!next || !adjacent(current, next)) return;
  if (
    (recordingCue(next.text) || hesitation.test(compact(next.text))) &&
    adjacent(next, lines[index + 2]) &&
    lines[index + 2].start - current.end <= 6
  )
    return { position: index + 2, reset: recordingCue(next.text) };
  return { position: index + 1, reset: false };
}

function repairPrefix(own: SemanticWord[], line: Line, next: Line) {
  if (/[。！？!?.]$/u.test(line.text.trim())) return;
  const target = compact(next.text);
  // 相邻字幕之间只去掉带有中断语气、随后完整重启的尾部，不折叠普通的顶真修辞。
  for (let i = Math.max(1, own.length - 24); i < own.length; i++) {
    const tail = compact(
      own
        .slice(i)
        .map((w) => w.text)
        .join('')
    );
    if (
      tail.length >= 4 &&
      target.length >= tail.length + 2 &&
      target.startsWith(tail) &&
      (unfinished.test(tail) || /[…—-]$/u.test(line.text.trim()))
    )
      return own.slice(i);
  }
}

// 指代词本身不代表赘词。必须在衔接语后另起、两侧有停顿，且后面重新起句。
function isolatedPlaceholder(keys: string[], words: SemanticWord[], i: number, end: number) {
  if (i === 0 || end === keys.length) return false;
  if (
    words[i].start - words[i - 1].end < 0.15 ||
    words[end].start - words[end - 1].end < 0.15 ||
    words[end - 1].end - words[i].start > 0.75
  )
    return false;
  const phrase = keys.slice(i, end).join('');
  if (!/^(?:[这這][个個]|那)$/u.test(phrase)) return false;
  const before = keys.slice(Math.max(0, i - 5), i).join('');
  const after = keys.slice(end, end + 6).join('');
  if (phrase === '那')
    return (
      /(?:因此|所以|然[后後]|[为為]例|[结結]束)$/u.test(before) &&
      /^(?:其[实實]|接下[来來]|[这這]就)/u.test(after)
    );
  return (
    /(?:因此|所以|然[后後]|其[实實]|接下[来來])$/u.test(before) &&
    /^(?:每一[个個条條项項]|[这這][个個]|我[们們]接下[来來])/u.test(after)
  );
}

function fillerSpans(line: Line, own: SemanticWord[], keys: string[]) {
  const ranges: [number, number][] = [];
  const pauses = new Set<number>();
  let at = 0;
  for (const char of line.text) {
    if (punctuation.test(char)) pauses.add(at);
    at += compact(char).length;
  }
  const split = (i: number, offset: number) =>
    i === 0 ||
    i === keys.length ||
    pauses.has(offset) ||
    punctuation.test(own[i - 1].text.trim()) ||
    own[i].start - own[i - 1].end >= 0.18;
  let offset = 0;
  for (let i = 0; i < keys.length;) {
    let to = i + 1;
    for (let end = Math.min(keys.length, i + 8); end > i; end--) {
      const phrase = keys.slice(i, end).join('');
      if (end - i <= 2 && isolatedPlaceholder(keys, own, i, end)) {
        ranges.push([i, end]);
        to = end;
        break;
      }
      if (!filler.test(phrase)) continue;
      const particle = hesitation.test(phrase);
      const separated = split(i, offset) && split(end, offset + phrase.length);
      if (!particle && (!separated || /^(?:啊+|就是|然[后後]呢)$/u.test(phrase))) continue;
      if (!particle && /^(那[个個]|[这這][个個]那[个個])$/u.test(phrase) && i !== 0) continue;
      if (!particle && i === 0 && end === keys.length && /^(?:那[个個]|就是[说說])$/u.test(phrase)) continue;
      if (particle && i !== 0 && !separated && !/^[嗯呃]+$/u.test(phrase)) continue;
      ranges.push([i, end]);
      to = end;
      break;
    }
    offset += keys.slice(i, to).join('').length;
    i = to;
  }
  return ranges;
}

// 句内匹配字符后回到原始词边界，两次分词方式可以不同。
function duplicateSpans(keys: string[]) {
  const ranges: [number, number][] = [];
  const offsets = [0];
  for (const key of keys) offsets.push(offsets.at(-1)! + key.length);
  const text = keys.join('');
  const boundary = new Map(offsets.map((offset, index) => [offset, index]));
  for (let start = 0; start < keys.length; start++) {
    const from = offsets[start];
    for (let mid = Math.min(start + 24, keys.length - 1); mid > start; mid--) {
      const length = offsets[mid] - from;
      if (length < 2 || length > 48) continue;
      const end = boundary.get(offsets[mid] + length);
      if (end === undefined) continue;
      const phrase = text.slice(from, offsets[mid]);
      if (!text.startsWith(phrase, offsets[mid])) continue;
      // 以完整重复组为单位跳过三连强调，防止从中间错配到半个词组。
      if (text.startsWith(phrase, offsets[end])) {
        let after = offsets[end] + length;
        while (text.startsWith(phrase, after)) after += length;
        while (start + 1 < keys.length && offsets[start + 1] < after) start++;
        break;
      }
      if (sensitiveSpeech(phrase) || emphasis.test(phrase) || /^(.+)\1+$/u.test(phrase)) continue;
      if (
        length === 2 &&
        !/^(今天|然后|就是|其实|因为|所以|那么|刚才|现在|这里|还有|这个时候)$/u.test(phrase)
      )
        continue;
      ranges.push([start, mid]);
      start = end - 1;
      break;
    }
  }
  return ranges;
}

export function planSemanticCleanup(
  speech: TimelineSpeech,
  captions: Caption[],
  fps = 30
): SemanticCleanupPlan {
  const plan: SemanticCleanupPlan = {
    requests: [],
    flags: [],
    stats: { filler: 0, repetition: 0, retake: 0, tangent: 0, skippedProtected: 0 },
  };
  const words = semanticWords(speech, captions, fps);
  const groups = captions.map((): SemanticWord[] => []);
  for (const word of words) if (word.captionId) groups[Number(word.captionId.slice(1)) - 1].push(word);
  let total = 0;
  const reliable = captions.map((line, index) => {
    const own = groups[index];
    return (
      own.length > 0 &&
      compact(own.map((w) => w.text).join('')) === compact(line.text) &&
      own.every(
        (w, i) =>
          w.level === 'token' &&
          w.end > w.start &&
          w.start >= line.start - 1e-7 &&
          w.end <= line.end + 1e-7 &&
          (!i || (w.index === own[i - 1].index + 1 && w.start >= own[i - 1].end - 1e-7))
      ) &&
      !speech.unverified?.some((span) => span.start < line.end * fps && span.end > line.start * fps)
    );
  });
  const substantive = captions.some(
    (line) => !filler.test(compact(line.text)) && !restart.test(compact(line.text))
  );
  for (const [index, line] of captions.entries()) {
    if (aside.test(line.text.trim())) {
      plan.flags.push({ captionId: 's' + (index + 1), reason: 'tangent' });
      plan.stats.tangent++;
      continue;
    }
    if (!reliable[index] || !substantive) continue;
    const own = groups[index];
    const key = compact(line.text);
    const propose = (reason: CutReason, selection: SemanticWord[]) => {
      if (
        !selection.length ||
        selection.length > 100 ||
        total + selection.length > 200 ||
        plan.requests.length >= 20
      )
        return;
      const first = selection[0],
        last = selection.at(-1)!;
      const before = words[first.index - 1],
        after = words[last.index + 1];
      const start = Math.max(first.startFrame, before?.endFrame ?? 0);
      const end = Math.min(last.endFrame, after?.startFrame ?? last.endFrame);
      if (
        end - start < 2 ||
        start >= first.endFrame ||
        end <= last.startFrame ||
        selection.some((w) => w.protected) ||
        sensitiveSpeech(selection.map((w) => w.text).join(''))
      ) {
        plan.stats.skippedProtected++;
        return;
      }
      total += selection.length;
      plan.requests.push({ index: plan.requests.length, reason, wordIds: selection.map((w) => w.wordId) });
      plan.stats[reason]++;
    };
    if (spokenExample(line.text)) continue;
    const follow = continuation(captions, index);
    if (follow) {
      const next = captions[follow.position];
      const reason = repeatedLine(line, next, follow.reset);
      const triple = [captions[index - 1], captions[follow.position + 1]].some(
        (other) => other && compact(other.text) === key
      );
      if (
        reliable[follow.position] &&
        !sensitiveSpeech(next.text) &&
        !sensitiveSpeech(line.text) &&
        (!spokenExample(next.text) ||
          (reason === 'retake' && !restart.test(key) && compact(next.text).startsWith(key))) &&
        !triple
      ) {
        if (reason) {
          propose(reason, own);
          continue;
        }
        if (follow.position === index + 1) {
          const interrupted = repairPrefix(own, line, next);
          if (interrupted) {
            propose('retake', interrupted);
            continue;
          }
        }
      }
    }
    if (
      own.some((w) => w.protected === 'negation') ||
      /(?:没有|没|沒|不|别|別|未|非|无|無|勿|莫)/u.test(key)
    ) {
      plan.stats.skippedProtected++;
      continue;
    }
    const keys = own.map((w) => compact(w.text));
    // 数值在同一句中时只考虑两边都停顿的占位词。数值和单位必须原样留下。
    if (own.some((w) => w.protected === 'amount')) {
      for (const [start, end] of fillerSpans(line, own, keys)) {
        if (isolatedPlaceholder(keys, own, start, end)) propose('filler', own.slice(start, end));
      }
      plan.stats.skippedProtected++;
      continue;
    }
    if (keys.some((k) => !k)) continue;
    // 先确定完整重说，再检查独立口癖。重录标记只有在后文复述同一内容时才与旧句一起剪。
    const spans: { start: number; end: number; reason: CutReason }[] = [];
    for (let i = 1; i < keys.length - 1; i++) {
      if (!/^(?:[重口卡我刚剛讲講說说这這嗯呃唔]|um|uh)/iu.test(keys[i])) continue;
      for (let end = Math.min(i + 10, keys.length - 1); end > i; end--) {
        const cue = keys.slice(i, end).join('');
        if (!restart.test(cue) && !hesitation.test(cue)) continue;
        const after = keys.slice(end, end + 49).join('');
        for (let start = Math.max(0, i - 24); start < i; start++) {
          const old = keys.slice(start, i).join('');
          if (old.length < 4 || !after.startsWith(old) || emphasis.test(old)) continue;
          spans.push({ start, end, reason: 'retake' });
          break;
        }
        break;
      }
    }
    for (const [start, end] of duplicateSpans(keys)) spans.push({ start, end, reason: 'repetition' });
    for (const [start, end] of fillerSpans(line, own, keys)) spans.push({ start, end, reason: 'filler' });
    let until = 0;
    for (const { start, end, reason } of spans.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (start < until || (end - start === own.length && captions.length === 1)) continue;
      propose(reason, own.slice(start, end));
      until = end;
    }
  }
  return plan;
}

export function captionCleanupFindings(captions: readonly Line[], fps = 30): CaptionCleanupFinding[] {
  const findings: CaptionCleanupFinding[] = [];
  for (const [index, line] of captions.entries()) {
    const startFrame = Math.floor(line.start * fps);
    const text = line.text.trim(),
      key = compact(text);
    const next = continuation(captions, index);
    const paired = next && repeatedLine(line, captions[next.position], next.reset);
    if (aside.test(text)) findings.push({ kind: 'possible_tangent', startFrame });
    const interrupted = /(.{4,40}?)(?:嗯+|呃+|重[来來]|重新[讲講说說])\1/u.test(key);
    if (
      paired === 'retake' ||
      restart.test(key) ||
      interrupted ||
      /(?:[说說][错錯]了|口[误誤]了?|重新[录錄讲講])[,，。…]/u.test(text)
    )
      findings.push({ kind: 'possible_retake', startFrame });
    // 完全相同的相邻字幕已经由两端的审片器定位，避免重复计数。
    if (
      /(.{2,32})\1/u.test(key) ||
      (paired === 'repetition' && next && text !== captions[next.position].text.trim())
    )
      findings.push({ kind: 'possible_repeat', startFrame });
    if (
      !/^(嗯+|呃+|啊+|那个|就是)[，。！？… ]*$/u.test(text) &&
      (filler.test(key) ||
        /(?:^|[，,。])\s*(?:嗯+|呃+|怎[么麼][说說讲講]呢|就是[说說]|我想想)[，,。]/u.test(text))
    )
      findings.push({ kind: 'possible_filler', startFrame });
  }
  return findings;
}
