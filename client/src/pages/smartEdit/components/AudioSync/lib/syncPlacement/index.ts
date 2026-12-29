// 按时间线源帧筛选参考录音，确认时重新检查工程、素材、关联和目标轨空位。
import type { MultitrackTimeline } from '@/domain/multitrack';
import { timelineLimits, type TimelineClip } from '@/domain/timeline';
import type { WaveformMatch } from '@/pages/smartEdit/lib/audioWorkbench';
import { checkClip } from '@/pages/smartEdit/lib/clipOperations/selection.ts';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

type SyncProject = Pick<
  EditorController,
  'timeline' | 'timelineActive' | 'timelineBook' | 'editing' | 'assets' | 'editorProject' | 'editorRevision'
>;

export type SyncSource = {
  scope: string;
  reference: TimelineClip;
  references: TimelineClip[];
};

function occupied(timeline: MultitrackTimeline, clip: TimelineClip) {
  return timeline.clips.some(
    (item) =>
      item.id !== clip.id &&
      item.track === clip.track &&
      item.start < clip.start + clip.duration &&
      clip.start < item.start + item.duration
  );
}

export function syncSources(
  app: SyncProject,
  clip: TimelineClip,
  locked: boolean,
  referenceId: string
): SyncSource | string {
  const { timeline, assets } = app;
  if (locked || !app.timelineActive || !timeline || !timeline.clips.includes(clip))
    return '当前片段不可编辑，请重新选择。';
  if (!timeline.tracks.some((track) => track.id === clip.track && track.kind === 'audio'))
    return '请选中独立音频片段。';
  if (app.editing.automation.points.some((point) => point.speed !== 1))
    return '请先恢复时间线原速，再按波形同步。';
  if (occupied(timeline, clip)) return '移动会拆开原有交叉淡化，请先移除转场。';

  const problem = (item: TimelineClip) => {
    if (item.disabled || item.audioDetached || item.stem || item.stemPair)
      return '请使用已启用且未分轨的原始录音。';
    if (item.groupId || item.compoundId || item.splitLinked)
      return '请先取消编组、拆开复合片段或解除音画移动联动。';
    const effects = item.effects?.disabled ? undefined : item.effects;
    if (
      (item.sourceDuration ?? item.duration) !== item.duration ||
      effects?.reverse ||
      effects?.speedRamp ||
      (effects?.ramp && effects.ramp !== 'normal')
    )
      return '请先取消片段变速或倒放。';
    if (item.duration < timeline.fps) return '选段不足 1 秒，请保留更长的共同录音。';
    try {
      const asset = checkClip(timeline, assets, item);
      if (asset.kind === 'image' || (asset.kind === 'video' && !asset.has_audio)) return '素材没有可用原声。';
    } catch (reason) {
      return reason instanceof Error ? reason.message : '请检查素材和片段范围。';
    }
    return '';
  };

  const issue = problem(clip);
  if (issue) return issue;
  const video = (item: TimelineClip) => assets[item.asset].kind === 'video' && !item.detachedFrom;
  const references = timeline.clips
    .filter((item) => item.track !== clip.track && !problem(item))
    .sort((left, right) => Number(video(right)) - Number(video(left)) || left.start - right.start);
  const reference = references.find((item) => item.id === referenceId) ?? references[0];
  if (!reference) return '请在其他未锁定轨道上添加至少 1 秒的有声视频或独立音频，并使用原速。';
  const scope = JSON.stringify([
    app.editorProject.workspaceId,
    app.editorProject.generation,
    app.timelineBook.activeId,
    app.editorRevision,
    timeline.fps,
    ...[clip, reference].map((item) => [
      item.id,
      item.track,
      item.asset,
      assets[item.asset].asset_id,
      assets[item.asset].sha256,
      item.start,
      item.in,
      item.duration,
      item.detachedFrom,
    ]),
  ]);
  return { scope, reference, references };
}

export function planSync(
  app: SyncProject,
  target: TimelineClip,
  locked: boolean,
  source: SyncSource,
  match: WaveformMatch
): MultitrackTimeline {
  const timeline = app.timeline;
  const current = syncSources(app, target, locked, source.reference.id);
  if (typeof current === 'string') throw Error(current);
  if (!timeline || current.scope !== source.scope) throw Error('片段或工程已变化，请重新分析。');
  const { reference } = current;
  const { offsetFrames, matchedFrames, confidence } = match;
  const overlap = Math.min(reference.duration, offsetFrames + target.duration) - Math.max(0, offsetFrames);
  if (!(
    confidence >= 0.5 &&
    matchedFrames >= timeline.fps / 2 &&
    matchedFrames <= overlap &&
    overlap >= timeline.fps
  ))
    throw Error('共同录音不足或匹配可信度过低，请换一个参考片段。');
  const start = reference.start + offsetFrames;
  if (start < 0 || start + target.duration > timeline.fps * timelineLimits.projectSeconds)
    throw Error('同步位置超出时间线范围，无法移动。');
  if (start === target.start) return timeline;
  const moved = { ...target, start };
  if (occupied(timeline, moved)) throw Error('同步位置已被本轨其他片段占用，请先腾出空间。');
  const next = { ...timeline, clips: timeline.clips.map((item) => (item === target ? moved : item)) };
  checkClip(next, app.assets, moved);
  return next;
}
