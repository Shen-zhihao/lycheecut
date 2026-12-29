// 生成鼓点标记、按拍分割或单处滚动修剪的预览，确认后只返回一份新时间线。
import type { MultitrackTimeline } from '@/domain/multitrack';
import { splitClip, type TimelineClip } from '@/domain/timeline';
import { musicSource, type Beat } from '@/pages/smartEdit/components/BeatCuts/lib/beatAnalysis';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { clipProblem, markerColors } from '@/pages/smartEdit/lib/timelineInteraction';

export type BeatMode = 'mark' | 'split' | 'roll';
type Project = Pick<EditorController, 'assets' | 'editing'> & { timeline: MultitrackTimeline };
type BeatRow = Beat & { reason?: string; clipId?: string; from?: number; adjusted?: TimelineClip[] };

function splitRow({ timeline, assets }: Project, lane: TimelineClip[], beat: Beat): BeatRow {
  const { frame } = beat;
  if (lane.some((clip) => clip.start === frame || clip.start + clip.duration === frame))
    return { ...beat, reason: '已有边界' };
  const covering = lane.filter((clip) => clip.start < frame && frame < clip.start + clip.duration);
  if (covering.length !== 1) return { ...beat, reason: covering.length ? '转场内' : '空隙' };
  const [clip] = covering;
  const asset = assets[clip.asset];
  if (!availableMedia(asset) || asset.kind === 'audio' || !sourceFrames(asset))
    return { ...beat, reason: '素材不可用' };
  if (
    clip.groupId ||
    clip.compoundId ||
    clip.splitLinked ||
    timeline.clips.some((c) => c.splitLinked && c.detachedFrom === clip.id)
  )
    return { ...beat, reason: '保留片段联动' };
  if (clip.sourceDuration !== undefined) return { ...beat, reason: '保留变速' };
  const left = frame - clip.start;
  const fx = clip.effects;
  // 核心能延续推近、构图和调色。重新起算的速度、定格、颗粒或音频滤镜会改变原效果。
  if (
    fx &&
    (fx.reverse ||
      fx.freeze !== undefined ||
      fx.speedRamp ||
      (fx.ramp && fx.ramp !== 'normal') ||
      fx.grain ||
      fx.bass ||
      fx.mid ||
      fx.treble ||
      fx.denoise ||
      fx.voice ||
      fx.duck)
  )
    return { ...beat, reason: '保留原特效' };
  if (
    left <= Math.max(clip.fade_in, fx?.audioIn ?? 0) ||
    clip.duration - left <= Math.max(clip.fade_out, fx?.audioOut ?? 0)
  )
    return { ...beat, reason: '淡变内' };
  if (clip.in + left > 3600 * timeline.fps || clipProblem(timeline, clip, clip, asset))
    return { ...beat, reason: '片段越界' };
  return { ...beat, clipId: clip.id };
}

function rollRows(
  { timeline, assets, editing }: Project,
  lane: TimelineClip[],
  beats: Beat[],
  music: TimelineClip
) {
  const rows: BeatRow[] = [];
  const primary = timeline.tracks.find((track) => track.kind === 'video')?.id;
  if (primary === lane[0]?.track && (timeline.transcriptSource !== undefined || editing.captions.length))
    return rows;
  for (const [index, right] of lane.entries()) {
    const left = lane[index - 1];
    const from = right.start;
    if (
      !left ||
      left.start + left.duration !== from ||
      from < music.start ||
      from >= music.start + music.duration
    )
      continue;
    if (
      [left, right].some((clip) => {
        const asset = assets[clip.asset];
        return (
          !availableMedia(asset) ||
          asset.kind !== 'video' ||
          asset.has_audio !== false ||
          !!clip.groupId ||
          !!clip.compoundId ||
          clip.sourceDuration !== undefined ||
          !sourceFrames(asset) ||
          clip.fade_in ||
          clip.fade_out ||
          (clip.effects && Object.keys(clip.effects).length) ||
          clipProblem(timeline, clip, clip, asset)
        );
      })
    )
      continue;
    const next = lane[index + 1];
    if (next && next.start < right.start + right.duration) continue;
    const beat = beats.reduce<Beat | undefined>(
      (nearest, current) =>
        !nearest || Math.abs(current.frame - from) < Math.abs(nearest.frame - from) ? current : nearest,
      undefined
    );
    if (!beat || beat.frame === from || Math.abs(beat.frame - from) > 5) continue;
    const delta = beat.frame - from;
    if (
      editing.captions.some(
        (caption) =>
          caption.start * timeline.fps < Math.max(from, beat.frame) &&
          caption.end * timeline.fps > Math.min(from, beat.frame)
      )
    )
      continue;
    // 左片只改出点，右片的入点和起始帧同移，保留两侧外边界与原素材时码。
    const before = { ...left, duration: left.duration + delta };
    const after = { ...right, start: beat.frame, in: right.in + delta, duration: right.duration - delta };
    const clips = timeline.clips.map((clip) => (clip === left ? before : clip === right ? after : clip));
    const candidate = { ...timeline, clips };
    if (
      clipProblem(candidate, left, before, assets[left.asset]) ||
      clipProblem(candidate, right, after, assets[right.asset])
    )
      continue;
    rows.push({ ...beat, from, adjusted: clips });
  }
  return rows;
}

export function planBeats(
  project: Project,
  sourceId: string,
  beats: Beat[],
  mode: BeatMode,
  trackId?: string
) {
  const { timeline, assets, editing } = project;
  const source = musicSource(timeline, assets, sourceId);
  const track = timeline.tracks.find((item) => item.id === trackId && item.kind === 'video');
  let problem = '';
  let rows: BeatRow[] = [];
  if (typeof source === 'string') problem = source;
  else if (mode !== 'mark' && (!track || track.locked || track.hidden)) problem = '请选择可编辑的视频轨。';
  else if (mode !== 'mark' && editing.automation.points.some((point) => point.speed !== 1))
    problem = '全局变速时仅支持添加标记。';
  else {
    const { clip } = source;
    const inside = beats.filter(
      (beat) =>
        Number.isSafeInteger(beat.frame) &&
        beat.frame >= clip.start &&
        beat.frame < clip.start + clip.duration
    );
    const unique = [...new Map(inside.map((beat) => [beat.frame, beat])).values()];
    if (mode === 'mark') {
      const existing = new Set(timeline.markers?.map((marker) => marker.frame));
      rows = unique.map((beat) => (existing.has(beat.frame) ? { ...beat, reason: '已有标记' } : beat));
    } else {
      const lane = timeline.clips.filter((item) => item.track === trackId).sort((a, b) => a.start - b.start);
      rows =
        mode === 'split'
          ? unique.map((beat) => splitRow(project, lane, beat))
          : rollRows(project, lane, unique, clip);
    }
  }
  function apply(selection: ReadonlySet<number>): MultitrackTimeline {
    if (problem) throw Error(problem);
    const chosen = rows.filter((row) => !row.reason && selection.has(row.from ?? row.frame));
    if (!chosen.length) throw Error('请先选择可用的候选。');
    if (mode === 'mark') {
      const added = chosen.map((row, index) => ({
        id: crypto.randomUUID(),
        frame: row.frame,
        label: '鼓点 ' + (index + 1),
        color: markerColors[3].color,
      }));
      return {
        ...timeline,
        markers: [...(timeline.markers ?? []), ...added].sort((a, b) => a.frame - b.frame),
      };
    }
    if (mode === 'roll') {
      if (chosen.length !== 1 || !chosen[0].adjusted) throw Error('每次请选择一个剪点。');
      return { ...timeline, clips: chosen[0].adjusted };
    }
    if (timeline.clips.length + chosen.length > 1000) throw Error('分割后将超过 1000 个片段，请减少选择。');
    // 从后往前切，左侧一直沿用原标识。任何一步失败都不会交付中间状态。
    let next = timeline;
    for (const row of chosen.sort((a, b) => b.frame - a.frame)) {
      if (!row.clipId) throw Error('请重新选择视频轨。');
      next = splitClip(next, row.clipId, row.frame);
    }
    return next;
  }
  return { rows, problem, apply };
}
