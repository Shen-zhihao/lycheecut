// 无界面候选只消费当前快照内已解析的片段，不查素材库，也不写工程。
'use strict';

const { randomUUID } = require('node:crypto');
const { shared } = require('./headlessCore.cjs');
const { hasAutomation } = require('./runtime/automation.js');
const { normalizeCaptions } = require('./runtime/editing.js');
const { alignedSegments, wholeSource } = require('./runtime/wholeEdit.js');
const { validateTimeline } = require('./timeline.cjs');
const { parseTimelineProposal, isVisualChange, applyVisualChanges } = shared('timelineEditing');
const { cutSentences, transcriptSource, subtitleReview } = shared('multitrack');
const { splitClip, timelineFrames } = shared('timeline');
const { semanticWords, planSemanticEdits, SemanticEditError } = shared('semanticEdit');
const { protectedText } = shared('speechSelection');
const { readSpeech } = shared('timelineSpeech');

function requireLinearSource(source, editing, allowMusic = false) {
  const { timeline, assets } = source;
  let whole;
  try {
    whole = wholeSource(timeline, editing, assets);
  } catch {
    throw Error('not_ready');
  }
  if ((!allowMusic && whole.music.length) || timeline.master?.muted) throw Error('not_ready');
  const primary = whole.voice[0].track;
  if (
    timeline.tracks.some((track) => track.solo) &&
    !timeline.tracks.find((track) => track.id === primary)?.solo
  )
    throw Error('not_ready');
  // 整片精剪会按素材帧重排，不能拆开独立声部、重启局部时钟或改写锁定轨。
  for (const clip of timeline.clips) {
    const fx = clip.effects;
    if (
      clip.disabled ||
      clip.audioDetached ||
      (clip.detachedFrom && !whole.masterVoice.includes(clip)) ||
      clip.stem ||
      clip.stemPair ||
      (clip.track === primary && clip.audioMuted && !whole.masterVoice.length) ||
      fx?.reverse ||
      fx?.freeze !== undefined ||
      fx?.speedRamp ||
      (fx?.ramp && fx.ramp !== 'normal') ||
      timeline.tracks.some((track) => track.id === clip.track && track.locked)
    )
      throw Error('not_ready');
  }
  return whole;
}

function resolveClip(timeline, id) {
  if (typeof id !== 'string' || !id) throw Error('invalid_input');
  const index = timeline.clips.findIndex((item) => item.id === id);
  if (index < 0) throw Error('snapshot_stale');
  return index;
}

function splitCandidate(timeline, editing, subtitles, args) {
  const { clipId, frames } = args;
  if (
    !Array.isArray(frames) ||
    !frames.length ||
    frames.length > 20 ||
    new Set(frames).size !== frames.length ||
    !frames.every(Number.isSafeInteger)
  )
    throw Error('invalid_input');
  const clip = timeline.clips[resolveClip(timeline, clipId)];
  if (frames.some((frame) => frame <= clip.start || frame >= clip.start + clip.duration))
    throw Error('invalid_input');
  if (
    clip.disabled ||
    clip.fade_in ||
    clip.fade_out ||
    clip.stemPair ||
    timeline.clips.length + frames.length > 100 ||
    hasAutomation(editing.automation)
  )
    throw Error('not_ready');
  let next = timeline;
  try {
    // 从右往左分割，左段始终保留真实 ID 和其余待分割帧。
    for (const frame of [...frames].sort((left, right) => right - left))
      next = splitClip(next, clipId, frame);
  } catch {
    throw Error('not_ready');
  }
  return { timeline: next, editing, subtitles, changes: frames.length, cuts: [] };
}

// 删去口癖会改变字符位置，但不应改变保留的金额、符号或否定词。
function protectedTerms(text) {
  const terms = protectedText(text).replace(/(^|\|)\d+:/g, '$1');
  return terms + '|' + text.normalize('NFKC').replace(/[^\p{Sc}%]/gu, '');
}

function wordCandidate(source, editing, rows) {
  const { timeline, assets, speech } = source;
  let total = 0;
  const requests = rows.map(({ type, transcriptId, reason, wordIds }, index) => {
    if (
      type !== 'cut_words' ||
      Object.keys(rows[index]).length !== 4 ||
      typeof transcriptId !== 'string' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(transcriptId) ||
      !Array.isArray(wordIds) ||
      !wordIds.length ||
      wordIds.length > 100
    )
      throw Error('invalid_input');
    // 宿主已核验本轮转写编号；跨实录不能拼成一批。
    if (transcriptId.toLowerCase() !== rows[0].transcriptId.toLowerCase()) throw Error('snapshot_stale');
    total += wordIds.length;
    if (total > 200) throw Error('invalid_input');
    return { reason, wordIds };
  });
  const { frames } = requireLinearSource(source, editing);
  if (!speech?.words?.length || !speech.captions?.length || !Array.isArray(speech.unverified))
    throw Error('not_ready');
  let evidence;
  try {
    evidence = readSpeech({ words: speech.words, captions: speech.captions, silence: speech.silence ?? [] });
  } catch {
    throw Error('not_ready');
  }
  if (
    evidence.words.some(
      (word, index) =>
        word.end * 30 > frames + 1e-6 || (index > 0 && word.start < evidence.words[index - 1].end - 1e-7)
    ) ||
    evidence.captions.some((caption) => caption.end * 30 > frames + 1e-6) ||
    speech.unverified.some(
      (span) =>
        !Number.isSafeInteger(span?.start) ||
        !Number.isSafeInteger(span.end) ||
        span.start < 0 ||
        span.end <= span.start ||
        span.end > frames
    )
  )
    throw Error('not_ready');
  const captions = editing.captions.length
    ? alignedSegments(editing.captions, evidence, timeline)
    : evidence.captions;
  const words = semanticWords(evidence, captions);
  for (const { wordIds } of requests) {
    for (const id of wordIds) {
      if (typeof id !== 'string' || !/^w[1-9]\d{0,4}$/.test(id)) throw Error('invalid_input');
      const word = words[Number(id.slice(1)) - 1];
      if (!word) throw Error('invalid_input');
      const sign =
        /^[+−负-]$/u.test(word.text.normalize('NFKC').trim()) &&
        words[word.index + 1]?.protected === 'amount';
      if (sign || word.protected || protectedText(word.text) || /[\p{N}\p{Sc}%％]/u.test(word.text))
        throw Error('invalid_input');
      const caption = word.captionId && captions[Number(word.captionId.slice(1)) - 1];
      if (!caption || word.start < caption.start - 1e-7 || word.end > caption.end + 1e-7)
        throw Error('not_ready');
    }
  }
  let result;
  try {
    // 原生端本轮转写包含静音证据。手动指定的词段无法安全落刀时整批拒绝。
    const ranges =
      speech.quietEdges &&
      new Map(
        requests.map((request, index) => [
          index,
          require('./semanticGuard.cjs').safeRange(
            words,
            request.wordIds.map((id) => words[Number(id.slice(1)) - 1]),
            speech,
            frames
          ),
        ])
      );
    result = planSemanticEdits(
      timeline,
      { ...editing, captions },
      words,
      requests,
      speech.unverified,
      ranges
    );
  } catch (error) {
    throw Error(error instanceof SemanticEditError ? error.code : 'not_ready');
  }
  const remaining = new Map(result.editing.captions.map((item) => [item.id, item.text]));
  for (const item of captions) {
    const text = remaining.get(item.id) ?? '';
    if (item.text !== text && protectedTerms(item.text) !== protectedTerms(text)) throw Error('not_ready');
  }
  return {
    timeline: { ...result.timeline, transcriptSource: transcriptSource(result.timeline, assets) },
    editing: result.editing,
    subtitles: source.subtitles,
    changes: result.cuts.length,
    cuts: result.cuts.map(({ start, end }) => ({ startFrame: start, endFrame: end })),
  };
}

function addOverlay(timeline, clip, caption) {
  if (timeline.clips.length >= 100) throw Error('not_ready');
  const start = Math.round(caption.start * timeline.fps);
  const duration = Math.min(
    Math.round(caption.end * timeline.fps) - start,
    clip.sourceDuration ?? clip.duration
  );
  if (duration < 1) throw Error('not_ready');
  let track = timeline.tracks.find(
    (item) =>
      item.kind === 'video' &&
      item.id.startsWith('overlay_') &&
      item.name === '空镜' &&
      item.muted &&
      !item.hidden &&
      !item.locked &&
      !timeline.clips.some(
        (other) =>
          other.track === item.id && other.start < start + duration && start < other.start + other.duration
      )
  );
  if (!track) {
    if (timeline.tracks.length >= 8) throw Error('not_ready');
    track = { id: 'overlay_' + randomUUID(), name: '空镜', kind: 'video', muted: true, hidden: false };
    timeline.tracks.push(track);
  }
  timeline.clips.push({
    id: randomUUID(),
    track: track.id,
    asset: clip.asset,
    in: clip.in,
    start,
    duration,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
  });
}

// 与 read_script、find_transcript 共用取句规则。sN 先绑定读取顺序，再将候选按时间排序。
function scriptCaptions(source) {
  const stored = source.editing?.captions;
  const transcript = source.speech?.captions;
  const fromSpeech = !stored?.length;
  const original = fromSpeech ? transcript : stored;
  if (!Array.isArray(original) || !original.length) throw Error('snapshot_stale');
  try {
    let rows =
      !fromSpeech && transcript?.length ? alignedSegments(stored, source.speech, source.timeline) : original;
    // 实录的内部 ID 不属于查询契约。重复时按原序生成候选专用 ID，绝不改写存档 ID。
    const rowId = (row, index) => (typeof row.id === 'string' ? row.id : 'caption_' + index);
    if (fromSpeech && new Set(rows.map(rowId)).size !== rows.length)
      rows = rows.map((row, index) => ({ ...row, id: 'speech_' + index }));
    const ids = rows.map(rowId);
    const captions = normalizeCaptions(rows);
    const duration = timelineFrames(source.timeline) / source.timeline.fps;
    if (captions.some((row) => row.end > duration + 1e-6)) throw Error('not_ready');
    return { captions, ids, fromSpeech };
  } catch {
    throw Error('not_ready');
  }
}

function timelineCandidate(source, editing, rows) {
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 20 ||
    rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))
  )
    throw Error('invalid_input');
  if (rows.some((row) => row.type === 'cut_words')) return wordCandidate(source, editing, rows);
  const { timeline, assets } = source;
  // 桌面解析器使用 cN/aN。两个编号在这里只指向本轮同一片段，不能按同名或同素材扩大范围。
  const changes = rows.map((row) => {
    if (isVisualChange(row)) {
      const index = resolveClip(timeline, row.clipId);
      if (row.type === 'title' && /[\u0000-\u001f\u007f-\u009f]/u.test(row.text))
        throw Error('invalid_input');
      if (row.type === 'keyframe' && row.frame >= timeline.clips[index].duration)
        throw Error('invalid_input');
      return { ...row, clipId: 'c' + (index + 1) };
    }
    if (row.type !== 'volume' && row.type !== 'overlay') return row;
    if (Object.keys(row).length !== 3) throw Error('invalid_input');
    const ordinal = 1 + resolveClip(timeline, row.clipId);
    return row.type === 'volume'
      ? { ...row, clipId: 'c' + ordinal }
      : { type: 'overlay', captionId: row.captionId, assetId: 'a' + ordinal };
  });
  const proposal = parseTimelineProposal({ kind: 'timeline', contextId: randomUUID(), changes });
  if (!proposal) throw Error('invalid_input');
  const script = proposal.changes.some((change) => 'captionId' in change)
    ? scriptCaptions(source)
    : undefined;
  if (script) editing = { ...editing, captions: script.captions };
  const clips = [...timeline.clips];
  const overlays = new Map();
  const cuts = [];
  const removed = [];
  const visuals = [];
  for (const change of proposal.changes) {
    if (isVisualChange(change)) {
      const clip = clips[Number(change.clipId.slice(1)) - 1];
      if (!clip) throw Error('snapshot_stale');
      visuals.push({ ...change, clipId: clip.id });
      continue;
    }
    if (change.type === 'volume') {
      const index = Number(change.clipId.slice(1)) - 1;
      const clip = clips[index];
      const asset = assets[clip.asset];
      if (
        timeline.tracks.some((track) => track.id === clip.track && track.locked) ||
        clip.disabled ||
        clip.audioDetached ||
        asset.kind === 'image' ||
        asset.has_audio === false ||
        (!clip.effects?.disabled && clip.effects?.keyframes?.volume?.length)
      )
        throw Error('not_ready');
      clips[index] = { ...clip, volume_db: change.volumeDb };
      continue;
    }
    const ordinal = Number(change.captionId.slice(1)) - 1;
    const caption = editing.captions.find((item) => item.id === script.ids[ordinal]);
    if (!caption) throw Error('snapshot_stale');
    const startFrame = Math.round(caption.start * timeline.fps);
    const endFrame = Math.round(caption.end * timeline.fps);
    if (startFrame >= endFrame) throw Error('not_ready');
    if (change.type === 'caption') {
      if (caption.text === change.text) throw Error('invalid_input');
      caption.text = change.text;
      delete caption.word_timing;
    } else if (change.type === 'cut') {
      if (
        editing.captions.some(
          (item) =>
            item !== caption &&
            item.start * timeline.fps < endFrame - 1e-9 &&
            item.end * timeline.fps > startFrame + 1e-9
        )
      )
        throw Error('not_ready');
      removed.push(caption.id);
      cuts.push({ startFrame, endFrame });
    } else {
      const clip = timeline.clips[Number(change.assetId.slice(1)) - 1];
      const track = timeline.tracks.find((item) => item.id === clip.track);
      if (track.kind !== 'video' || assets[clip.asset].kind === 'audio') throw Error('invalid_input');
      if (track.hidden || clip.disabled) throw Error('not_ready');
      overlays.set(caption.id, clip);
    }
  }
  let result = { timeline: { ...timeline, clips, tracks: [...timeline.tracks] }, editing };
  if (visuals.length) {
    try {
      if (
        cuts.length &&
        visuals.some((item) => {
          if (item.type !== 'keyframe') return false;
          const point = timeline.clips.find((clip) => clip.id === item.clipId).start + item.frame;
          return cuts.some((range) => point >= range.startFrame && point < range.endFrame);
        })
      )
        throw Error('invalid_input');
      result.timeline = applyVisualChanges(result.timeline, visuals, assets);
    } catch (reason) {
      if (reason.message === 'invalid_input') throw reason;
      throw Error('not_ready');
    }
  }
  if (removed.length) {
    requireLinearSource(source, editing);
    try {
      result = cutSentences(result.timeline, editing, removed);
    } catch {
      throw Error('not_ready');
    }
  }
  if (removed.length || script?.fromSpeech)
    result.timeline.transcriptSource = transcriptSource(result.timeline, assets);
  for (const caption of result.editing.captions) {
    const clip = overlays.get(caption.id);
    if (clip) addOverlay(result.timeline, clip, caption);
  }
  return {
    ...result,
    subtitles: source.subtitles,
    changes: rows.length,
    cuts: cuts.sort((a, b) => a.startFrame - b.startFrame),
  };
}

function checkCandidate(timeline, assets, editing) {
  try {
    validateTimeline(timeline, assets);
  } catch {
    throw Error('not_ready');
  }
  if (subtitleReview(timeline, assets, editing.captions)) throw Error('not_ready');
  for (const clip of timeline.clips) {
    const asset = assets[clip.asset];
    const offset = clip.effects?.keyframeOffset ?? 0;
    if (!asset.path || asset.missing || !Number.isSafeInteger(offset) || Math.abs(offset) > 108000)
      throw Error('not_ready');
  }
}

function editCandidate(source, action, args, editing) {
  const { timeline, assets, subtitles } = source;
  if (typeof subtitles !== 'boolean' || !args || typeof args !== 'object' || Array.isArray(args))
    throw Error('invalid_input');
  checkCandidate(timeline, assets, editing);
  const result =
    action === 'preview_splits'
      ? splitCandidate(timeline, editing, subtitles, args)
      : timelineCandidate(source, editing, args.changes);
  checkCandidate(result.timeline, assets, result.editing);
  return { ...result, preserved: 0 };
}

module.exports = { editCandidate, requireLinearSource };
