// 在本机冻结审片范围，以成片帧号合并媒体疑点与独立的原稿、实录和字幕证据。
import { reviewLines } from '@/domain/editReview';
import type { QualityReport } from '@/domain/exportQuality';
import { subtitleReview, transcriptSource } from '@/domain/multitrack';
import { captionCleanupFindings } from '@/domain/semanticCleanup';
import { projectSpeech } from '@/domain/timelineSpeech';
import { runScopedMedia, type ReviewRange, type TimelineReviewJob } from '@/lib/scopedMedia';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditScope, TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { readPictureQuality, summarizeReview, type Finding, type ReviewIssue } from './findings.ts';

export type { ReviewIssue };
export { requestReviewPriority } from './modelPriority.ts';
export type ReviewReport = {
  version: '工程' | '候选';
  fps?: number;
  coverage: ReviewRange[];
  frames: number;
  issues: ReviewIssue[];
  summary: ReturnType<typeof summarizeReview>['summary'];
  quality?: Pick<QualityReport, 'score' | 'checks' | 'truncated'>;
  unchecked: string[];
  visualTruncated: boolean;
  quietTruncated: boolean;
};

function intersect(range: ReviewRange, coverage: ReviewRange[]) {
  return coverage.flatMap((span) => {
    const startFrame = Math.max(range.startFrame, span.startFrame);
    const endFrame = Math.min(range.endFrame, span.endFrame);
    return startFrame < endFrame ? [{ startFrame, endFrame }] : [];
  });
}

export function prepareReview(app: EditorController, candidate: TimelinePlan | undefined, scope: EditScope) {
  const { timeline, editing, timeMap } = candidate ?? app;
  if (!timeline || (!timeline.clips.length && !timeline.graphics?.length && !timeline.nested?.length))
    throw Error('请先将素材加入时间线。');
  const source = app.compose('', candidate);
  if (!('kind' in source)) throw Error('请先打开多轨工程。');
  const { version, fps, width, height, tracks, clips, master, adjustments } = timeline;
  const frames = Math.max(1, Math.round(timeMap.duration * fps));
  const toFrame = (seconds: number) => Math.round(timeMap.toOutput(seconds) * fps);
  const { captions } = editing;
  const coverage: ReviewRange[] = [];
  const sourceCoverage: { start: number; end: number }[] = [];
  const selected = scope.kind === 'captions' ? new Set(scope.ids) : undefined;
  const clip = scope.kind === 'clip' ? clips.find((item) => item.id === scope.id) : undefined;
  const invalid = Error('选区在当前版本中已变化或超出片尾，请重新选择。');
  if (scope.kind === 'all') {
    sourceCoverage.push({ start: 0, end: timeMap.sourceDuration });
    coverage.push({ startFrame: 0, endFrame: frames });
  } else if (scope.kind === 'clip') {
    if (!clip) throw invalid;
    sourceCoverage.push({ start: clip.start / fps, end: (clip.start + clip.duration) / fps });
    coverage.push({
      startFrame: toFrame(clip.start / fps),
      endFrame: toFrame((clip.start + clip.duration) / fps),
    });
  } else {
    if (!selected?.size || selected.size !== scope.ids.length) throw invalid;
    let found = 0;
    for (const caption of captions) {
      if (!selected.has(caption.id)) continue;
      found++;
      const startFrame = toFrame(caption.start);
      const endFrame = toFrame(caption.end);
      if (endFrame <= startFrame) throw invalid;
      const prior = sourceCoverage.at(-1);
      if (prior && caption.start <= prior.end) prior.end = Math.max(prior.end, caption.end);
      else sourceCoverage.push({ start: caption.start, end: caption.end });
      const last = coverage.at(-1);
      if (last && startFrame <= last.endFrame) last.endFrame = Math.max(last.endFrame, endFrame);
      else coverage.push({ startFrame, endFrame });
    }
    if (found !== selected.size) throw invalid;
  }
  if (coverage.some((span) => span.startFrame >= span.endFrame)) throw invalid;
  // 变速后相邻的源帧可能舍入到同一成片帧。文字归属必须在舍入之前判定。
  const containsSource = (start: number, end: number) =>
    sourceCoverage.some((span) => start >= span.start - 1e-6 && end <= span.end + 1e-6);
  const assets = Object.fromEntries(
    Object.entries(source.assets).map(([slot, asset]) => [
      slot,
      {
        ...asset,
        duration: app.assets[slot].duration,
        has_audio: app.assets[slot].has_audio,
      },
    ])
  );
  const job: TimelineReviewJob = {
    schema_version: 1,
    kind: 'review-timeline',
    reviewKey: crypto.randomUUID(),
    workspaceId: app.editorProject.workspaceId,
    coverage,
    timeline: timeline.nested?.length
      ? source.timeline
      : {
          version,
          fps,
          width,
          height,
          tracks,
          clips,
          ...(master && { master }),
          ...(adjustments && { adjustments }),
          ...(timeline.graphics && { graphics: timeline.graphics }),
        },
    editing: { automation: editing.automation },
    assets,
  };
  const issues: Finding[] = [];
  const unchecked = new Set<string>();
  const add = (kind: Finding['kind'], start: number, end: number, detail?: string) => {
    const startFrame = Math.min(frames - 1, toFrame(start));
    const endFrame = Math.min(frames, Math.max(startFrame + 1, toFrame(end)));
    for (const span of intersect({ startFrame, endFrame }, coverage)) issues.push({ ...span, kind, detail });
  };
  const hasAudio = clips.some((clip) => {
    const asset = assets[clip.asset];
    return (
      !tracks.find((track) => track.id === clip.track)?.muted &&
      (asset.kind === 'audio' || (asset.kind === 'video' && asset.has_audio === true))
    );
  });
  const timing = (!candidate && app.captionProblem) || subtitleReview(timeline, app.assets, captions);
  if (timing) unchecked.add('字幕时码待核对，跳过文字比对');
  if (!captions.length) unchecked.add('缺少字幕');
  for (const [index, caption] of captions.entries()) {
    if (selected && !selected.has(caption.id)) continue;
    if (caption.start >= timeMap.sourceDuration || caption.end > timeMap.sourceDuration + 1e-6)
      add('caption_bounds', caption.start, caption.end, '第 ' + (index + 1) + ' 句超出片尾');
    const previous = captions[index - 1];
    if (previous && previous.end > caption.start + 1e-6)
      add(
        'caption_overlap',
        caption.start,
        Math.min(previous.end, caption.end),
        '第 ' + index + '、' + (index + 1) + ' 句'
      );
  }

  if (!timing) {
    // 先按原片时间和选中编号分段，避免跨选区借用下一句推断重说。共享规则的帧号只用来找回原句。
    let run: typeof captions = [];
    function inspectRun() {
      if (!run.length) return;
      const byFrame = new Map(run.map((line) => [Math.floor(line.start * fps), line]));
      const findings = captionCleanupFindings(run, fps);
      for (const [index, line] of run.entries()) {
        const startFrame = Math.floor(line.start * fps);
        const text = line.text.trim();
        if (run[index - 1]?.text.trim() === text) findings.push({ kind: 'possible_repeat', startFrame });
        if (/^(嗯+|呃+|啊+|那个|就是)[，。！？… ]*$/u.test(text))
          findings.push({ kind: 'possible_filler', startFrame });
      }
      for (const finding of findings) {
        const line = byFrame.get(finding.startFrame);
        if (line) add(finding.kind, line.start, line.end);
      }
      run = [];
    }
    for (const caption of captions) {
      if (
        (selected && !selected.has(caption.id)) ||
        !containsSource(caption.start, caption.end) ||
        toFrame(caption.start) >= toFrame(caption.end)
      ) {
        if (clip && caption.start * fps < clip.start + clip.duration && caption.end * fps > clip.start)
          unchecked.add('台词跨越选区，未比对整句');
        inspectRun();
        continue;
      }
      // 共享规则用起始帧标识原句。同帧起句不能覆盖上一句的时长。
      const previous = run.at(-1);
      if (previous && Math.floor(previous.start * fps) === Math.floor(caption.start * fps)) inspectRun();
      run.push(caption);
    }
    inspectRun();
    issues.sort((left, right) => left.startFrame - right.startFrame);
  }

  // 不能把工程实录的绝对时间套到剪过的候选。优先从源素材的识别缓存重新投影。
  let speech = app.speech;
  if (candidate) {
    const sources = app.editorProject.speechSources;
    if (sources) speech = projectSpeech(timeline, app.assets, sources);
    else if (
      !app.timeline ||
      transcriptSource(timeline, app.assets) !== transcriptSource(app.timeline, app.assets)
    )
      speech = undefined;
  }
  if (!hasAudio) {
    unchecked.add('没有可核对的声音');
    speech = undefined;
  }
  if (!speech?.captions.length) unchecked.add('缺少可用的主轨实录');
  if (
    app.editorProject.speechIncomplete ||
    speech?.unverified.some(
      (span) =>
        intersect({ startFrame: toFrame(span.start / fps), endFrame: toFrame(span.end / fps) }, coverage)
          .length
    )
  )
    unchecked.add('部分实录不完整或时码待核对');
  const { lines, segments } = reviewLines(timeline, app.assets, captions, speech, Boolean(timing));
  if (!segments.length) unchecked.add('缺少可定位的分段原稿');
  for (const row of segments) {
    if (row.kind === 'script_unchecked') {
      if (
        !row.linked ||
        intersect(
          { startFrame: toFrame(row.startFrame / fps), endFrame: toFrame(row.endFrame / fps) },
          coverage
        ).length
      )
        unchecked.add('部分原稿无法与实录对应');
      continue;
    }
    if (row.kind === 'script_number_difference' || row.kind === 'script_wording_difference') {
      const range = { startFrame: toFrame(row.startFrame / fps), endFrame: toFrame(row.endFrame / fps) };
      if (!containsSource(row.startFrame / fps, row.endFrame / fps)) {
        if (intersect(range, coverage).length) unchecked.add('选区仅覆盖部分原稿，未比对整段');
        continue;
      }
      add(row.kind, row.startFrame / fps, row.endFrame / fps, '第 ' + row.original.number + ' 段');
    }
  }
  if (!timing && speech) {
    for (const [index, line] of lines.entries()) {
      if (!line.kind) continue;
      // 半句话的差异可能落在选区之外。只有实录和对应字幕均完整落在同一区间才显示原文。
      const phrase = speech.captions[index];
      const start = Math.min(phrase.start, line.caption?.start ?? Infinity);
      const end = Math.max(phrase.end, line.caption?.end ?? 0);
      if (!containsSource(start, end)) {
        if (intersect({ startFrame: toFrame(start), endFrame: toFrame(end) }, coverage).length)
          unchecked.add('台词跨越选区，未比对整句');
        continue;
      }
      if (selected && line.caption && !selected.has(line.caption.id)) continue;
      const unclear = speech.unverified.some(
        (span) => span.start < line.endFrame && span.end > line.startFrame
      );
      const kind = unclear ? 'alignment_unchecked' : line.kind;
      const detail =
        kind === 'alignment_unchecked'
          ? undefined
          : '实录「' + line.spoken + '」' + (line.caption ? ' · 字幕「' + line.caption.text + '」' : '');
      add(kind, phrase.start, phrase.end, detail);
    }
  }
  return {
    job,
    frames,
    issues,
    unchecked: [...unchecked],
    hasAudio,
    whole: scope.kind === 'all',
    version: candidate ? ('候选' as const) : ('工程' as const),
  };
}

type ReviewInput = ReturnType<typeof prepareReview>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readReview(input: ReviewInput, value: unknown): ReviewReport {
  const {
    frames,
    hasAudio,
    version,
    job: { coverage },
  } = input;
  const unchecked = [...input.unchecked];
  const invalid = Error('审片结果不完整或版本已变化，请重新审片。');
  if (
    !record(value) ||
    value.frames !== frames ||
    (value.reviewKey !== undefined && value.reviewKey !== input.job.reviewKey)
  )
    throw invalid;
  const { audioSamples, visual, visualTruncated, quiet, quietTruncated } = value;
  if (
    !Array.isArray(visual) ||
    visual.length > 200 ||
    typeof visualTruncated !== 'boolean' ||
    (visualTruncated && visual.length !== 200) ||
    !Array.isArray(quiet) ||
    quiet.length > 200 ||
    typeof quietTruncated !== 'boolean' ||
    (quietTruncated && quiet.length !== 200)
  )
    throw invalid;
  if (
    hasAudio
      ? typeof audioSamples !== 'number' ||
        !Number.isSafeInteger(audioSamples) ||
        audioSamples <= 0 ||
        Math.abs(audioSamples - frames * (48000 / input.job.timeline.fps)) > 1920
      : audioSamples !== null || quiet.length > 0
  )
    throw invalid;
  const issues = [...input.issues];
  function append(item: unknown, picture: boolean) {
    if (!record(item)) throw invalid;
    const { startFrame, endFrame } = item;
    if (
      typeof startFrame !== 'number' ||
      typeof endFrame !== 'number' ||
      !Number.isSafeInteger(startFrame) ||
      !Number.isSafeInteger(endFrame) ||
      startFrame < 0 ||
      endFrame > frames ||
      startFrame >= endFrame
    )
      throw invalid;
    const kind = picture ? item.kind : 'quiet';
    if (
      kind !== 'black_frames' &&
      kind !== 'static_picture' &&
      kind !== 'scene_change' &&
      kind !== 'cut_jump' &&
      kind !== 'short_frame' &&
      !(kind === 'quiet' && !picture)
    )
      throw invalid;
    for (const span of intersect({ startFrame, endFrame }, coverage)) issues.push({ ...span, kind });
  }
  for (const item of visual) append(item, true);
  for (const item of quiet) append(item, false);
  let quality: ReviewReport['quality'];
  if (
    input.whole &&
    coverage.length === 1 &&
    coverage[0].startFrame === 0 &&
    coverage[0].endFrame === frames &&
    value.quality !== undefined
  ) {
    const analyzed = readPictureQuality(value.quality, frames, hasAudio, input.job.timeline.fps);
    if (analyzed) {
      quality = analyzed.quality;
      issues.push(...analyzed.findings);
    } else unchecked.push('底片质检范围或数据不符，未采纳该摘要');
  }
  return {
    version,
    frames,
    coverage,
    ...summarizeReview(issues, coverage),
    fps: input.job.timeline.fps,
    quality,
    unchecked,
    visualTruncated,
    quietTruncated,
  };
}

export async function reviewTimeline(
  input: ReviewInput,
  signal: AbortSignal,
  progress: (message: string) => void = () => {}
): Promise<ReviewReport> {
  signal.throwIfAborted();
  const value = await runScopedMedia(input.job, signal, ({ stage, percent }) => {
    const title =
      stage === 'verify-decode'
        ? '正在核对画面和声音'
        : stage === 'waiting-media'
          ? '正在等待本机媒体任务'
          : '正在准备审片副本';
    progress(title + (percent === undefined ? '' : ' · ' + Math.floor(percent) + '%'));
  });
  signal.throwIfAborted();
  return readReview(input, value);
}
