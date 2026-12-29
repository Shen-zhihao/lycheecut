// 按右击行和剪辑点确定作用对象，写入始终经过多轨编辑器。
import type { ClipEffects, FadeCurve, TimelineClip } from '@/domain/timeline';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import {
  transitionPatch,
  transitionRange,
  type TransitionMode,
} from '@/pages/smartEdit/components/MultitrackProperties/lib/clipTiming';
import { mergeEffects } from '@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { ClipPart } from '@/pages/smartEdit/lib/contextTarget';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { clipProblem, incomingOverlap } from '@/pages/smartEdit/lib/timelineInteraction';

export interface EditPointTarget {
  app: EditorController;
  editing: MultitrackEditing;
  clip: TimelineClip;
  part: ClipPart;
  audio: boolean;
  linked: boolean;
  locked: boolean;
}

function pointProblem(target: EditPointTarget, clip: TimelineClip) {
  const { app, editing, locked, audio, linked, part } = target;
  const { t } = editing;
  if (locked || editing.draft || editing.ripple) return '当前工程暂不可编辑。';
  if (!app.timelineActive || app.timeline !== t || !t.clips.includes(clip))
    return '剪辑点已变化，请重新选择。';
  const track = t.tracks.find((item) => item.id === clip.track);
  if (!track || track.kind !== (audio && !linked ? 'audio' : 'video') || (linked && !audio))
    return '轨道已变化，请重新选择。';
  if (track.locked) return '轨道已锁定，请先解锁。';
  if (clip.disabled) return '请先启用片段。';
  if (clip.effects?.disabled && part !== 'gain') return '请先在属性中启用片段效果。';
  const asset = app.assets[clip.asset];
  if (!availableMedia(asset)) return '请先重新关联素材。';
  if (asset.kind !== 'image' && clip.in + (clip.sourceDuration ?? clip.duration) > sourceFrames(asset, t.fps))
    return '片段超出素材时长，请先检查素材和裁剪范围。';
  if (linked && (clip.audioDetached || asset.kind !== 'video' || !asset.has_audio))
    return '联动原声已不可用。';
  if (
    audio &&
    !linked &&
    asset.kind !== 'audio' &&
    !(clip.detachedFrom && asset.kind === 'video' && asset.has_audio)
  )
    return '请检查音频素材。';
  if (!audio && (asset.kind === 'audio' || part === 'gain')) return '请选择对应的画面或声音行。';
  return '';
}

function unavailable(problem: string, join?: readonly [string, string]) {
  return { kind: 'unavailable', problem, join } as const;
}

export function editPoint(target: EditPointTarget, mode: TransitionMode = 'extend') {
  const { app, editing, clip, audio, linked, part } = target;
  const { t } = editing;
  const problem = pointProblem(target, clip);
  if (problem) return unavailable(problem);

  function update(source: TimelineClip, changes: Partial<TimelineClip>) {
    const issue =
      pointProblem(target, source) ||
      clipProblem(t, source, { ...source, ...changes }, app.assets[source.asset]);
    if (issue) return issue;
    editing.patch(source.id, changes);
    return '';
  }
  if (part === 'gain') {
    return {
      kind: 'gain',
      value: clip.volume_db,
      min: -60,
      max: 12,
      apply: (volume_db: number) => update(clip, { volume_db }),
    } as const;
  }

  const lane = t.clips.filter((item) => item.track === clip.track).sort((a, b) => a.start - b.start);
  const index = lane.indexOf(clip);
  const following = lane[index + 1];
  const head = part !== 'out' && part !== 'fadeOut';
  const overlap = incomingOverlap(t, clip);
  if (part === 'transition' && !overlap) return unavailable('当前转场已失效，请重新选择剪辑点。');

  // 联动原声的切点也只是声音手柄，绝不能进入移动片段或合并分割点的分支。
  if (linked || part === 'fadeIn' || part === 'fadeOut') {
    const effects = clip.effects;
    const outgoing = following ? clip.start + clip.duration - following.start : 0;
    const audioIn = effects?.audioIn ?? clip.fade_in;
    const inheritedOut = Math.max(clip.fade_out, outgoing);
    const audioOut = effects?.audioOut ?? inheritedOut;
    const key = head ? 'audioIn' : 'audioOut';
    const fixed = !audio && head && overlap;
    // 普通独立音频的淡入归零必须清掉片段本身的淡入，才能继续建立交叉淡化。
    const separate = audio && (linked || effects?.[key] !== undefined || (head ? overlap : outgoing > 0));
    const change = (changes: ClipEffects) => update(clip, { effects: mergeEffects(effects, changes) });
    const visualMax = clip.duration - (head ? clip.fade_out : clip.fade_in);
    const audioMax = clip.duration - (head ? audioOut : audioIn);
    const max = separate
      ? audioMax
      : effects?.[key] === undefined
        ? Math.min(visualMax, audioMax)
        : visualMax;
    return {
      kind: 'fade',
      head,
      fixed,
      independent: audio && effects?.[key] !== undefined,
      curve: (audio ? effects?.audioCurve : effects?.curve) ?? 'linear',
      value: audio ? (head ? audioIn : audioOut) : head ? clip.fade_in : clip.fade_out,
      min: 0,
      max,
      apply(frames: number) {
        if (fixed) return '画面淡入由转场控制，请在转场上调整。';
        if (!Number.isSafeInteger(frames) || frames < 0 || frames > max) return '淡变时长超出片段可用范围。';
        return separate
          ? change({ [key]: frames })
          : update(clip, { [head ? 'fade_in' : 'fade_out']: frames });
      },
      follow: () =>
        (head ? clip.fade_in : inheritedOut) > audioMax
          ? '请先缩短另一端的声音淡变。'
          : change({ [key]: undefined }),
      changeCurve: (curve: FadeCurve) =>
        change({ [audio ? 'audioCurve' : 'curve']: curve === 'linear' ? undefined : curve }),
    } as const;
  }

  // 左段出点与右段入点共用同一个右段的转场，不能使用当前选区推断目标。
  const left = head ? lane[index - 1] : clip;
  const right = head ? clip : following;
  if (!left || !right) return unavailable('这一侧没有同轨相邻片段。');
  const neighborProblem = pointProblem(target, head ? left : right);
  if (neighborProblem) return unavailable(neighborProblem);
  const join = left.start + left.duration === right.start ? ([left.id, right.id] as const) : undefined;
  const range = transitionRange(t, right, app.timeMap, app.assets[right.asset], mode);
  if (range.cut === undefined) return unavailable(range.problem, join);
  const min = Math.max(1, range.minimum);
  const leftFrames = audio
    ? Math.min(range.left, left.duration - (left.effects?.audioIn ?? left.fade_in))
    : range.left;
  const max = Math.min(leftFrames, range.maximum);
  const current = audio ? 'dissolve' : (right.effects?.transition ?? 'dissolve');

  function durationProblem(frames: number) {
    if (max < min) return '可用余量不足，请调整切点或重叠方式。';
    if (!Number.isSafeInteger(frames) || frames < min || frames > max)
      return `请输入 ${min}–${max} 的整帧时长。`;
    // 渲染端的独立声音时长优先于重叠帧数。保留手动设置，避免只有重叠却没有交叉淡化。
    if (
      audio &&
      ((left.effects?.audioOut ?? Math.max(left.fade_out, frames)) !== frames ||
        (right.effects?.audioIn ?? frames) !== frames)
    )
      return '请先调整前段淡出和后段淡入，或恢复跟随片段。';
    return '';
  }

  return {
    kind: 'transition',
    join,
    range,
    leftFrames,
    current,
    min,
    max,
    value: range.overlap || Math.min(max, range.initial),
    durationProblem,
    apply(frames: number, transition?: ClipEffects['transition']) {
      const issue = pointProblem(target, left) || (frames === 0 ? '' : durationProblem(frames));
      if (issue) return issue;
      if (audio && transition && transition !== 'dissolve') return '请选择音频交叉淡化。';
      let patch: ReturnType<typeof transitionPatch>;
      try {
        patch = transitionPatch(range, frames, transition);
      } catch (reason) {
        return reason instanceof Error ? reason.message : '无法调整转场，请检查切点余量。';
      }
      return update(right, { ...patch.timing, effects: mergeEffects(right.effects, patch.effects) });
    },
  } as const;
}
