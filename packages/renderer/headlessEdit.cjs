// 独立后台进程只返回候选及本地核验证据，申请、确认和写入由宿主处理。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { normalizeEditing } = require('./runtime/editing.js');
const { alignedSegments, chooseGaps, reviewedCuts, mergeCuts } = require('./runtime/wholeEdit.js');
const { timelineProjection } = require('./timeline.cjs');
const { runPauseTrial } = require('./pauseEdit.cjs');
const { runTranscribeJob } = require('./transcribe-run.cjs');
const { verifyAssets } = require('./job.cjs');
const { WHISPER_MODEL, MEDIUM_MODEL } = require('./whisper-model.cjs');
const { hashFile } = require('./media-cache.cjs');
const { runTimeline } = require('./timeline-run.cjs');
const { measureMovie } = require('./wholeReview.cjs');

const { shared } = require('./headlessCore.cjs');
const { editCandidate, requireLinearSource } = require('./headlessCandidates.cjs');
const { captionStyleChange } = shared('editCandidates');
const { protectedText, mapFrameAcrossRanges, mapFrameBackAcrossRanges, subtractFrameRanges } =
  shared('speechSelection');
const { semanticWords, planSemanticEdits, SemanticEditError } = shared('semanticEdit');
const { guardedRequests } = require('./semanticGuard.cjs');
const { planSemanticCleanup } = shared('semanticCleanup');

const { projectSpeech, speechSources, readSpeech } = shared('timelineSpeech');
const { transcriptSource, subtitleReview } = shared('multitrack');

// 校对只替换指定句内唯一、原文完全匹配的词组，保留时间边界和没有涉及的手校字幕。
function corrected(captions, rules) {
  if (!rules) return captions;
  if (!Array.isArray(rules) || !rules.length || rules.length > 20) throw Error('invalid_input');
  const changes = new Map();
  for (const rule of rules) {
    if (
      !/^s[1-9][0-9]{0,3}$/.test(rule?.captionId) ||
      [rule.from, rule.to].some((x) => typeof x !== 'string' || !x.trim() || Array.from(x).length > 64) ||
      rule.from === rule.to
    )
      throw Error('invalid_input');
    const index = Number(rule.captionId.slice(1)) - 1;
    const item = captions[index];
    if (!item || !item.text.includes(rule.from)) throw Error('snapshot_stale');
    if (changes.has(index) || item.text.indexOf(rule.from) !== item.text.lastIndexOf(rule.from))
      throw Error('invalid_input');
    const text = item.text.replace(rule.from, () => rule.to);
    // 只比较本轮替换中的保护词位置。句外剩余内容允许整体平移，仍检查跨边界的正负号与单位。
    const protectedValues = (value) => protectedText(value).replace(/(^|\|)\d+:/g, '$1');
    if (
      text.length > 2000 ||
      protectedText(rule.from) !== protectedText(rule.to) ||
      protectedValues(item.text) !== protectedValues(text)
    )
      throw Error('not_ready');
    const replacement = { ...item, text };
    delete replacement.word_timing;
    changes.set(index, replacement);
  }
  return captions.map((item, i) => changes.get(i) ?? item);
}

function pauseFrames(keepMs = 400) {
  if (!Number.isInteger(keepMs) || keepMs < 34 || keepMs > 3000) throw Error('invalid_input');
  return Math.ceil((keepMs * 30) / 1000);
}

function selectGaps(source, keepMs, indices) {
  const keepFrames = pauseFrames(keepMs);
  const { timeline, assets, speech } = source;
  const editing = normalizeEditing(source.editing);
  if (subtitleReview(timeline, assets, editing.captions)) throw Error('not_ready');
  const captions = editing.captions.length
    ? alignedSegments(editing.captions, speech, timeline)
    : speech?.captions;
  if (!captions?.length) throw Error('not_ready');
  const { frames } = requireLinearSource(source, { ...editing, captions }, true);
  const capacity = 100 - timeline.clips.length;
  if (indices && (!indices.length || indices.length > capacity || new Set(indices).size !== indices.length))
    throw Error('invalid_input');
  const { chosen, skipped } = chooseGaps(captions, keepFrames, speech, capacity, indices);
  return { editing: { ...editing, captions }, chosen, frames, keepFrames, skipped };
}

function makeCandidate(source, action, args) {
  const { timeline, assets, speech } = source;
  const editing = normalizeEditing(source.editing);
  if (action === 'preview_timeline' || action === 'preview_splits')
    return editCandidate(source, action, args, editing);
  const subtitles = args.visible ?? source.subtitles;
  if (action !== 'preview_transcript_edits' && subtitleReview(timeline, assets, editing.captions))
    throw Error('snapshot_stale');
  const style = captionStyleChange(editing.caption_style, args.style);
  if ('code' in style || typeof subtitles !== 'boolean') throw Error('invalid_input');
  editing.caption_style = style.nextStyle;
  if (action === 'preview_transcript_edits') {
    if (!speech?.captions?.length || speech.unverified?.length) throw Error('not_ready');
    editing.captions = corrected(speech.captions, args.corrections);
    return {
      timeline: { ...timeline, transcriptSource: transcriptSource(timeline, assets) },
      editing: normalizeEditing(editing),
      subtitles: true,
      changes: editing.captions.length,
    };
  }
  const changes = style.changes.length + Number(subtitles !== source.subtitles);
  if (action !== 'preview_caption_style' || !changes) throw Error('invalid_input');
  return { timeline, editing, subtitles, changes };
}

// 停顿筛选只用词和待核对区间。保留的词和字幕使用同一个剪后时钟。
function mapSpeechThroughCuts(speech, cuts) {
  if (!cuts.length) return speech;
  const removed = new Set(cuts.flatMap((cut) => cut.wordIds));
  const project = (frame) => mapFrameAcrossRanges(frame, cuts);
  return {
    words: speech.words.flatMap((word, index) =>
      removed.has('w' + (index + 1))
        ? []
        : [
            {
              ...word,
              start: project(word.start * 30) / 30,
              end: project(word.end * 30) / 30,
            },
          ]
    ),
    unverified: (speech.unverified ?? []).map((span) => ({
      ...span,
      start: project(span.start),
      end: project(span.end),
    })),
  };
}

async function candidateForGaps(source, args, signal, { allowEmpty = false } = {}) {
  const { chosen, editing, keepFrames, frames, skipped } = selectGaps(source, args.keepMs, args.indices);
  editing.captions = corrected(editing.captions, args.corrections);
  if (!chosen.length) {
    if (!allowEmpty) throw Error('no_changes');
    return {
      timeline: source.timeline,
      editing,
      subtitles: args.subtitles ?? source.subtitles,
      changes: 0,
      preserved: skipped,
      cuts: [],
    };
  }
  // 已确认是原速。试剪与最终候选共用同一份副本，避免分割后沿用未裁剪的素材用量。
  const original = {
    ...source.timeline,
    clips: source.timeline.clips.map((clip) => {
      if (clip.sourceDuration !== clip.duration) return clip;
      const next = { ...clip };
      delete next.sourceDuration;
      return next;
    }),
  };
  let review;
  await runPauseTrial(
    {
      schema_version: 1,
      kind: 'pause-trial',
      reviewed: true,
      timeline: original,
      assets: source.assets,
      editing,
      scope: {
        mode: 'whole',
        keepFrames,
        fitInnerSilence: args.preset === 'aggressive',
        indices: chosen.map((row) => row.index),
      },
    },
    {
      signal,
      emit(event, data) {
        if (event === 'pause-trial') review = data;
      },
    }
  );
  const { cuts, rows, removed } = reviewedCuts(chosen, keepFrames, frames, review);
  if (!cuts.length && !allowEmpty) throw Error('no_changes');
  const merged = mergeCuts(original, editing, cuts);
  if (merged.frames !== frames - removed) throw Error('preview_failed');
  const timeline = { ...merged.timeline, transcriptSource: transcriptSource(merged.timeline, source.assets) };
  return {
    timeline,
    editing: merged.editing,
    subtitles: args.subtitles ?? source.subtitles,
    changes: cuts.length + (args.corrections?.length ?? 0),
    preserved: rows.length - cuts.length + skipped,
    cuts: cuts.map(({ start, end }) => ({ startFrame: start, endFrame: end })),
  };
}

async function candidateWithSemantics(source, args, signal) {
  const { timeline, assets, speech } = source;
  const editing = normalizeEditing(source.editing);
  if (!speech?.words?.length || !speech?.captions?.length) {
    if (args.semanticPlan) throw Error('not_ready');
    return candidateForGaps(source, args, signal);
  }
  const captions = editing.captions.length
    ? alignedSegments(editing.captions, speech, timeline)
    : speech.captions;
  if (!captions.length) return candidateForGaps(source, args, signal);
  if (subtitleReview(timeline, assets, editing.captions)) throw Error('snapshot_stale');
  const cleaned = { ...editing, captions: corrected(captions, args.corrections) };
  const plan = args.semanticPlan ? { requests: [] } : planSemanticCleanup(speech, cleaned.captions);
  const words = semanticWords(speech, cleaned.captions);
  const { accepted, review } = guardedRequests(
    speech,
    cleaned.captions,
    words,
    Math.max(...timeline.clips.map((clip) => clip.start + clip.duration)),
    plan.requests,
    args.semanticPlan
  );
  // 题外话只给出待核对编号，不自动剪，也不把原句写入 MCP 回执。
  for (const flag of plan.flags ?? []) {
    if (review.length >= 20) break;
    review.push({ ...flag, status: 'review_only' });
  }
  // 无存档字幕时，本轮实录字幕来自当前主轨；补上同一主轨指纹，避免被误判为旧字幕。
  let semanticTimeline = editing.captions.length
    ? timeline
    : { ...timeline, transcriptSource: transcriptSource(timeline, assets) };
  let semanticEditing = cleaned;
  let semanticCuts = [];
  if (accepted.length) {
    requireLinearSource(source, cleaned);
    try {
      const result = planSemanticEdits(
        timeline,
        cleaned,
        words,
        accepted,
        speech.unverified,
        new Map(accepted.map((item) => [item.index, item.range]))
      );
      semanticTimeline = {
        ...result.timeline,
        transcriptSource: transcriptSource(result.timeline, assets),
      };
      semanticEditing = result.editing;
      semanticCuts = result.cuts;
    } catch (error) {
      throw Error(error instanceof SemanticEditError ? error.code : 'not_ready');
    }
  }
  const mappedSpeech = mapSpeechThroughCuts(speech, semanticCuts);
  const pauseSource = {
    ...source,
    timeline: semanticTimeline,
    editing: semanticEditing,
    speech: mappedSpeech,
  };
  const pause = await candidateForGaps(pauseSource, { ...args, corrections: undefined }, signal, {
    allowEmpty: true,
  });
  // 整句删除可能把两段静音接到一起。映回原片后拆开该处，避免重复计入删掉的台词。
  const pauseCuts = pause.cuts.flatMap(({ startFrame, endFrame }) =>
    subtractFrameRanges(
      mapFrameBackAcrossRanges(startFrame, semanticCuts),
      mapFrameBackAcrossRanges(endFrame, semanticCuts),
      semanticCuts
    ).map(([startFrame, endFrame]) => ({ startFrame, endFrame }))
  );
  const allCuts = [
    ...semanticCuts.map((cut) => ({ startFrame: cut.start, endFrame: cut.end })),
    ...pauseCuts,
  ].sort((left, right) => left.startFrame - right.startFrame);
  if (allCuts.length > 100) throw Error('not_ready');
  const removed = allCuts.reduce((sum, cut) => sum + cut.endFrame - cut.startFrame, 0);
  const frames = (clips) => Math.max(...clips.map((clip) => clip.start + clip.duration));
  if (frames(timeline.clips) - frames(pause.timeline.clips) !== removed) throw Error('verification_failed');
  const correctionCount = args.corrections?.length ?? 0;
  const changes = semanticCuts.length + pause.cuts.length + correctionCount;
  if (!changes) throw Error('no_changes');
  return {
    ...pause,
    changes,
    cuts: allCuts,
    semanticReview: review,
  };
}

async function requireTranscriber(signal, choice = 'small') {
  if (!['small', 'medium'].includes(choice)) throw Error('invalid_input');
  const spec = choice === 'medium' ? MEDIUM_MODEL : WHISPER_MODEL;
  const model = process.env.LIKEAI_WHISPER_MODEL;
  const binary = process.env.LIKEAI_WHISPER_BIN;
  const file = model ? fs.lstatSync(model, { throwIfNoEntry: false }) : undefined;
  if (
    !file?.isFile() ||
    file.size !== spec.bytes ||
    !binary ||
    !fs.statSync(binary, { throwIfNoEntry: false })?.isFile() ||
    (await hashFile(model, signal)) !== spec.sha256
  )
    throw Error('not_ready');
}

async function transcribe(source, signal, { model, language = 'auto', terms, dialect } = {}) {
  await requireTranscriber(signal, model);
  const files = speechSources(source.timeline, source.assets);
  if (!files.size) throw Error('not_ready');
  const sources = new Map();
  for (const [digest, asset] of files) {
    signal.throwIfAborted();
    const result = await runTranscribeJob({ asset, options: { language, terms, dialect } }, { signal });
    const evidence = readSpeech(result);
    sources.set(digest, evidence);
  }
  const speech = projectSpeech(source.timeline, source.assets, sources);
  if (!speech.captions.length) throw Error('no_speech');
  return { speech };
}

async function execute({ action, source, args }, signal) {
  if (action === 'auto_edit' && args?.semantic !== undefined && typeof args.semantic !== 'boolean')
    throw Error('invalid_input');
  if (action === 'analyze_scenes' || action === 'search_assets')
    return require('./headlessVision.cjs').analyzeScenes(source, args, signal);
  if (action === 'review_video') return require('./headlessReview.cjs').reviewVideo(source, args);
  if (action === 'inspect_source' || action === 'review_montage') {
    const report = await require('./montageEvidence.cjs').inspect(source, args, signal);
    if (args.speech) {
      await requireTranscriber(signal);
      const speech = readSpeech(
        await runTranscribeJob({ asset: source.media, options: { language: 'auto' } }, { signal })
      );
      for (const [kind, rows] of [
        ['sentence', speech.captions],
        ['word', speech.words],
        ['unaligned', speech.reviewRanges || []],
      ]) {
        for (const row of rows) {
          const startFrame = Math.round((row.start + args.audioOffset) * 30),
            endFrame = Math.round((row.end + args.audioOffset) * 30);
          if (endFrame <= args.startFrame || startFrame >= args.endFrame) continue;
          if (
            startFrame < args.startFrame ||
            endFrame > args.endFrame ||
            report.items.length >= 9800 ||
            (row.text && [...row.text].length > 500)
          ) {
            report.items[0].truncated = true;
            continue;
          }
          report.items.push({
            kind,
            startFrame,
            endFrame,
            ...(row.text ? { text: row.text } : {}),
            ...(row.level ? { level: row.level } : {}),
          });
        }
      }
    }
    return report;
  }
  const { timeline, assets } = source;
  const editing = normalizeEditing(source.editing);
  if (action === 'preview_story_edit') {
    if (timeline.fps !== 30) throw Error('not_ready');
    if (timeline.clips.length || timeline.graphics?.length) timelineProjection(timeline, assets, editing);
    await verifyAssets(assets);
    const result = await require('./headlessVision.cjs').storyCandidate(source, args, editing, signal);
    const projection = timelineProjection(result.timeline, assets, result.editing);
    // 内部同时携带时间线帧和成片帧供原生端按源范围核验；只有成片落点会发布给调用者。
    const shots = result.shots.map((shot) => ({
      ...shot,
      outputFrame: Math.min(
        projection.total - 1,
        Math.round(projection.map.toOutput(shot.timelineFrame / 30) * 30)
      ),
    }));
    return { ...result, shots, frames: projection.total, sourceFrames: projection.sourceTotal };
  }
  const { total, sourceTotal } = timelineProjection(timeline, assets, editing);
  await verifyAssets(assets);
  if (['render_preview', 'request_export', 'verify_export'].includes(action)) {
    if (
      source.subtitles &&
      editing.caption_primary_enabled !== false &&
      subtitleReview(timeline, assets, editing.captions)
    )
      throw Error('snapshot_stale');
    const subtitles = source.subtitles && require('./runtime/caption-layer.js').hasVisibleCaptions(editing);
    if (action === 'verify_export') {
      const digest = await hashFile(args.movie, signal);
      if (digest !== args.digest) throw Error('verification_failed');
      const evidence = await measureMovie(args.movie, timeline, total, signal, undefined, {
        collectQuality: true,
      });
      if ((await hashFile(args.movie, signal)) !== digest) throw Error('verification_failed');
      const quality = require('./movieQuality.cjs').movieQuality(
        { timeline, editing, subtitles, assets },
        sourceTotal,
        evidence.signals,
        total,
        30,
        0
      );
      return { digest, frames: total, audioSamples: evidence.samples, subtitles, fullDecode: true, quality };
    }
    const workDir = process.env.LIKEAI_WORK_DIR;
    const movie = path.join(workDir, 'movie.mp4');
    let receipt, visual;
    await runTimeline(
      {
        timeline,
        assets,
        editing,
        subtitles,
        verifyMovie: true,
        preferFfmpeg: true,
        output: { path: movie },
      },
      {
        preview: false,
        signal,
        workDir,
        inspectMovie:
          action === 'render_preview'
            ? (measured) => {
                visual = require('./headlessReview.cjs').measuredScenes(timeline, total, editing, measured);
              }
            : undefined,
        emit(event, result) {
          if (event === 'result') receipt = result;
        },
      }
    );
    if (
      receipt?.verifiedFrames !== total ||
      receipt.output_path !== movie ||
      receipt.subtitle_pass !== subtitles ||
      !Number.isSafeInteger(receipt.audioSamples) ||
      receipt.audioSamples < 1 ||
      Math.abs(receipt.audioSamples - total * 1600) > 1920 ||
      (await hashFile(movie, signal)) !== receipt.verifiedSha256
    )
      throw Error('verification_failed');
    const result = {
      digest: receipt.verifiedSha256,
      frames: total,
      audioSamples: receipt.audioSamples,
      subtitles,
      fullDecode: true,
    };
    if (action === 'render_preview') {
      if (!visual) throw Error('verification_failed');
      result.visual = visual;
    }
    return result;
  }
  if (action === 'transcribe_media') return transcribe(source, signal, args);
  if (action === 'detect_pauses') {
    const { chosen } = selectGaps(source, args.keepMs);
    return {
      gaps: chosen.map((row) => ({ index: row.index, startFrame: row.leftEnd, endFrame: row.rightStart })),
    };
  }
  if (action === 'auto_edit' && !editing.captions.length && !source.speech) {
    pauseFrames(args.keepMs);
    requireLinearSource(source, editing, true);
    const { speech } = await transcribe(source, signal);
    source = { ...source, speech };
  }
  const visual = action === 'preview_subject' || action === 'preview_reframe';
  const candidate = visual
    ? await require('./headlessVision.cjs').visualCandidate(source, action, args, editing, signal)
    : action === 'auto_edit' && args.semantic === true
      ? await candidateWithSemantics(source, args, signal)
      : action === 'auto_edit' || action === 'preview_edits'
        ? await candidateForGaps(source, args, signal)
        : makeCandidate(source, action, args);
  const projection = timelineProjection(candidate.timeline, assets, candidate.editing);
  return { ...candidate, frames: projection.total, sourceFrames: visual ? sourceTotal : total };
}

if (require.main === module) {
  const controller = new AbortController();
  process.once('SIGTERM', () => controller.abort());
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  execute(input, controller.signal)
    .then((result) => {
      process.stdout.write(JSON.stringify(result));
    })
    .catch((error) => {
      const known = [
        'invalid_input',
        'no_changes',
        'no_speech',
        'not_ready',
        'snapshot_stale',
        'verification_failed',
      ];
      process.stdout.write(
        JSON.stringify({ error: known.includes(error.message) ? error.message : 'media_failed' })
      );
    });
}

module.exports = { makeCandidate, selectGaps, execute };
