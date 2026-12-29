// 在当前主轨上核对实录和字幕，只让有原声边界的本地建议进入试听副本。
import { reviewLines } from '@/domain/editReview';
import { mainAudioClips, subtitleReview, type FrameRange } from '@/domain/multitrack';
import { planSemanticCleanup } from '@/domain/semanticCleanup';
import {
  joinSemanticWords,
  planSemanticEdits,
  safeSpeechRange,
  semanticWords,
  type SemanticCutRequest,
} from '@/domain/semanticEdit';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { automaticCutProblem } from '@/pages/smartEdit/lib/editProposal';
import { wholeSource, type WholeResult } from './index';
import { semanticReport } from './script';

export async function localSemanticProposal(
  app: EditorController,
  signal: AbortSignal
): Promise<WholeResult> {
  const { timeline, editing, assets } = app;
  if (!timeline?.clips.length) throw Error('请先在主轨添加有原声的视频。');
  if (app.captionProblem || subtitleReview(timeline, assets, editing.captions))
    throw Error('主轨与字幕时码不匹配，请先在文稿中核对。');
  const { music, masterVoice, frames } = wholeSource(timeline, editing, assets);
  if (music.length) throw Error('本地语义试剪暂不支持独立配乐，请使用纯主轨副本。');
  if (frames !== Math.round(app.sourceDuration * timeline.fps))
    throw Error('当前工程与复核时码不匹配，请重新检查主轨。');
  // 同一素材的连续源区间可能被合并，按覆盖帧数核对原声。
  const audibleFrames = mainAudioClips(timeline).reduce((total, clip) => total + clip.duration, 0);
  if (timeline.master?.muted || audibleFrames !== frames) throw Error('请先检查主轨是否全程启用原声。');
  for (const clip of timeline.clips) {
    const problem = automaticCutProblem(timeline, clip);
    if (problem) throw Error(problem);
    if (clip.stem || clip.stemPair || (clip.detachedFrom && !masterVoice.includes(clip)))
      throw Error('本地语义试剪需要原声视频或连续的多机位主声。');
  }

  // 临时识别不更新工程实录缓存，也不替换已有字幕或原稿。
  const speech = app.speech?.words.length ? app.speech : await app.analyzeSpeech(false, true);
  signal.throwIfAborted();
  if (!speech?.words.length || !speech.captions.length) throw Error('没有可核对的词级实录，已保留原片。');
  const captions = editing.captions.length ? editing.captions : speech.captions;
  const { lines } = reviewLines(timeline, assets, captions, speech, false);
  if (
    lines.length !== captions.length ||
    lines.some((line) => line.kind) ||
    speech.captions.some((line) => line.end * timeline.fps > frames + 1e-6)
  )
    throw Error('实录与当前字幕的台词或时码不匹配，已保留原片。请先核对台词。');

  const { requests, stats, flags } = planSemanticCleanup(speech, captions, timeline.fps);
  const words = semanticWords(speech, captions, timeline.fps);
  const byId = new Map(words.map((word) => [word.wordId, word]));
  const accepted: SemanticCutRequest[] = [];
  const ranges = new Map<number, FrameRange>();
  const preserved: NonNullable<WholeResult['localCleanup']>['preserved'] = [];
  for (const [position, request] of requests.entries()) {
    const index = request.index ?? position;
    const selected = request.wordIds.map((id) => {
      const word = byId.get(id);
      if (!word) throw Error('实录已变化，请重新试剪。');
      return word;
    });
    const range = safeSpeechRange(words, selected, speech, frames, timeline.fps);
    // 两处原词互不重叠，向外寻找低能量切口后仍可能挤掉中间的留白。
    if (
      !range ||
      [...ranges.values()].some((cut) => cut.start < range.end + 2 && cut.end + 2 > range.start)
    ) {
      preserved.push({
        text: joinSemanticWords(selected),
        start: selected[0].startFrame,
        end: selected[selected.length - 1].endFrame,
        reason: range ? 'adjacent' : 'boundary',
      });
      continue;
    }
    ranges.set(index, range);
    accepted.push({ ...request, index });
  }
  if (!accepted.length) {
    if (preserved.length)
      throw Error('已保留原片。缺少可靠的原声边界，请在「核对台词」中重新识别原声或手动试听。');
    throw Error('未发现可安全试剪的口癖、重复或重说。数字、金额、否定词、题外话和时码待核对的片段均已保留。');
  }
  const initial = planSemanticEdits(
    timeline,
    { ...editing, captions },
    words,
    accepted,
    speech.unverified,
    ranges
  );
  return {
    ...semanticReport(app, initial, captions, speech.unverified),
    aligned: !editing.captions.length,
    localCleanup: {
      speech,
      ranges,
      preserved,
      protectedCount: stats.skippedProtected,
      tangentCount: flags.length,
    },
  };
}
