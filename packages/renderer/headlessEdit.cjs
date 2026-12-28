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
const { WHISPER_MODEL } = require('./whisper-model.cjs');
const { hashFile } = require('./media-cache.cjs');
const { runTimeline } = require('./timeline-run.cjs');
const { measureMovie } = require('./wholeReview.cjs');

const { shared } = require('./headlessCore.cjs');
const { editCandidate, requireLinearSource } = require('./headlessCandidates.cjs');
const { captionStyleChange } = shared('editCandidates');
const { projectSpeech, speechSources, readSpeech } = shared('timelineSpeech');
const { transcriptSource, subtitleReview } = shared('multitrack');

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
    editing.captions = speech.captions;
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

async function candidateForGaps(source, args, signal) {
  const { chosen, editing, keepFrames, frames, skipped } = selectGaps(source, args.keepMs, args.indices);
  if (!chosen.length) throw Error('no_changes');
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
      scope: { mode: 'whole', keepFrames, indices: chosen.map((row) => row.index) },
    },
    {
      signal,
      emit(event, data) {
        if (event === 'pause-trial') review = data;
      },
    }
  );
  const { cuts, rows, removed } = reviewedCuts(chosen, keepFrames, frames, review);
  if (!cuts.length) throw Error('no_changes');
  const merged = mergeCuts(original, editing, cuts);
  if (merged.frames !== frames - removed) throw Error('preview_failed');
  const timeline = { ...merged.timeline, transcriptSource: transcriptSource(merged.timeline, source.assets) };
  return {
    timeline,
    editing: merged.editing,
    subtitles: source.subtitles,
    changes: cuts.length,
    preserved: rows.length - cuts.length + skipped,
    cuts: cuts.map(({ start, end }) => ({ startFrame: start, endFrame: end })),
  };
}

async function requireTranscriber(signal) {
  const model = process.env.LIKEAI_WHISPER_MODEL;
  const binary = process.env.LIKEAI_WHISPER_BIN;
  const file = model ? fs.lstatSync(model, { throwIfNoEntry: false }) : undefined;
  if (
    !file?.isFile() ||
    file.size !== WHISPER_MODEL.bytes ||
    !binary ||
    !fs.statSync(binary, { throwIfNoEntry: false })?.isFile() ||
    (await hashFile(model, signal)) !== WHISPER_MODEL.sha256
  )
    throw Error('not_ready');
}

async function transcribe(source, signal) {
  await requireTranscriber(signal);
  const files = speechSources(source.timeline, source.assets);
  if (!files.size) throw Error('not_ready');
  const sources = new Map();
  for (const [digest, asset] of files) {
    signal.throwIfAborted();
    const result = await runTranscribeJob({ asset, options: { language: 'auto' } }, { signal });
    sources.set(digest, readSpeech(result));
  }
  const speech = projectSpeech(source.timeline, source.assets, sources);
  if (!speech.captions.length) throw Error('no_speech');
  return { speech };
}

async function execute({ action, source, args }, signal) {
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
  const { total } = timelineProjection(timeline, assets, editing);
  await verifyAssets(assets);
  if (['render_preview', 'request_export', 'verify_export'].includes(action)) {
    if (source.subtitles && subtitleReview(timeline, assets, editing.captions)) throw Error('snapshot_stale');
    const subtitles = source.subtitles && editing.captions.length > 0;
    if (action === 'verify_export') {
      const digest = await hashFile(args.movie, signal);
      if (digest !== args.digest) throw Error('verification_failed');
      const evidence = await measureMovie(args.movie, timeline, total, signal);
      if ((await hashFile(args.movie, signal)) !== digest) throw Error('verification_failed');
      return { digest, frames: total, audioSamples: evidence.samples, subtitles, fullDecode: true };
    }
    const workDir = process.env.LIKEAI_WORK_DIR;
    const movie = path.join(workDir, 'movie.mp4');
    let receipt;
    await runTimeline(
      { timeline, assets, editing, subtitles, verifyMovie: true, output: { path: movie } },
      {
        preview: false,
        signal,
        workDir,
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
      // 审查与合成共用同一条输出时钟，非匀速时间线不能按总时长比例猜测切点。
      result.visual = await require('./headlessReview.cjs').sceneCuts(
        movie,
        timeline,
        total,
        signal,
        editing
      );
    }
    return result;
  }
  if (action === 'transcribe_media') return transcribe(source, signal);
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
  const candidate =
    action === 'auto_edit' || action === 'preview_edits'
      ? await candidateForGaps(source, args, signal)
      : makeCandidate(source, action, args);
  const projection = timelineProjection(candidate.timeline, assets, candidate.editing);
  return { ...candidate, frames: projection.total, sourceFrames: total };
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
      const known = ['invalid_input', 'no_changes', 'no_speech', 'not_ready', 'snapshot_stale'];
      process.stdout.write(
        JSON.stringify({ error: known.includes(error.message) ? error.message : 'media_failed' })
      );
    });
}

module.exports = { makeCandidate, selectGaps, execute };
