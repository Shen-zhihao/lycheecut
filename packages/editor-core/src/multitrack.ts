// 按变速前的时间轴帧剪掉文稿选区，音画、字幕和全局曲线一起收拢。
import { isMulticamMasterId, validClipOverlaps } from '../../renderer/runtime/timelineBounds.js';
export { multicamMasterId } from '../../renderer/runtime/timelineBounds.js';
import { createSpeedRamp } from '../../renderer/runtime/speedRamp.js';
import { shiftMix } from '../../renderer/runtime/mixTiming.js';
export { shiftMix };
import {
  cutGraphics,
  frameAfterCuts,
  shiftLanguageCaptions,
  shiftProgramPoints,
} from '../../renderer/runtime/overlayTiming.js';
export { shiftLanguageCaptions, shiftProgramPoints };
import type { OriginalSegment } from './editReview.ts';
import type { EditorAsset, TranscriptPart } from './types.ts';
import {
  timelineFrames,
  timelineLimits,
  subjectCovers,
  trimSubjectMask,
  type Timeline,
  type TimelineClip,
  type TimelineFps,
} from './timeline.ts';
import { normalizeCaptions, type Caption, type Editing } from '../../renderer/runtime/editing.js';
import { automationValue, normalizeAutomation } from '../../renderer/runtime/automation.js';

export type MultitrackTimeline = Timeline & {
  inactiveMode?: { editing: Editing; subtitles: boolean };
  transcriptSource?: string;
  originals?: OriginalSegment[];
};

// 主轨原声、对应的分离原声及多机位主声参与转写。隐藏画面不会关闭声音。
export function mainAudioClips(timeline: Timeline) {
  const main = timeline.tracks.find((track) => track.kind === 'video');
  if (!main) return [];
  const solo = timeline.tracks.some((track) => track.solo);
  const audible = new Map(
    timeline.tracks
      .filter(
        (track) =>
          !track.muted &&
          (!solo || track.solo) &&
          !timeline.master?.buses?.some((bus) => bus.id === track.busId && bus.muted)
      )
      .map((track) => [track.id, track.kind])
  );
  const byId = new Map(timeline.clips.map((clip) => [clip.id, clip]));
  const clips = timeline.clips.flatMap((clip) => {
    const kind = audible.get(clip.track);
    // 背景声与人声可能同源同位置，不把伴奏再当成第二份对白。
    if (!kind || clip.audioMuted || clip.disabled || clip.audioDetached || clip.stem === 'background')
      return [];
    if (!clip.detachedFrom) return clip.track === main.id ? [clip] : [];
    if (kind !== 'audio') return [];
    const video = byId.get(clip.detachedFrom);
    // 真正的分离关系优先，不能用标记绕过同源、主轨和分离状态校验。
    if (!video) return !clip.splitLinked && isMulticamMasterId(clip.detachedFrom) ? [clip] : [];
    if (video.track !== main.id || !video.audioDetached || video.asset !== clip.asset) return [];
    // 沿用原片段标识供原稿核对，但时码、效果和启用状态均取自实际发声的一侧。
    return [{ ...clip, id: video.id }];
  });
  return sourceRanges(clips);
}

function playback(clip: TimelineClip) {
  const effects = clip.effects;
  if (!effects || effects.disabled) return;
  if (effects.speedRamp) return { speedRamp: effects.speedRamp, reverse: !!effects.reverse };
  if (effects.reverse) return 'reverse';
  if (effects.ramp && effects.ramp !== 'normal') return effects.ramp;
}

export function clipFitsSource(clip: TimelineClip, asset: EditorAsset, fps: TimelineFps = 30) {
  const used = clip.sourceDuration ?? clip.duration;
  if (clip.effects?.subjectMask && (asset.kind !== 'video' || !subjectCovers(clip.effects.subjectMask, clip)))
    return false;
  if (
    !Number.isSafeInteger(clip.start) ||
    clip.start < 0 ||
    !Number.isSafeInteger(clip.in) ||
    clip.in < 0 ||
    !Number.isSafeInteger(used) ||
    used < 1 ||
    !Number.isSafeInteger(clip.duration) ||
    clip.duration < 1 ||
    clip.start + clip.duration > timelineLimits.projectSeconds * fps
  )
    return false;
  if (asset.kind === 'image') return used === clip.duration;
  const seconds = asset.duration === undefined ? timelineLimits.assetSeconds : asset.duration;
  return (
    Number.isFinite(seconds) &&
    seconds <= timelineLimits.assetSeconds &&
    clip.in + used <= Math.floor(seconds * fps + 0.01)
  );
}

// 两端都使用绝对帧，允许返回亚帧边界。先按实际消耗的素材帧归一化，再应用片内曲线。
export function clipTimeProjection(clip: TimelineClip) {
  const length = clip.sourceDuration ?? clip.duration;
  const effects = clip.effects?.disabled ? undefined : clip.effects;
  const reverse = Boolean(effects?.reverse);
  const { sourceToTimeline, timelineToSource } = createSpeedRamp(effects);
  const curved = Boolean(effects?.speedRamp || (effects?.ramp && effects.ramp !== 'normal'));
  function sourceFrameAt(frame: number) {
    const elapsed = Math.max(0, Math.min(clip.duration, frame - clip.start));
    const offset = curved
      ? timelineToSource(elapsed / clip.duration) * length
      : (elapsed * length) / clip.duration;
    return clip.in + (reverse ? length - offset : offset);
  }
  function timelineFrameAt(frame: number) {
    const offset = Math.max(0, Math.min(length, frame - clip.in));
    const elapsed = reverse ? length - offset : offset;
    if (elapsed === 0) return clip.start;
    if (elapsed === length) return clip.start + clip.duration;
    return (
      clip.start +
      (curved ? sourceToTimeline(elapsed / length) * clip.duration : (elapsed * clip.duration) / length)
    );
  }
  return { sourceFrameAt, timelineFrameAt, reverse };
}

// 同一素材在源时间和工程时间都连续时，只做了分割，跨切点的台词仍是一句。
export function sourceRanges(clips: TimelineClip[]) {
  const ranges: TimelineClip[] = [];
  for (const clip of [...clips].sort((first, second) => first.start - second.start)) {
    const last = ranges.at(-1);
    if (
      last &&
      last.asset === clip.asset &&
      !playback(last) &&
      !playback(clip) &&
      last.in + (last.sourceDuration ?? last.duration) === clip.in &&
      (last.sourceDuration ?? last.duration) * clip.duration ===
        (clip.sourceDuration ?? clip.duration) * last.duration &&
      last.start + last.duration === clip.start
    ) {
      if (last.sourceDuration !== undefined) last.sourceDuration += clip.sourceDuration ?? clip.duration;
      last.duration += clip.duration;
    } else ranges.push({ ...clip });
  }
  return ranges;
}

// 相邻片段的叠化中点只换一次台词，奇数帧时前段多保留一帧。静音检测仍避开整个叠化。
export function speechWindow(clip: TimelineClip, index: number, clips: TimelineClip[]) {
  const previous = clips[index - 1],
    next = clips[index + 1];
  const fadeIn = previous ? Math.max(0, previous.start + previous.duration - clip.start) : 0;
  const fadeOut = next ? Math.max(0, clip.start + clip.duration - next.start) : 0;
  const trim = Math.ceil(fadeIn / 2);
  const start = clip.start + trim;
  const end = clip.start + clip.duration - Math.floor(fadeOut / 2);
  const projection = clipTimeProjection(clip);
  const from = projection.sourceFrameAt(start);
  const to = projection.sourceFrameAt(end);
  return {
    start,
    end,
    fadeIn,
    fadeOut,
    range: {
      ...clip,
      start,
      in: Math.min(from, to),
      duration: end - start,
      ...(clip.sourceDuration !== undefined || playback(clip) ? { sourceDuration: Math.abs(to - from) } : {}),
    },
  };
}

export function transcriptSource(timeline: Timeline, assets: Record<string, EditorAsset>) {
  const ranges = mainAudioClips(timeline).map((clip) => [
    assets[clip.asset]?.asset_id ?? clip.asset,
    clip.start,
    clip.in,
    clip.duration,
    ...(clip.sourceDuration !== undefined && clip.sourceDuration !== clip.duration
      ? [clip.sourceDuration]
      : []),
    ...(playback(clip) ? [playback(clip)] : []),
  ]);
  // 旧 30 帧核对记录仍按原数组读取，其他帧率不能把相同帧号误认成同一段声音。
  return JSON.stringify(timeline.fps === 30 ? ranges : { fps: timeline.fps, ranges });
}

export function subtitleReview(
  timeline: MultitrackTimeline,
  assets: Record<string, EditorAsset>,
  captions: Caption[]
): string {
  if (!captions.length) return '';
  const duration = timelineFrames(timeline) / timeline.fps;
  const invalid = captions.findIndex(
    (caption) => caption.start >= duration || caption.end > duration + 0.000001
  );
  if (invalid >= 0) return `第 ${invalid + 1} 句字幕超出时间线，请先修改时码或关闭字幕。`;
  return timeline.transcriptSource === transcriptSource(timeline, assets)
    ? ''
    : '主轨已变化，请在文稿中核对字幕时间或关闭字幕。';
}

// 先验证原句和词表的绑定，再用同一个时间映射投影句界与词界。
export function mapCaptionTime(caption: Caption, at: (time: number) => number): Caption {
  const { word_timing, ...line } = caption;
  const mapped: Caption = { ...line, start: at(line.start), end: at(line.end) };
  if (word_timing) {
    const timing = normalizeCaptions([caption], timelineLimits.projectSeconds)[0].word_timing;
    if (timing) {
      const words = timing.words.map((word) => ({ ...word, start: at(word.start), end: at(word.end) }));
      if (words.every((word) => word.end > word.start))
        mapped.word_timing = { start: mapped.start, end: mapped.end, words };
    }
  }
  return mapped;
}

export function alignTranscript(
  captions: Caption[],
  clips: TimelineClip[],
  words: TranscriptPart[] = [],
  window?: FrameRange,
  fps: TimelineFps = 30
) {
  return normalizeCaptions(
    sourceRanges(clips).flatMap((clip, index) => {
      const projection = clipTimeProjection(clip);
      if (projection.reverse) return [];
      const first = Math.max(clip.start, window?.start ?? clip.start);
      const last = Math.min(clip.start + clip.duration, window?.end ?? Infinity);
      if (last <= first) return [];
      const from = projection.sourceFrameAt(first) / fps;
      const to = projection.sourceFrameAt(last) / fps;
      const at = (time: number) => {
        if (time === from) return first / fps;
        if (time === to) return last / fps;
        return projection.timelineFrameAt(time * fps) / fps;
      };
      return captions.flatMap((caption) => {
        const start = Math.max(caption.start, from);
        const end = Math.min(caption.end, to);
        if (start >= end) return [];
        let text = caption.text;
        if (words.length && (start > caption.start || end < caption.end)) {
          // 按词中点确定跨切口的词归属，避免裁去的半句话重新出现在字幕里。
          const kept = words.filter((word) => {
            const midpoint = (word.start + word.end) / 2;
            return midpoint >= start && midpoint < end;
          });
          if (!kept.length) return [];
          text = kept
            .map((word) => word.text.trim())
            .join(' ')
            .replace(/([\u3400-\u9fff]) | (?=[\u3400-\u9fff，。！？、；：,.!?;:])/gu, '$1');
        }
        const id = `clip_${index}_${caption.id}`;
        if (start === caption.start && end === caption.end) return [{ ...mapCaptionTime(caption, at), id }];
        return [{ id, text, start: at(start), end: at(end) }];
      });
    }),
    timelineLimits.projectSeconds
  );
}

export type FrameRange = { start: number; end: number };

function shiftCaptions(captions: Caption[], ranges: FrameRange[], fps: number) {
  let remaining = captions;
  for (const { start, end } of [...ranges].reverse()) {
    const frames = end - start;
    remaining = remaining.map((caption) => {
      if (Math.round(caption.end * fps) <= start) return caption;
      if (Math.round(caption.start * fps) < end) throw Error('选区与其他台词重叠，请一并选中或先校正时间。');
      // 文稿删句改变了原声片段的归属。只移动句界，逐词时码等剪后主轨重新绑定。
      return {
        id: caption.id,
        text: caption.text,
        start: Math.max(start / fps, caption.start - frames / fps),
        end: caption.end - frames / fps,
      };
    });
  }
  return remaining;
}

// 组只能整体平移，不能只剪掉成员的一部分。
function checkLinkedCuts(clips: TimelineClip[], ranges: FrameRange[]) {
  const shifts = new Map<string, number>();
  const linked = new Set(
    clips.flatMap((clip) => (clip.splitLinked && clip.detachedFrom ? [clip.detachedFrom] : []))
  );
  for (const clip of clips) {
    const link = clip.splitLinked ? clip.detachedFrom : linked.has(clip.id) ? clip.id : undefined;
    const groups = [
      clip.groupId && 'group:' + clip.groupId,
      clip.compoundId && 'compound:' + clip.compoundId,
      link && 'link:' + link,
    ];
    if (!groups.some(Boolean)) continue;
    const shift = clip.start - frameAfterCuts(clip.start, ranges);
    const finish = clip.start + clip.duration;
    if (finish - frameAfterCuts(finish, ranges) !== shift)
      throw Error('剪切会拆开编组、复合片段或联动音画，请先解除关联。');
    for (const group of groups) {
      if (!group) continue;
      if (shifts.has(group) && shifts.get(group) !== shift)
        throw Error('剪切会改变编组、复合片段或联动音画的相对位置。');
      shifts.set(group, shift);
    }
  }
}

// 文稿切点没有人工修边步骤，只有能无损落在整数素材帧上的区间才允许自动保留。
function keptClip(clip: TimelineClip, duration: number, right: boolean, fps: TimelineFps): TimelineClip {
  const fx = clip.effects;
  if (
    fx?.freeze !== undefined ||
    fx?.speedRamp ||
    fx?.regionMask?.keyframes?.length ||
    (fx?.ramp && fx.ramp !== 'normal')
  )
    throw Error('剪切会重置片内曲线变速或定格，请先恢复原速。');
  const original = clip.sourceDuration ?? clip.duration;
  const used = (original * duration) / clip.duration;
  if (!Number.isSafeInteger(used) || used < 1)
    throw Error('变速片段的剪点未落在完整素材帧上，请调整时码再试。');
  const reverse = Boolean(fx?.reverse && !fx.disabled);
  const result = {
    ...clip,
    duration,
    in: clip.in + (right !== reverse ? original - used : 0),
    ...(clip.sourceDuration !== undefined && { sourceDuration: used }),
    fade_in: right ? 0 : Math.min(clip.fade_in, duration),
    fade_out: right ? Math.min(clip.fade_out, duration) : 0,
  };
  if (fx) {
    const effects = { ...fx };
    const elapsed = right ? clip.duration - duration : 0;
    if (fx.subjectMask) effects.subjectMask = trimSubjectMask(fx.subjectMask, result.in, used);
    if (fx.motion && fx.motion !== 'still') {
      effects.motionLength = fx.motionLength ?? clip.duration;
      effects.motionOffset = (fx.motionOffset ?? 0) + elapsed;
    }
    if (right) {
      if (fx.keyframes) {
        effects.keyframeOffset = (fx.keyframeOffset ?? 0) + elapsed;
        if (
          !Number.isSafeInteger(effects.keyframeOffset) ||
          Math.abs(effects.keyframeOffset) > timelineLimits.projectSeconds * fps
        )
          throw Error('剪后关键帧偏移超出可用范围，请调整关键帧。');
      }
      delete effects.transition;
      if (fx.audioIn !== undefined) effects.audioIn = 0;
    } else if (fx.audioOut !== undefined) effects.audioOut = 0;
    if ((effects.audioIn ?? result.fade_in) + (effects.audioOut ?? result.fade_out) > duration)
      throw Error('剪后声音淡变超出片段，请先缩短声音淡变。');
    result.effects = effects;
  }
  return result;
}

// 按原工程帧区间联动删除主轨、配乐、叠化片段、调整层和变速/音量控制点。
export function cutTimelineRanges(
  timeline: Timeline,
  automation: Editing['automation'],
  ranges: FrameRange[],
  affectedTracks?: ReadonlySet<string>
) {
  if (!ranges.length) throw Error('没有可删除的区间。');
  const sorted = [...ranges].sort((left, right) => left.start - right.start);
  const total = timelineFrames(timeline);
  for (const [index, range] of sorted.entries()) {
    if (
      !Number.isSafeInteger(range.start) ||
      !Number.isSafeInteger(range.end) ||
      range.start < 0 ||
      range.end <= range.start ||
      range.end > total ||
      (index > 0 && range.start < sorted[index - 1].end)
    ) {
      throw Error('删除区间无效，请重新核对切点。');
    }
  }
  if (
    sorted.length &&
    timeline.clips.some(
      (clip) =>
        clip.start + clip.duration > sorted[0].start &&
        timeline.tracks.some((track) => track.id === clip.track && track.locked)
    )
  ) {
    throw Error('该剪辑会改变锁定轨道，请先解锁或调整选区。');
  }
  checkLinkedCuts(timeline.clips, sorted);
  let clips = timeline.clips;
  let points = automation.points;
  for (const { start, end } of [...sorted].reverse()) {
    const frames = end - start;
    const kept: TimelineClip[] = [];
    const rightVideos = new Map<string, TimelineClip>();
    for (const clip of clips) {
      const finish = clip.start + clip.duration;
      if (finish <= start) kept.push(clip);
      else if (clip.start >= end) kept.push({ ...clip, start: clip.start - frames });
      else {
        // 剪点落在叠化内时，舍弃只剩叠化尾巴的片段，避免两片同时占用切口。
        const left =
          clip.start < start &&
          !clips.some(
            (other) =>
              other.track === clip.track && other.start < clip.start && other.start + other.duration >= start
          );
        const right =
          finish > end &&
          !clips.some(
            (other) => other.track === clip.track && other.start > clip.start && other.start <= end
          );
        if (left) kept.push(keptClip(clip, start - clip.start, false, timeline.fps));
        if (right) {
          const remaining = {
            ...keptClip(clip, finish - end, true, timeline.fps),
            id: left ? crypto.randomUUID() : clip.id,
            start,
          };
          if (left && clip.audioDetached) rightVideos.set(clip.id, remaining);
          kept.push(remaining);
        }
      }
    }
    // 声段可以排在画面之前。两侧一起被切开时，右半声段指向右半画面的新 ID。
    clips = kept.map((clip) => {
      const video = clip.detachedFrom && rightVideos.get(clip.detachedFrom);
      if (
        !video ||
        video.asset !== clip.asset ||
        video.start !== clip.start ||
        video.in !== clip.in ||
        video.duration !== clip.duration ||
        (video.sourceDuration ?? video.duration) !== (clip.sourceDuration ?? clip.duration)
      )
        return clip;
      return { ...clip, detachedFrom: video.id };
    });
    if (points.length > 1) {
      const boundary = start / timeline.fps;
      const before = points.filter((point) => point.at < boundary);
      const after = points
        .filter((point) => point.at > end / timeline.fps)
        .map((point) => ({ ...point, at: point.at - frames / timeline.fps }));
      const lastFrame = (start - 1) / timeline.fps;
      if (lastFrame >= 0 && (before.at(-1)?.at ?? -1) < lastFrame)
        before.push({ ...automationValue(points, lastFrame), at: lastFrame });
      points = [...before, { ...automationValue(points, end / timeline.fps), at: boundary }, ...after];
    }
  }
  const nested = timeline.nested?.flatMap((instance) => {
    const end = instance.start + instance.duration;
    const parts: (typeof instance)[] = [];
    let cursor = instance.start;
    function keep(until: number) {
      if (until <= cursor) return;
      parts.push({
        ...instance,
        id: parts.length ? crypto.randomUUID() : instance.id,
        start: frameAfterCuts(cursor, sorted),
        in: instance.in + cursor - instance.start,
        duration: until - cursor,
      });
    }
    for (const cut of sorted) {
      if (cut.start >= end) break;
      if (cut.end <= cursor) continue;
      keep(cut.start);
      cursor = cut.end;
      if (parts.length > 64) throw Error('剪辑后会超过 64 个嵌套片段，请减少选区。');
    }
    keep(end);
    return parts;
  });
  if (!clips.length && !nested?.length) throw Error('请至少保留一个片段。');
  if (nested && nested.length > 64) throw Error('剪辑后会超过 64 个嵌套片段，请减少选区。');
  if (clips.length + (nested?.length ?? 0) > timelineLimits.clips)
    throw Error('剪辑后会超过 1000 个片段，请减少选区。');
  if (!validClipOverlaps(clips)) throw Error('删句会破坏同轨叠化，请先调整转场。');
  // 波纹调用可能只传入移动轨，不能把它的末帧当成整个工程的末帧。
  const adjustments = timeline.adjustments?.flatMap((layer) => {
    const start = frameAfterCuts(layer.start, sorted);
    const end = frameAfterCuts(layer.start + layer.duration, sorted);
    return end > start ? [{ ...layer, start, duration: end - start }] : [];
  });
  const graphics = cutGraphics(timeline.graphics, sorted);
  return {
    ...shiftMix(timeline, sorted, affectedTracks),
    clips,
    ...(nested && { nested }),
    ...(graphics && { graphics }),
    ...(adjustments && { adjustments }),
    automation: normalizeAutomation({ version: 1, points }),
  };
}

export function cutSentences(timeline: Timeline, editing: Editing, ids: string[]) {
  const selected = new Set(ids);
  const { fps } = timeline;
  const total = timelineFrames(timeline);
  const ranges: { start: number; end: number }[] = [];
  const remaining: Caption[] = [];
  for (const caption of editing.captions) {
    if (!selected.delete(caption.id)) {
      remaining.push(caption);
      continue;
    }
    const start = Math.round(caption.start * fps);
    const end = Math.min(total, Math.round(caption.end * fps));
    if (end <= start || end < caption.end * fps - 1.5)
      throw Error('所选台词超出当前时间线或不足一帧，请先校正字幕时间。');
    const previous = ranges.at(-1);
    if (previous && previous.end >= start) previous.end = Math.max(previous.end, end);
    else ranges.push({ start, end });
  }
  if (selected.size || !ranges.length) throw Error('文稿已变化，请重新选择台词。');

  const captions = shiftCaptions(remaining, ranges, fps);
  const { automation, ...changes } = cutTimelineRanges(timeline, editing.automation, ranges);
  if (changes.adjustments?.length) {
    const last = Math.max(...changes.clips.map((clip) => clip.start + clip.duration));
    changes.adjustments = changes.adjustments.flatMap((layer) => {
      const duration = Math.min(layer.duration, last - layer.start);
      return duration > 0 ? [{ ...layer, duration }] : [];
    });
  }
  return {
    timeline: shiftProgramPoints({ ...timeline, ...changes }, ranges, timelineFrames(changes)),
    editing: {
      ...editing,
      ...shiftLanguageCaptions(editing, ranges, fps),
      captions: normalizeCaptions(captions, timelineLimits.projectSeconds),
      automation,
    },
  };
}
