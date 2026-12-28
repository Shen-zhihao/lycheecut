// 波纹操作先生成待确认的结果，主轨字幕、曲线和标记按同一段源帧收拢。
import {
  cutTimelineRanges,
  mainAudioClips,
  transcriptSource,
  type MultitrackTimeline,
} from '@/domain/multitrack';
import { splitClip } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { clipProblem } from './drag.ts';
import { normalizeCaptions } from './runtime.ts';

export type RippleMode = 'delete' | 'gap' | 'trimHead' | 'trimTail';

export function planRipple(
  timeline: MultitrackTimeline,
  editing: EditorController['editing'],
  assets: EditorController['assets'],
  id: string,
  mode: RippleMode,
  frame?: number
) {
  const { tracks, fps } = timeline;
  const original = timeline.clips.find((item) => item.id === id);
  const track = tracks.find((item) => item.id === original?.track);
  if (!original || !track) throw Error('请先选择片段。');
  if (track.locked) throw Error('请先解锁所选轨道。');
  const trimming = mode === 'trimHead' || mode === 'trimTail';
  let clips = timeline.clips;
  let selected = original;
  if (trimming) {
    if (
      frame === undefined ||
      !Number.isSafeInteger(frame) ||
      frame <= original.start ||
      frame >= original.start + original.duration
    )
      throw Error('请将播放头移到所选片段内部。');
    if (original.groupId) throw Error('请先取消编组，再波纹修剪。');
    if (original.compoundId) throw Error('请先拆开复合片段，再波纹修剪。');
    if (original.splitLinked || clips.some((item) => item.splitLinked && item.detachedFrom === id))
      throw Error('请先合拢音画或解除拆分编辑联动。');
    const asset = assets[original.asset];
    if (!asset?.path || asset.missing || (asset.kind !== 'image' && !Number.isFinite(asset.duration)))
      throw Error('素材不可用，请先重新关联。');
    const head = mode === 'trimHead';
    const fx = original.effects;
    if (fx?.ramp && fx.ramp !== 'normal' && !fx.disabled) throw Error('请先取消片内曲线变速。');
    if (fx?.freeze !== undefined && fx.freeze < frame - original.start === head)
      throw Error('修剪会移除定格画面，请先调整定格帧。');
    const problem = clipProblem(timeline, original, original, asset);
    if (problem) throw Error(problem);
    // 只取会影响切点的同轨邻片做临时分割。最终只保留一半，满 100 段时也不增加工程片段数。
    const neighbors = clips.filter(
      (item) =>
        item.track === track.id &&
        item !== original &&
        item.start < original.start + original.duration &&
        item.start + item.duration > original.start
    );
    const [left, right] = splitClip({ ...timeline, clips: [original, ...neighbors] }, id, frame).clips;
    // 待删除的一半用临时 ID，保留的一半始终沿用原 ID，选区和素材关系不变。
    selected = head ? { ...left, id: right.id } : right;
    const retained = head ? { ...right, id } : left;
    if (Math.abs(retained.effects?.keyframeOffset ?? 0) > 108000) throw Error('修剪后关键帧偏移超出范围。');
    const issue = clipProblem(timeline, original, retained, asset);
    if (issue) throw Error(issue);
    clips = clips.flatMap((item) =>
      item !== original ? [item] : head ? [selected, retained] : [retained, selected]
    );
  }
  const primary = track === tracks.find((item) => item.kind === 'video');
  const start =
    mode !== 'gap'
      ? selected.start
      : Math.max(
          0,
          ...clips
            .filter((item) => item.track === track.id && item.start < selected.start)
            .map((item) => item.start + item.duration)
        );
  const end = mode !== 'gap' ? selected.start + selected.duration : selected.start;
  const frames = end - start;
  if (frames < 1) throw Error('片段前没有可闭合的间隙。');

  // 横跨删除区间的音乐和叠加画面留在原位，不切开它们。辅助轨操作仅收拢本轨。
  const occupied = new Set(
    clips
      .filter((item) => item !== selected && item.start < end && item.start + item.duration > start)
      .map((item) => item.track)
  );
  if (occupied.has(track.id)) throw Error('剪点位于转场内，请先移除相邻转场。');
  const moving = new Set(
    tracks
      .filter((item) => !item.locked && !occupied.has(item.id) && (primary || item === track))
      .map((item) => item.id)
  );
  if (trimming) {
    // 即便目标未成组，后段也可能与锁轨、跨剪点的保留轨或剪点前的片段关联。
    const moved = new Set(
      timeline.clips.filter((item) => moving.has(item.track) && item.start >= end).map((item) => item.id)
    );
    for (const item of timeline.clips) {
      if (item.splitLinked && item.detachedFrom && moved.has(item.id) !== moved.has(item.detachedFrom))
        throw Error('修剪会错开已展开的音画，请先解除联动。');
      if (!moved.has(item.id)) continue;
      if (
        item.groupId &&
        timeline.clips.some((other) => other.groupId === item.groupId && !moved.has(other.id))
      )
        throw Error('修剪会错开编组成员，请先取消编组。');
      if (
        item.compoundId &&
        timeline.clips.some((other) => other.compoundId === item.compoundId && !moved.has(other.id))
      )
        throw Error('修剪会错开复合片段成员，请先拆开复合片段。');
    }
  }
  const next = { ...timeline };
  let result = editing;
  let shifted = 0;
  let removed = 0;
  if (primary) {
    const shiftTime = (seconds: number) => Math.max(start / fps, seconds - frames / fps);
    const captions = editing.captions.flatMap((caption) => {
      if (caption.end <= start / fps + 1e-7) return [caption];
      if (caption.start >= end / fps - 1e-7) {
        const moved = { ...caption, start: shiftTime(caption.start), end: shiftTime(caption.end) };
        if (moved.end <= moved.start) throw Error('剪点与字幕重叠，请先调整字幕时间。');
        if (caption.word_timing) {
          // 先按原句验证词表，防止过期时码在后续波纹中碰巧对齐。
          const timing = normalizeCaptions([caption])[0].word_timing;
          delete moved.word_timing;
          if (timing) {
            const words = timing.words.map((word) => ({
              ...word,
              start: shiftTime(word.start),
              end: shiftTime(word.end),
            }));
            if (words.every((word) => word.end > word.start))
              moved.word_timing = { start: moved.start, end: moved.end, words };
          }
        }
        shifted++;
        return [moved];
      }
      if (mode !== 'gap' && caption.start >= start / fps - 1e-7 && caption.end <= end / fps + 1e-7) {
        removed++;
        return [];
      }
      throw Error('剪点与字幕重叠，请先调整字幕时间。');
    });
    const affected = clips.filter((item) => moving.has(item.track));
    // 核心只看到随动轨，会把调整层裁到这些轨的末帧。不能因此丢掉保留轨上方的片尾效果。
    if (trimming && timeline.adjustments?.length) {
      const last = Math.max(...affected.map((item) => item.start + item.duration));
      if (
        clips.some((item) => item.start + item.duration > last) &&
        timeline.adjustments.some((layer) => layer.start + layer.duration > last)
      )
        throw Error('片尾调整层延伸到未随动的轨道，请先调整图层范围或轨道锁定状态。');
    }
    const cut = cutTimelineRanges({ ...timeline, clips: affected }, editing.automation, [{ start, end }]);
    if (cut.adjustments) next.adjustments = cut.adjustments;
    const byId = new Map(cut.clips.map((item) => [item.id, item]));
    next.clips = clips.flatMap((item) => (moving.has(item.track) ? (byId.get(item.id) ?? []) : item));
    result = { ...editing, captions, automation: cut.automation };
    if (timeline.transcriptSource !== undefined) {
      const reviewed = timeline.transcriptSource === transcriptSource(timeline, assets);
      const nextSource = transcriptSource(next, assets);
      // 先按剪前画面找到留在原位的分离原声，再复用主轨转写的静音、禁用和独奏规则。
      const retainedVoice =
        reviewed &&
        (shifted > 0 || removed > 0) &&
        mainAudioClips({
          ...timeline,
          clips: timeline.clips.filter(
            (item) => item.audioDetached || (item.detachedFrom && !moving.has(item.track))
          ),
        }).some((item) => item.start + item.duration > start);
      if (reviewed && !retainedVoice) next.transcriptSource = nextSource;
      // 待核对的旧来源可能恰与连续波纹的中间结果一致，不得据此恢复核对状态。
      else if (retainedVoice || timeline.transcriptSource === nextSource) delete next.transcriptSource;
    }
    const shift = (frame: number) => (frame <= start ? frame : Math.max(start, frame - frames));
    const total = Math.max(...next.clips.map((item) => item.start + item.duration));
    if (timeline.markers)
      next.markers = timeline.markers.map((marker) => ({
        ...marker,
        frame: Math.min(total - 1, shift(marker.frame)),
      }));
    if (timeline.inFrame !== undefined) next.inFrame = shift(timeline.inFrame);
    if (timeline.outFrame !== undefined) next.outFrame = Math.min(total, shift(timeline.outFrame));
    if ((next.inFrame ?? 0) >= (next.outFrame ?? total)) {
      delete next.inFrame;
      delete next.outFrame;
    }
  } else {
    next.clips = clips
      .filter((item) => mode === 'gap' || item !== selected)
      .map((item) =>
        item.track === track.id && item.start >= end ? { ...item, start: item.start - frames } : item
      );
  }
  const later = new Set(clips.filter((item) => item.start >= end).map((item) => item.track));
  const movedTracks = tracks
    .filter((item) => moving.has(item.id) && later.has(item.id))
    .map((item) => item.name);
  const stationaryTracks = tracks
    .filter((item) => !moving.has(item.id) && (later.has(item.id) || occupied.has(item.id)))
    .map((item) => item.name);
  return {
    timeline: next,
    editing: result,
    start,
    end,
    primary,
    movedTracks,
    stationaryTracks,
    shifted,
    removed,
  };
}
