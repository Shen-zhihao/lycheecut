// 模型与本机规则都只提议删原文。按本轮实录重新定位，切点必须同时保护前后原声。
'use strict';
const { shared } = require('./headlessCore.cjs');
const { joinSemanticWords, safeSpeechRange } = shared('semanticEdit');
const { sensitiveSpeech, spokenExample, recordingCue, restatement, fillerPhrase } = shared('semanticCleanup');

const compact = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '');
function resolveQuote(line, own, quote, occurrence) {
  let at = -1;
  for (let i = 0; i < occurrence; i++) {
    at = line.text.indexOf(quote, at === -1 ? 0 : at + quote.length);
    if (at === -1) return;
  }
  if (compact(joinSemanticWords(own)) !== compact(line.text)) return;
  const from = compact(line.text.slice(0, at)).length,
    to = from + compact(quote).length;
  let cursor = 0;
  const selected = own.filter((word) => {
    const start = cursor;
    cursor += compact(word.text).length;
    return start < to && cursor > from;
  });
  if (!selected.length || compact(joinSemanticWords(selected)) !== compact(quote)) return;
  return selected;
}

function evidenceMatches(reason, quote, kept, line, sameLine = false, reset = false) {
  const a = compact(quote),
    b = compact(kept);
  if (reason === 'filler') return fillerPhrase(quote) && !/^(?:啊+|就是|然[后後]呢)$/u.test(a);
  if (reason === 'retake' && recordingCue(a)) return b.length >= 4 && !recordingCue(b);
  if (a.length < 4 || b.length < 4) return false;
  // 改了地名、主体、动作或结果时，字面相似度再高也不能证明原句冗余。
  if (restatement(a, b)) return true;
  if (!b.startsWith(a) || b.startsWith(a + a)) return false;
  if (sameLine && reason === 'repetition') return true;
  return (
    reason === 'retake' &&
    (reset ||
      /[…—-]$/u.test(line.text.trim()) ||
      /(?:想|准[备備]|準備|打算|[说說讲講聊看]一下|介[绍紹]一下|我[们們]要|接下[来來])$/u.test(a))
  );
}

function reliableKeep(keep, words, speech) {
  return (
    words.length > 0 &&
    compact(joinSemanticWords(words)) === compact(keep.text) &&
    words.every(
      (w, i) =>
        w.level === 'token' &&
        w.start >= keep.start - 1e-7 &&
        w.end <= keep.end + 1e-7 &&
        w.end > w.start &&
        (!i || (w.index === words[i - 1].index + 1 && w.start >= words[i - 1].end - 1e-7))
    ) &&
    !speech.unverified.some((span) => span.start < keep.end * 30 && span.end > keep.start * 30)
  );
}

function guardedRequests(speech, captions, words, frames, requests, modelPlan) {
  const decisions = modelPlan?.decisions;
  const review = [];
  const accepted = [];
  const retained = new Set();
  const claimed = new Set();
  let count = 0;
  const groups = captions.map(() => []);
  for (const word of words) if (word.captionId) groups[Number(word.captionId.slice(1)) - 1].push(word);
  const entries = decisions ?? requests;
  for (const [index, item] of entries.entries()) {
    const { reason } = item;
    const captionId = decisions ? item.captionId : words[Number(item.wordIds[0].slice(1)) - 1]?.captionId;
    const position = Number(captionId?.slice(1)) - 1;
    const line = captions[position];
    if (!line) throw Error('snapshot_stale');
    const row = { captionId, reason, status: 'review_only' };
    review.push(row);
    if (reason === 'tangent') continue;
    const selected = decisions
      ? resolveQuote(line, groups[position], item.quote, item.occurrence)
      : item.wordIds.map((id) => words[Number(id.slice(1)) - 1]);
    if (!selected) {
      row.status = 'text_mismatch';
      continue;
    }
    const quote = joinSemanticWords(selected);
    if (
      selected.some((w) => w.protected) ||
      sensitiveSpeech(quote) ||
      spokenExample(line.text) ||
      /^(谢谢|非常|真的|特别|重要|大家|我们|这些|好好|非常非常)$/u.test(compact(quote))
    ) {
      row.status = 'protected';
      continue;
    }
    let survivor;
    if (decisions) {
      if (reason === 'filler') {
        // 单独的指代词和问答语气可能是正文。只有明确的口头停顿才接受模型票。
        if (
          /^那[个個]$/u.test(compact(quote)) &&
          (compact(quote) === compact(line.text) || !line.text.trim().startsWith(item.quote))
        )
          continue;
        if (
          !evidenceMatches(reason, quote, '') ||
          (compact(quote) === compact(line.text) && captions.length === 1)
        )
          continue;
        if (
          !/^(嗯+|呃+|唔+|um+|uh+)$/iu.test(compact(quote)) &&
          !/[，,。！？!?]/u.test(quote) &&
          !line.text.includes(item.quote + '，') &&
          !line.text.includes(item.quote + ',') &&
          compact(quote) !== compact(line.text)
        )
          continue;
      } else {
        survivor = Number(item.keepCaptionId.slice(1)) - 1;
        const keep = captions[survivor];
        if (
          !keep ||
          survivor < position ||
          survivor > position + 3 ||
          keep.start - line.end > 8 ||
          sensitiveSpeech(keep.text) ||
          spokenExample(keep.text) ||
          claimed.has(survivor) ||
          (survivor > position &&
            captions
              .slice(position + 1, survivor)
              .some((gap) => !recordingCue(gap.text) && !fillerPhrase(gap.text)))
        )
          continue;
        const kept =
          survivor === position
            ? joinSemanticWords(groups[position].filter((w) => w.index > selected.at(-1).index))
            : keep.text;
        const reset = captions.slice(position + 1, survivor).some((gap) => recordingCue(gap.text));
        if (!evidenceMatches(reason, quote, kept, line, survivor === position, reset)) continue;
        if (survivor !== position && compact(line.text) !== compact(quote) && !recordingCue(quote)) continue;
        if (!reliableKeep(keep, groups[survivor], speech)) continue;
      }
    }
    if (retained.has(position) || selected.length > 100 || count + selected.length > 200) continue;
    const range = safeSpeechRange(words, selected, speech, frames);
    if (
      !range ||
      accepted.some((cut) => cut.range.start < range.end + 2 && cut.range.end + 2 > range.start)
    ) {
      row.status = 'unsafe_boundary';
      continue;
    }
    if (survivor !== undefined) retained.add(survivor);
    claimed.add(position);
    count += selected.length;
    accepted.push({ index, reason, wordIds: selected.map((w) => w.wordId), range });
    row.status = 'selected';
    row.startFrame = range.start;
    row.endFrame = range.end;
  }
  return { accepted, review };
}
module.exports = { guardedRequests, safeRange: safeSpeechRange };
