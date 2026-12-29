// 无界面审片只输出疑点类别和帧区间。工程文稿检查不读取媒体文件，画面检查只解码已渲染的候选。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { shared } = require('./headlessCore.cjs');
const { createTimeMap } = require('./runtime/automation.js');
const { normalizeCaptions, normalizeEditing } = require('./runtime/editing.js');
const { alignedSegments } = require('./runtime/wholeEdit.js');
const { measureMovie, cutEdgeFindings, mergeVisual } = require('./wholeReview.cjs');

const { reviewLines, readOriginals } = shared('editReview');
const { captionCleanupFindings } = shared('semanticCleanup');
const { mainAudioClips, subtitleReview } = shared('multitrack');
const speechChecks = ['no_speech', 'unavailable', 'missing_caption'];
const contentChecks = ['number_difference', 'wording_difference'];
const scriptChecks = ['script_number_difference', 'script_wording_difference'];
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function sourceFrames(timeline) {
  if (
    timeline?.fps !== 30 ||
    !Array.isArray(timeline.tracks) ||
    !Array.isArray(timeline.clips) ||
    !timeline.clips.length ||
    timeline.clips.length > 100
  )
    throw Error('invalid_input');
  let frames = 0;
  for (const clip of timeline.clips) {
    if (
      !Number.isSafeInteger(clip?.start) ||
      clip.start < 0 ||
      !Number.isSafeInteger(clip.duration) ||
      clip.duration <= 0 ||
      clip.start + clip.duration > 108000
    )
      throw Error('invalid_input');
    frames = Math.max(frames, clip.start + clip.duration);
  }
  return frames;
}

function readEvidence(source, frames) {
  try {
    const editing = normalizeEditing(source.editing);
    const originals = readOriginals(source.timeline.originals);
    if (source.speech == null) return { editing, originals };
    const { captions, unverified } = source.speech;
    if (
      !Array.isArray(captions) ||
      !Array.isArray(unverified) ||
      unverified.some(
        (span) =>
          !['unavailable', 'no_speech', 'alignment_unchecked'].includes(span?.reason) ||
          !Number.isSafeInteger(span.start) ||
          !Number.isSafeInteger(span.end) ||
          span.start < 0 ||
          span.start >= span.end ||
          span.end > frames
      )
    )
      throw Error('invalid_input');
    const lines = normalizeCaptions(captions);
    if (lines.some((line) => line.end * 30 > frames + 1e-6)) throw Error('invalid_input');
    return { editing, originals, speech: { captions: lines, unverified } };
  } catch {
    // 解析失败可能携带未授权的原始字段；错误只能使用工具协议中的固定值。
    throw Error('invalid_input');
  }
}

function clipReview(timeline, assets, captions) {
  const rows = [];
  for (const clip of timeline.clips) {
    if (clip.duration < 30) rows.push({ kind: 'short_clip', startFrame: clip.start });
    if (!Object.hasOwn(assets, clip.asset) || !assets[clip.asset] || assets[clip.asset].missing)
      rows.push({ kind: 'missing_asset', startFrame: clip.start });
  }
  if (!captions.length) rows.push({ kind: 'no_captions', startFrame: 0 });
  for (const [index, caption] of captions.entries()) {
    const previous = captions[index - 1];
    const text = caption.text.trim();
    const startFrame = Math.floor(caption.start * 30);
    if (previous?.text.trim() === text) rows.push({ kind: 'possible_repeat', startFrame });
    if (previous?.end > caption.start) rows.push({ kind: 'overlap', startFrame });
    if (/^(嗯+|呃+|啊+|那个|就是)[，。！？… ]*$/u.test(text))
      rows.push({ kind: 'possible_filler', startFrame });
  }
  for (const finding of captionCleanupFindings(captions)) rows.push(finding);
  return rows;
}

// 无分段标识的整稿只能与完整实录比较一次。采用实录覆盖范围，不计入逐句字幕对齐数。
function reviewScript(script, timeline, assets, speech, frames) {
  const phrases = speech?.captions ?? [];
  const clips = mainAudioClips(timeline);
  if (
    !phrases.length ||
    speech.unverified.length ||
    !clips.length ||
    clips.some(
      (clip) =>
        assets[clip.asset]?.kind !== 'video' ||
        assets[clip.asset].missing ||
        assets[clip.asset].has_audio === false ||
        !phrases.some((line) => line.start * 30 < clip.start + clip.duration && clip.start < line.end * 30)
    )
  )
    return { kind: 'script_unchecked', startFrame: 0, endFrame: frames };
  const start = phrases[0].start;
  const end = Math.max(...phrases.map((line) => line.end));
  const spoken = phrases.map((line) => line.text).join('');
  const { lines } = reviewLines(
    undefined,
    {},
    [{ start, end, text: script }],
    { captions: [{ start, end, text: spoken }] },
    false
  );
  const [line] = lines;
  return {
    kind: line.kind && 'script_' + line.kind,
    startFrame: line.startFrame,
    endFrame: line.endFrame,
  };
}

function reviewVideo(source, args = {}) {
  if (!record(args) || Object.keys(args).some((key) => key !== 'offset' && key !== 'limit'))
    throw Error('invalid_input');
  const { offset = 0, limit = 50 } = args;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 100000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !record(source?.assets) ||
    (source.script != null && typeof source.script !== 'string')
  )
    throw Error('invalid_input');
  const frames = sourceFrames(source.timeline);
  const { editing, speech, originals } = readEvidence(source, frames);
  const timeline = { ...source.timeline, originals };
  // 原生只读快照用内容寻址编号代替真实文件，路径占位符不参与原稿关联。
  const assets = Object.fromEntries(
    Object.entries(source.assets).map(([slot, asset]) => {
      if (!record(asset)) throw Error('invalid_input');
      const digest =
        typeof asset.asset_id === 'string' && /^([a-f0-9]{64})\.[a-z0-9]+$/.exec(asset.asset_id)?.[1];
      return [slot, digest && !asset.sha256 ? { ...asset, sha256: digest } : asset];
    })
  );
  const stale = Boolean(subtitleReview(timeline, assets, editing.captions));
  const captions = editing.captions.length
    ? alignedSegments(editing.captions, speech, timeline)
    : (speech?.captions ?? []);
  const rows = clipReview(timeline, assets, captions);
  const checks = [
    'short_clip',
    'missing_asset',
    'no_captions',
    'possible_repeat',
    'overlap',
    'possible_filler',
    'possible_retake',
    'possible_tangent',
  ];
  const { compared, lines, segments } = reviewLines(timeline, assets, editing.captions, speech, stale);
  if (speech && !stale) {
    for (const span of speech.unverified) rows.push({ kind: span.reason, startFrame: span.start });
    for (const { kind, startFrame, endFrame } of lines) {
      if (kind)
        rows.push(kind === 'alignment_unchecked' ? { kind, startFrame, endFrame } : { kind, startFrame });
    }
    checks.push(...speechChecks);
    if (compared) checks.push(...contentChecks);
  }
  if (!segments.length && source.script?.trim())
    segments.push(reviewScript(source.script, timeline, assets, speech, frames));
  if (segments.some((segment) => segment.kind !== 'script_unchecked')) checks.push(...scriptChecks);
  for (const { kind, startFrame, endFrame } of segments) {
    if (kind) rows.push(endFrame > startFrame ? { kind, startFrame, endFrame } : { kind, startFrame });
  }
  rows.sort((a, b) => a.startFrame - b.startFrame);
  return {
    status: 'succeeded',
    items: rows.slice(offset, offset + limit),
    total: rows.length,
    nextOffset: offset + limit < rows.length ? offset + limit : null,
    checks,
    unchecked: [...speechChecks, ...contentChecks, ...scriptChecks].filter((kind) => !checks.includes(kind)),
    compared,
  };
}

// 候选已完成合并，切点直接映射到输出帧。没有变速映射时不能按整片时长比例猜测位置。
function measuredScenes(timeline, total, editing, measured) {
  const frames = sourceFrames(timeline);
  const map =
    typeof editing?.toOutput === 'function' ? editing : createTimeMap(editing?.automation, frames / 30);
  const outputFrame = (frame) => Math.round(map.toOutput(frame / 30) * 30);
  if (Math.max(1, outputFrame(frames)) !== total) throw Error('invalid_input');
  const video = new Set(
    timeline.tracks.filter((track) => track.kind === 'video' && !track.hidden).map((track) => track.id)
  );
  const boundaries = new Set();
  for (const clip of timeline.clips) {
    if (clip.disabled || !video.has(clip.track)) continue;
    for (const edge of [clip.start, clip.start + clip.duration]) {
      const frame = outputFrame(edge);
      if (!Number.isSafeInteger(frame)) throw Error('invalid_input');
      if (frame > 0 && frame < total) boundaries.add(frame);
    }
  }
  // 零长度切口只标记检查位置，避免再次扣除候选已删掉的帧。
  const edges = [...boundaries].map((frame) => ({ cut: { start: frame, end: frame } }));
  const extra = cutEdgeFindings(measured.deltas, edges, total);
  const merged = mergeVisual(measured.visual, extra, measured.visualTruncated);
  return { items: merged.visual, limitReached: merged.visualTruncated };
}

async function sceneCuts(movie, timeline, total, signal, editing) {
  signal?.throwIfAborted();
  if (
    typeof movie !== 'string' ||
    !path.isAbsolute(movie) ||
    !Number.isSafeInteger(total) ||
    total < 1 ||
    total > 432000
  )
    throw Error('invalid_input');
  try {
    const before = await fs.promises.lstat(movie, { bigint: true });
    if (!before.isFile()) throw Error('verification_failed');
    // 预览可能按比例缩小。measureMovie 再校验真实帧率、包数、解码帧数和视频格式。
    const { stdout } = await promisify(execFile)(
      process.env.LIKEAI_FFPROBE || 'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-f',
        'mov',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'json',
        movie,
      ],
      { signal, windowsHide: true, timeout: 30000, maxBuffer: 65536 }
    );
    const { width, height } = JSON.parse(stdout).streams[0];
    if (![width, height].every((side) => Number.isSafeInteger(side) && side >= 16 && side <= 4096))
      throw Error('verification_failed');
    signal?.throwIfAborted();
    const measured = await measureMovie(movie, { width, height, fps: 30 }, total, signal, undefined, {
      audio: false,
    });
    const after = await fs.promises.lstat(movie, { bigint: true });
    if (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some((key) => before[key] !== after[key]))
      throw Error('verification_failed');
    signal?.throwIfAborted();
    return measuredScenes(timeline, total, editing, measured);
  } catch {
    signal?.throwIfAborted();
    throw Error('verification_failed');
  }
}

module.exports = { reviewVideo, sceneCuts, measuredScenes };
