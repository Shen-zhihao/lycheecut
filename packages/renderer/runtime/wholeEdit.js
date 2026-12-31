// 所有切点使用原工程帧号。从后往前应用，避免前一刀改变后一刀的来源。
import { pauseBounds, pauseCut, projectPause } from './pauseCut.js';
import { hasAutomation } from './automation.js';
import { cutGraphics, shiftLanguageCaptions, shiftProgramPoints } from './overlayTiming.js';
import { graphicEnd } from './graphics.js';
import { isMulticamMasterId } from './timelineBounds.js';
import { shiftMix } from './mixTiming.js';

export function pauseList(captions, keepFrames, fps = 30) {
  if (!Number.isSafeInteger(keepFrames) || keepFrames < 1 || keepFrames > 90)
    throw Error('保留时长应在 1 至 90 帧之间。');
  return captions.flatMap((item, index) => {
    const next = captions[index + 1];
    if (!next) return [];
    if (item.end > next.start + 1e-9) throw Error('请先消除字幕重叠。');
    const start = Math.round(item.end * fps),
      end = Math.round(next.start * fps);
    // 与二次修正使用同一最小删减量。字幕两端的半帧留给原片，不能为省一帧拆开主轨。
    const wholeFrames = Math.floor(next.start * fps + 1e-9) - Math.ceil(item.end * fps - 1e-9);
    if (start < 1 || wholeFrames - keepFrames < 2) return [];
    return [{ index, start, end, ...pauseBounds(captions, { start, end, keepFrames, fps }) }];
  });
}

// 只收紧口播生成的粗分段边界，保留原稿文字与句号。语音跨段时维持原时码。
export function originalSegments(captions, timeline) {
  const fps = timeline?.fps ?? 30;
  if (!captions.length || !timeline) return false;
  const primary = timeline.tracks.find((row) => row.kind === 'video');
  const clips = timeline.clips.filter((clip) => clip.track === primary?.id).sort((a, b) => a.start - b.start);
  return (
    captions.length === clips.length &&
    captions.every((row, index) => {
      const clip = clips[index];
      return (
        row.id === 'segment_' + (index + 1) &&
        clip.asset === 'asset_' + (index + 1) &&
        !clip.fade_in &&
        !clip.fade_out &&
        Math.abs(row.start * fps - clip.start) < 1e-8 &&
        Math.abs(row.end * fps - clip.start - clip.duration) < 1e-8
      );
    })
  );
}
export function alignedSegments(captions, speech, timeline) {
  if (!speech || !originalSegments(captions, timeline)) return captions;
  const aligned = captions.map((row) => {
    const matches = speech.captions.filter((part) => part.start < row.end && part.end > row.start);
    if (!matches.length || matches.some((item) => item.start < row.start || item.end > row.end)) return row;
    const normalized = (value) => value.normalize('NFKC').replace(/[\p{P}\s]/gu, '');
    if (normalized(matches.map((part) => part.text).join('')) !== normalized(row.text)) return row;
    return { ...row, start: matches[0].start, end: matches.at(-1).end };
  });
  return aligned.some((row, index) => row.start !== captions[index].start || row.end !== captions[index].end)
    ? aligned
    : captions;
}

// 工程最多 1000 个片段。每刀至多新增一段，按可节省的时长先取，再恢复原顺序。
export function chooseGaps(captions, keepFrames, speech, capacity, indices, fps = 30) {
  const all = pauseList(captions, keepFrames, fps);
  const omitted = [],
    options = [];
  for (const row of all) {
    if (indices && !indices.includes(row.index)) {
      omitted.push({ ...row, reason: 'excluded' });
    } else if (speech?.unverified?.some((span) => span.start < row.rightStart && span.end > row.leftEnd)) {
      omitted.push({ ...row, reason: 'unverified' });
    } else if (
      speech?.words.some(
        (word) => word.start * fps < row.rightStart - 1e-9 && word.end * fps > row.leftEnd + 1e-9
      )
    ) {
      omitted.push({ ...row, reason: 'speech' });
    } else options.push(row);
  }
  if (indices) {
    if (options.length !== indices.length) throw Error('所选停顿已变化或包含识别出的台词。');
    return { chosen: options, skipped: 0, omitted };
  }
  options.sort((a, b) => b.rightStart - b.leftEnd - (a.rightStart - a.leftEnd));
  const chosen = options.slice(0, Math.max(0, capacity)).sort((a, b) => a.index - b.index);
  for (const row of options.slice(chosen.length)) omitted.push({ ...row, reason: 'capacity' });
  return { chosen, skipped: omitted.length, omitted: omitted.sort((a, b) => a.index - b.index) };
}

export function chooseGapsInScope(captions, keepFrames, speech, capacity, indices, fps = 30) {
  const included = new Set(indices);
  const omitted = [],
    options = [];
  for (const row of pauseList(captions, keepFrames, fps)) {
    if (!included.has(row.index)) {
      omitted.push({ ...row, reason: 'excluded' });
    } else if (speech?.unverified?.some((span) => span.start < row.rightStart && span.end > row.leftEnd)) {
      omitted.push({ ...row, reason: 'unverified' });
    } else if (
      speech?.words.some(
        (word) => word.start * fps < row.rightStart - 1e-9 && word.end * fps > row.leftEnd + 1e-9
      )
    ) {
      omitted.push({ ...row, reason: 'speech' });
    } else options.push(row);
  }
  options.sort((a, b) => b.rightStart - b.leftEnd - (a.rightStart - a.leftEnd));
  const chosen = options.slice(0, Math.max(0, capacity)).sort((a, b) => a.index - b.index);
  for (const row of options.slice(chosen.length)) omitted.push({ ...row, reason: 'capacity' });
  const sortedOmitted = omitted.sort((a, b) => a.index - b.index);
  return {
    chosen,
    skipped: sortedOmitted.filter((row) => row.reason !== 'excluded').length,
    omitted: sortedOmitted,
  };
}

// 旧整片重排按素材帧直接拼接，无法表达变速时钟或跨片段的联动关系。
export function checkLinearEdit(timeline) {
  if (timeline.nested?.length) throw Error('请进入子序列后使用整片精剪。');
  if (
    timeline.adjustments?.length ||
    timeline.clips.some(
      (clip) =>
        (clip.sourceDuration ?? clip.duration) !== clip.duration ||
        clip.groupId ||
        clip.compoundId ||
        clip.splitLinked ||
        clip.effects?.speedRamp ||
        clip.effects?.regionMask?.keyframes?.length ||
        Object.values(clip.effects?.keyframes ?? {}).some((points) => points?.length)
    )
  )
    throw Error('当前整片重排无法保留变速、关键帧、编组或调整图层，请先在时间线副本中处理。');
}
// 只有独立、未静音、无间隙的多机位主声才能随画面重排。普通分离原声不参与。
function multicamSound(timeline, primary, frames) {
  const sound = timeline.clips
    .filter((clip) => isMulticamMasterId(clip.detachedFrom))
    .sort((left, right) => left.start - right.start);
  if (!sound.length) return sound;
  const master = sound[0];
  const track = timeline.tracks.find((item) => item.id === master.track);
  if (
    track?.kind !== 'audio' ||
    track.muted ||
    track.locked ||
    timeline.master?.muted ||
    timeline.tracks.some((row) => row.solo) ||
    timeline.clips.some(
      (clip) =>
        clip.id === master.detachedFrom ||
        (clip.track === primary &&
          (clip.audioMuted !== true || clip.disabled || clip.detachedFrom || clip.audioDetached))
    ) ||
    sound.some(
      (clip, index) =>
        clip.track !== master.track ||
        clip.asset !== master.asset ||
        clip.detachedFrom !== master.detachedFrom ||
        clip.stem ||
        clip.stemPair ||
        clip.audioMuted ||
        clip.disabled ||
        clip.audioDetached ||
        clip.fade_in ||
        clip.fade_out ||
        clip.effects?.reverse ||
        clip.effects?.freeze !== undefined ||
        (clip.effects?.ramp && clip.effects.ramp !== 'normal') ||
        clip.start !== (index ? sound[index - 1].start + sound[index - 1].duration : 0)
    ) ||
    sound.at(-1).start + sound.at(-1).duration !== frames
  )
    throw Error('多机位主声不连续或已改变，请先核对主声和画面。');
  return sound;
}

export function wholeSource(timeline, editing, assets) {
  checkLinearEdit(timeline);
  const track = timeline.tracks.find((item) => item.kind === 'video');
  if (!track || track.hidden || track.muted || hasAutomation(editing.automation))
    throw Error('整片精剪需要可听、未变速的主视频轨。');
  const voice = timeline.clips.filter((item) => item.track === track.id).sort((a, b) => a.start - b.start);
  const frames = voice.length ? voice.at(-1).start + voice.at(-1).duration : 0;
  const masterVoice = multicamSound(timeline, track.id, frames);
  const sourceTrack = masterVoice.length
    ? timeline.tracks.find((row) => row.id === masterVoice[0].track)
    : track;
  if (timeline.master?.buses?.some((bus) => bus.id === sourceTrack.busId && bus.muted))
    throw Error('主声总线已静音，请先核对原声。');
  const music = timeline.clips.filter((item) => item.track !== track.id && !masterVoice.includes(item));
  if (masterVoice.length) {
    const asset = assets[masterVoice[0].asset];
    if (asset?.kind !== 'video' || asset.has_audio !== true || asset.missing)
      throw Error('多机位主声素材缺失。');
  }
  if (
    !voice.length ||
    voice.some((clip, index) => {
      const previous = voice[index - 1],
        asset = assets[clip.asset];
      return (
        clip.start !== (previous ? previous.start + previous.duration : 0) ||
        clip.fade_in ||
        clip.fade_out ||
        asset?.kind !== 'video' ||
        (!masterVoice.length && !asset.has_audio) ||
        asset.missing
      );
    })
  )
    throw Error('整片精剪需要主轨连续有声视频，暂不支持空隙或转场。');
  if (
    music.some(
      (item) =>
        assets[item.asset]?.kind !== 'audio' ||
        item.start + item.duration > frames ||
        !timeline.tracks.some(
          (row) => row.id === item.track && row.kind === 'audio' && !row.hidden && !row.muted
        )
    )
  ) {
    throw Error('整片模式支持主轨和连续配乐，暂不处理叠加画面、隐藏轨或超出片尾的配乐。');
  }
  if (editing.captions.some((item) => item.end * timeline.fps > frames + 1e-6))
    throw Error('请先校正片尾字幕。');
  return { voice, masterVoice, music, frames: Math.max(frames, graphicEnd(timeline.graphics)) };
}

export function mergeCuts(timeline, editing, cuts) {
  const fps = timeline.fps;
  if (cuts.length) checkLinearEdit(timeline);
  const primary = timeline.tracks.find((row) => row.kind === 'video')?.id;
  let clips = timeline.clips.filter((c) => c.track === primary);
  let captions = editing.captions;
  let frames = Math.max(...clips.map((c) => c.start + c.duration));
  const masterVoice = multicamSound(timeline, primary, frames);
  clips = clips.concat(masterVoice);
  let previous = Infinity;
  for (const cut of [...cuts].reverse()) {
    const { index, start, end } = cut;
    if (
      ![index, start, end].every(Number.isSafeInteger) ||
      index < 0 ||
      index >= previous ||
      !captions[index + 1] ||
      start >= end ||
      start < 1 ||
      end >= frames ||
      start + 1e-9 < captions[index].end * fps ||
      end > captions[index + 1].start * fps + 1e-9
    )
      throw Error('切点与原字幕不一致。');
    ({ clips, captions } = projectPause(clips, captions, cut, fps));
    previous = index;
    frames -= end - start;
  }
  for (const clip of timeline.clips.filter((c) => c.track !== primary && !masterVoice.includes(c))) {
    const duration = Math.min(clip.duration, frames - clip.start);
    if (duration <= 0 || duration < clip.fade_in + clip.fade_out)
      throw Error('剪后配乐片尾不足，请保留部分停顿。');
    clips.push({ ...clip, duration });
  }
  if (clips.length > 1000) throw Error('剪后会超过 1000 个片段，请减少勾选。');
  const graphics = cutGraphics(timeline.graphics, cuts);
  const total = Math.max(frames, graphicEnd(graphics));
  return {
    timeline: shiftProgramPoints(
      {
        ...timeline,
        ...shiftMix(timeline, cuts, new Set([primary, ...masterVoice.map((clip) => clip.track)])),
        clips,
        ...(graphics && { graphics }),
      },
      cuts,
      total
    ),
    editing: { ...editing, ...shiftLanguageCaptions(editing, cuts, fps), captions },
    frames: total,
  };
}

// 桌面与隔离对照共用同一套切点验证，禁止从缺少首刀证据的终版反推初剪。
export function reviewedCuts(list, keepFrames, sourceFrames, value) {
  const invalid = Error('整片复核结果不完整，已保留原工程。');
  const record = (item) => item !== null && typeof item === 'object' && !Array.isArray(item);
  const edge = (item) => item === 'clear' || item === 'clipped' || item === 'unknown';
  const reasons = ['unverified', 'audio_content', 'short_pause', 'clipped'];
  if (
    !record(value) ||
    value.mode !== 'whole' ||
    value.sourceFrames !== sourceFrames ||
    !Array.isArray(value.rows) ||
    value.rows.length !== list.length ||
    !list.length
  )
    throw invalid;
  const cuts = [];
  let removed = 0;
  const rows = value.rows.map((row, i) => {
    const item = list[i];
    if (
      !record(row) ||
      row.index !== item.index ||
      !Array.isArray(row.attempts) ||
      !row.attempts.length ||
      row.attempts.length > 2
    )
      throw invalid;
    const initial = pauseCut(item, keepFrames, sourceFrames);
    const attempts = [];
    for (const attempt of row.attempts) {
      if (
        !record(attempt) ||
        !Number.isSafeInteger(attempt.start) ||
        !Number.isSafeInteger(attempt.end) ||
        attempt.start >= attempt.end ||
        !edge(attempt.tail) ||
        !edge(attempt.head)
      )
        throw invalid;
      const prior = attempts[0];
      if (!prior) {
        if (attempt.start !== initial.start || attempt.end !== initial.end) throw invalid;
      } else {
        if (
          prior.tail === 'unknown' ||
          prior.head === 'unknown' ||
          (prior.head !== 'clipped' && prior.tail !== 'clipped') ||
          attempt.start < prior.start ||
          attempt.end > prior.end ||
          (attempt.start === prior.start && attempt.end === prior.end)
        )
          throw invalid;
      }
      attempts.push({ start: attempt.start, end: attempt.end, head: attempt.head, tail: attempt.tail });
    }
    const last = attempts[attempts.length - 1];
    const status =
      last.tail === 'clear' && last.head === 'clear'
        ? attempts.length === 1
          ? 'passed'
          : 'repaired'
        : 'preserved';
    if (row.status !== status) throw invalid;
    let reason;
    if (status === 'preserved') {
      const unknown = last.tail === 'unknown' || last.head === 'unknown';
      reason = row.reason === undefined ? (unknown ? 'unverified' : 'clipped') : row.reason;
      if (!reasons.includes(reason) || unknown !== (reason === 'unverified')) throw invalid;
    } else if (row.reason !== undefined) throw invalid;
    const outputFrame = last.start - removed;
    if (status !== 'preserved') {
      cuts.push({ index: item.index, start: last.start, end: last.end });
      removed += last.end - last.start;
    }
    return {
      index: item.index,
      status,
      start: item.start,
      end: item.end,
      outputFrame,
      attempts,
      ...(reason ? { reason } : {}),
    };
  });
  if (value.reviewed !== Boolean(cuts.length) || value.frames !== sourceFrames - removed) throw invalid;
  return { rows, cuts, removed };
}
