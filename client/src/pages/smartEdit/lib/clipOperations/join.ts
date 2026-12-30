// 只移除不改变源时码、效果进度和外侧淡变的切点。
import type { MultitrackTimeline } from '@/domain/multitrack';
import { trimSubjectMask, validateSubjectMask, type ClipEffects, type TimelineClip } from '@/domain/timeline';
import { cleanMembership } from '@/pages/smartEdit/lib/clipCollections';
import { mergeEffects } from '@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups';
import { checkClip, selectedClips, type ClipProject } from './selection.ts';

function compatibleEffects(left: TimelineClip, right: TimelineClip) {
  const before = left.effects ?? {};
  const after = right.effects ?? {};
  if (left.fade_out || right.fade_in || before.audioOut || after.audioIn || after.transition) return false;
  // 局部曲线和定格按片段重算。分割则为连续运动记下了原长度与各自的偏移。
  if (before.freeze !== undefined || before.speedRamp || (before.ramp && before.ramp !== 'normal'))
    return false;
  const moving = before.motion && before.motion !== 'still';
  if (moving && (!before.motionLength || (before.motionOffset ?? 0) + left.duration !== after.motionOffset))
    return false;
  if (before.keyframes || after.keyframes) {
    if ((before.keyframeOffset ?? 0) + left.duration !== (after.keyframeOffset ?? 0)) return false;
    if (JSON.stringify(before.keyframes) !== JSON.stringify(after.keyframes)) return false;
  }
  const keys = Object.keys({ ...before, ...after }) as (keyof ClipEffects)[];
  return keys.every((key) => {
    if (key === 'subjectMask') {
      const a = before.subjectMask,
        b = after.subjectMask;
      return (
        !!a &&
        !!b &&
        a.width === b.width &&
        a.height === b.height &&
        a.mode === b.mode &&
        a.feather === b.feather &&
        a.inverted === b.inverted
      );
    }
    if (key === 'keyframes' || key === 'keyframeOffset') return true;
    if (key === 'audioIn' || key === 'audioOut' || key === 'transition' || (key === 'motionOffset' && moving))
      return true;
    if (before[key] === after[key]) return true;
    if (key !== 'lut' || !before.lut || !after.lut) return false;
    const lut = after.lut;
    return (
      before.lut.name === lut.name &&
      before.lut.size === lut.size &&
      before.lut.values.length === lut.values.length &&
      before.lut.values.every((value, index) => value === lut.values[index])
    );
  });
}

export function joinClips(app: ClipProject, ids: string[]): MultitrackTimeline {
  const { timeline, clips, assetIds } = selectedClips(app, ids);
  if (clips.length < 2) throw Error('请至少选择两个连续片段。');
  const first = clips[0];
  const last = clips[clips.length - 1];
  const reverse = first.effects?.reverse && !first.effects.disabled;
  for (let index = 1; index < clips.length; index++) {
    const left = clips[index - 1];
    const right = clips[index];
    if (
      left.compoundId !== right.compoundId ||
      left.groupId !== right.groupId ||
      left.splitLinked ||
      right.splitLinked
    )
      throw Error('合并前请先让两段具有相同的组合和联动状态。');
    if (left.stem !== right.stem || left.stemPair !== right.stemPair)
      throw Error('不同声部不能直接合并剪点。');
    const leftMedia = left.sourceDuration ?? left.duration;
    const rightMedia = right.sourceDuration ?? right.duration;
    if (
      leftMedia * right.duration !== rightMedia * left.duration ||
      (left.keepPitch ?? true) !== (right.keepPitch ?? true)
    )
      throw Error('仅能合并变速倍率和音调策略相同的连续片段。');
    const continuous = reverse ? right.in + rightMedia === left.in : left.in + leftMedia === right.in;
    if (
      left.track !== right.track ||
      assetIds[left.asset] !== assetIds[right.asset] ||
      left.start + left.duration !== right.start ||
      !continuous
    )
      throw Error('只能合并同轨、同源且时间线和素材时码都连续的片段。');
    if (
      left.detachedFrom !== right.detachedFrom ||
      Boolean(left.audioDetached) !== Boolean(right.audioDetached) ||
      timeline.clips.some((clip) => clip.detachedFrom === right.id)
    )
      throw Error('合并会改变分离原声的对应关系，请先重新链接。');
    if (
      left.volume_db !== right.volume_db ||
      Boolean(left.audioMuted) !== Boolean(right.audioMuted) ||
      Boolean(left.disabled) !== Boolean(right.disabled) ||
      !compatibleEffects(left, right)
    )
      throw Error('片段状态、淡变或效果不兼容，无法无损合并。');
  }

  const joined = {
    ...first,
    in: reverse ? last.in : first.in,
    duration: last.start + last.duration - first.start,
    fade_out: last.fade_out,
    ...(first.sourceDuration !== undefined && {
      sourceDuration: clips.reduce((sum, c) => sum + (c.sourceDuration ?? c.duration), 0),
    }),
  };
  const effects = mergeEffects(first.effects, { audioOut: last.effects?.audioOut });
  if (effects?.subjectMask) {
    const sourceOrder = reverse ? [...clips].reverse() : clips;
    const frames = sourceOrder.flatMap((clip) => {
      const mask = clip.effects?.subjectMask;
      if (!mask) throw Error('请先统一各段主体遮罩。');
      return trimSubjectMask(mask, clip.in, clip.sourceDuration ?? clip.duration).frames;
    });
    effects.subjectMask = validateSubjectMask(
      { ...effects.subjectMask, start: joined.in, frames },
      joined,
      timeline.fps
    );
  }
  if (effects) joined.effects = effects;
  else delete joined.effects;
  const next = {
    ...timeline,
    clips: cleanMembership(
      timeline.clips.flatMap((clip) => (clip === first ? joined : clips.includes(clip) ? [] : clip))
    ),
  };
  checkClip(next, app.assets, joined);
  return next;
}
