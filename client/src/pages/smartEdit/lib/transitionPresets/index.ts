// 从完整轨道定位接点。预选只生成候选，所有勾选项通过后才能作为一次编辑写回。
import type { MultitrackTimeline } from '@/domain/multitrack';
import { timelineLimits, type TimelineClip } from '@/domain/timeline';
import { transitionOptions } from '@/pages/smartEdit/components/EditPointMenu/lib/transitionPresets';
import {
  transitionPatch,
  transitionRange,
  type TransitionMode,
  type TransitionRange,
} from '@/pages/smartEdit/components/MultitrackProperties/lib/clipTiming';
import { mergeEffects } from '@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups';
import { checkClip } from '@/pages/smartEdit/lib/clipOperations/selection.ts';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { validClipOverlaps } from '@/pages/smartEdit/lib/timelineInteraction/runtime.ts';

export const transitionPresets = [...transitionOptions, ['smoothDissolve', '柔和叠化']] as const;
export type TransitionPreset = (typeof transitionPresets)[number][0];
type Project = Pick<EditorController, 'assets' | 'timeMap'> & { timeline: MultitrackTimeline };
export type TransitionScope =
  { clipId: string; mode: TransitionMode } | { trackId: string } | { selectedIds: readonly string[] };
export interface TransitionJunction {
  left: TimelineClip;
  right: TimelineClip;
  mode: TransitionMode;
  audio: boolean;
  problem: string;
  range?: TransitionRange;
}

export function currentPreset(clip: TimelineClip): TransitionPreset {
  const kind = clip.effects?.transition ?? 'dissolve';
  return kind === 'dissolve' && clip.effects?.curve === 'smooth' ? 'smoothDissolve' : kind;
}

export function transitionJunctions({ timeline, assets, timeMap }: Project, scope: TransitionScope) {
  const points: TransitionJunction[] = [];
  const selected = 'selectedIds' in scope ? new Set(scope.selectedIds) : undefined;
  const single = 'clipId' in scope;
  const mode = single ? scope.mode : 'extend';
  const linked = new Set(
    timeline.clips.flatMap((item) => (item.splitLinked && item.detachedFrom ? [item.detachedFrom] : []))
  );
  for (const track of timeline.tracks) {
    const audio = track.kind === 'audio';
    if ((!single && audio) || ('trackId' in scope && scope.trackId !== track.id)) continue;
    const lane = timeline.clips
      .filter((item) => item.track === track.id)
      .sort((left, right) => left.start - right.start);
    for (let index = 1; index < lane.length; index++) {
      const left = lane[index - 1];
      const right = lane[index];
      if (single && right.id !== scope.clipId) continue;
      if (selected && !(selected.has(left.id) && selected.has(right.id))) continue;
      // 只需前两段和后一段即可限制重叠。避免每个切点再次排序整条千段时间线。
      const neighbors = { ...timeline, clips: lane.slice(Math.max(0, index - 2), index + 2) };
      const range = transitionRange(neighbors, right, timeMap, assets[right.asset], mode);
      let problem = '';
      if (track.locked) problem = '轨道已锁定，请先解锁。';
      else if (!audio && track.hidden) problem = '画面轨已隐藏，请先显示轨道。';
      else if (left.disabled || right.disabled) problem = '请先启用接点两侧的片段。';
      else if (left.effects?.disabled || right.effects?.disabled) problem = '请先启用接点两侧的效果。';
      else if (left.groupId || right.groupId || left.compoundId || right.compoundId)
        problem = '请先取消编组或拆开复合片段。';
      else if (right.splitLinked || linked.has(right.id) || right.stemPair)
        problem = '请先解除音画或声部联动，避免错位。';
      else if (
        mode === 'extend' &&
        (right.effects?.speedRamp || (right.effects?.ramp && right.effects.ramp !== 'normal'))
      )
        problem = '片内曲线变速不能延伸片头，请改用移动整段。';
      else if (range.cut === undefined) problem = range.problem;
      else if (range.maximum < Math.max(1, range.minimum))
        problem =
          mode === 'extend' ? '片头余量不足，请先裁剪片头或单独移动整段。' : '片尾或相邻转场没有可用余量。';
      else {
        try {
          // 分离原声的核验还要查找其他轨道上的原画面。
          for (const item of [left, right]) checkClip(item.detachedFrom ? timeline : neighbors, assets, item);
        } catch (reason) {
          problem = reason instanceof Error ? reason.message : '请核对两侧素材与片段范围。';
        }
      }
      points.push({ left, right, audio, mode, problem, range: range.cut === undefined ? undefined : range });
    }
  }
  return points;
}

function transitionClip(
  range: TransitionRange,
  frames: number,
  preset: TransitionPreset | 'restore',
  fps: number
) {
  const { clip } = range;
  const current = clip.effects;
  const transition = preset === 'restore' ? undefined : preset === 'smoothDissolve' ? 'dissolve' : preset;
  const { timing, effects } = transitionPatch(range, frames, transition);
  if (preset === 'smoothDissolve') effects.curve = 'smooth';
  if (preset === 'dissolve' && current?.curve === 'smooth') effects.curve = undefined;
  const shift = range.overlap - frames;
  if (range.mode === 'extend' && shift) {
    if (current?.regionMask?.keyframes?.length) throw Error('转场会改变蒙版跟踪起点，请先调整跟踪范围。');
    if (current?.keyframes) effects.keyframeOffset = (current.keyframeOffset ?? 0) + shift;
    if (current?.motion && current.motion !== 'still') {
      const offset = (current.motionOffset ?? 0) + shift;
      if (offset < 0 || offset > timelineLimits.projectSeconds * fps)
        throw Error('片头运镜余量不足，请先调整运镜。');
      effects.motionOffset = offset;
      effects.motionLength = current.motionLength ?? clip.duration;
    }
  }
  return { ...clip, ...timing, effects: mergeEffects(current, effects) };
}

export function planTransitions(
  project: Project,
  points: readonly TransitionJunction[],
  preset: TransitionPreset | 'restore',
  frames: number
) {
  const { timeline, assets } = project;
  if (!points.length) throw Error('请选择要应用的接点。');
  if (preset !== 'restore' && !transitionPresets.some(([id]) => id === preset))
    throw Error('请选择有效的转场预设。');
  if (!Number.isSafeInteger(frames) || (preset === 'restore' ? frames !== 0 : frames <= 0))
    throw Error('请输入有效的整帧时长。');
  const scope: TransitionScope =
    points.length === 1
      ? { clipId: points[0].right.id, mode: points[0].mode }
      : { selectedIds: points.flatMap(({ left, right }) => [left.id, right.id]) };
  const current = new Map(transitionJunctions(project, scope).map((point) => [point.right.id, point]));
  const changes = new Map<string, TimelineClip>();
  const targets = new Set<string>();
  for (const point of points) {
    const { left, right, mode } = point;
    if (targets.has(right.id)) throw Error('不能重复应用同一个接点。');
    targets.add(right.id);
    const actual = current.get(right.id);
    if (!actual || actual.left !== left || actual.right !== right || actual.mode !== mode)
      throw Error('接点已变化，请重新选择。');
    const { range, problem, audio } = actual;
    if (problem || !range) throw Error(problem || '接点已变化，请重新选择。');
    if (audio && frames) {
      if (preset !== 'dissolve') throw Error('音轨仅支持交叉淡变。');
      if (
        (left.effects?.audioOut ?? Math.max(left.fade_out, frames)) !== frames ||
        (right.effects?.audioIn ?? frames) !== frames
      )
        throw Error('请先调整独立声音淡变或恢复跟随片段。');
    }
    if (range.overlap === frames && (audio || currentPreset(right) === preset) && frames) continue;
    const next = transitionClip(range, frames, preset, timeline.fps);
    if (!audio && frames) {
      const { fps } = timeline;
      const firstFrame = Math.round(project.timeMap.toOutput(next.start / fps) * fps);
      const lastFrame = Math.round(project.timeMap.toOutput(range.cut / fps) * fps);
      if (firstFrame >= lastFrame) throw Error('变速后转场不足一个输出帧，请增加重叠时长。');
    }
    changes.set(right.id, next);
  }
  if (!changes.size) return { timeline, changed: 0 };
  const clips = timeline.clips.map((clip) => changes.get(clip.id) ?? clip);
  if (!validClipOverlaps(clips)) throw Error('所选转场会造成同轨重叠冲突，请缩短时长。');
  if (preset === 'black') {
    // 渲染器在过黑中点覆盖整张合成画布，单改上层会让画中画下方的镜头闪黑。
    const visible = timeline.tracks.filter((track) => track.kind === 'video' && !track.hidden);
    for (const item of changes.values()) {
      const lower = new Set(
        visible
          .slice(
            0,
            visible.findIndex((track) => track.id === item.track)
          )
          .map((track) => track.id)
      );
      if (!lower.size) continue;
      const cut = item.start + frames;
      for (const point of points) {
        if (point.left.start + point.left.duration === cut) lower.delete(point.right.track);
      }
      if (
        clips.some(
          (clip) =>
            lower.has(clip.track) &&
            !clip.disabled &&
            clip.start < cut &&
            clip.start + clip.duration > item.start
        )
      )
        throw Error('上层过黑会遮住下层画面，请同步选择下层同一接点，或改用其他转场。');
    }
  }
  const result = { ...timeline, clips };
  for (const { left, right } of points) {
    const before = changes.get(left.id) ?? left;
    const after = changes.get(right.id) ?? right;
    if (
      (before.effects?.audioIn ?? before.fade_in) +
        (before.effects?.audioOut ?? Math.max(before.fade_out, frames)) >
      before.duration
    )
      throw Error('接点前段的声音淡变会重叠，请缩短时长。');
    checkClip(after.detachedFrom ? result : { ...result, clips: [before, after] }, assets, after);
  }
  return { timeline: result, changed: changes.size };
}

// 首尾淡变不移动片段。两端分别从输出秒回算源帧，避免变速后实际时长不一致。
export function fixedFade({ timeline, assets, timeMap }: Project, clip: TimelineClip, seconds: number) {
  if (!timeline.clips.includes(clip)) throw Error('片段已变化，请重新选择。');
  if (!Number.isFinite(seconds) || seconds <= 0) throw Error('请输入有效的淡变时长。');
  checkClip(timeline, assets, clip);
  if (clip.disabled || clip.effects?.disabled) throw Error('请先启用片段与效果。');
  if (timeline.tracks.find((track) => track.id === clip.track)?.hidden) throw Error('请先显示画面轨。');
  const end = clip.start + clip.duration;
  if (
    timeline.clips.some(
      (item) =>
        item !== clip &&
        item.track === clip.track &&
        item.start < end &&
        item.start + item.duration > clip.start
    )
  )
    throw Error('片头或片尾已有转场，请先恢复切点。');
  if (clip.effects?.speedRamp || (clip.effects?.ramp && clip.effects.ramp !== 'normal'))
    throw Error('请先取消片内曲线变速。');
  const { fps } = timeline;
  const first = timeMap.toOutput(clip.start / fps);
  const last = timeMap.toOutput(end / fps);
  const fade_in = Math.round(timeMap.toSource(first + seconds) * fps - clip.start + 1e-7);
  const fade_out = Math.round(end - timeMap.toSource(last - seconds) * fps + 1e-7);
  if (last - first + 1e-7 < seconds * 2 || fade_in < 1 || fade_out < 1)
    throw Error('片段时长不足，请缩短淡变。');
  const next = { ...clip, fade_in, fade_out };
  checkClip(timeline, assets, next);
  return { fade_in, fade_out };
}

export { readFavorites, updateFavorite } from './favorites.ts';
