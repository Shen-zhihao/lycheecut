// 从后向前复用单次波纹计划，所有切点通过后才返回一次可确认的工程变更。
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { TimelineClip } from '@/domain/timeline';
import { planRipple, type RippleMode } from '@/pages/smartEdit/lib/timelineInteraction';
import { checkClip, currentTimeline, editableTrack, selectedClips, type ClipProject } from './selection.ts';

type RippleResult = {
  timeline: MultitrackTimeline;
  editing: ClipProject['editing'];
  count: number;
  frames: number;
};

function batchRipple(app: ClipProject, targets: TimelineClip[], mode: RippleMode): RippleResult {
  const original = currentTimeline(app);
  let timeline = original;
  let editing = app.editing;
  let frames = 0;
  for (let index = targets.length - 1; index >= 0; index--) {
    const plan = planRipple(timeline, editing, app.assets, targets[index].id, mode);
    timeline = plan.timeline;
    editing = plan.editing;
    frames += plan.end - plan.start;
  }

  // 主轨还可能带动别的轨道。只复核实际移动的片段，锁定或横跨切点的保留轨不参与。
  for (const clip of timeline.clips) {
    if (!original.clips.includes(clip)) checkClip(timeline, app.assets, clip);
  }
  return { timeline, editing, count: targets.length, frames };
}

export function closeAllGaps(app: ClipProject, trackId: string): RippleResult {
  const timeline = currentTimeline(app);
  editableTrack(timeline, trackId);
  const lane = timeline.clips
    .filter((clip) => clip.track === trackId)
    .sort((left, right) => left.start - right.start);
  const targets: TimelineClip[] = [];
  let end = 0;
  for (const clip of lane) {
    checkClip(timeline, app.assets, clip);
    if (clip.start > end) targets.push(clip);
    end = Math.max(end, clip.start + clip.duration);
  }
  if (!targets.length) throw Error('本轨没有可闭合的间隙。');
  return batchRipple(app, targets, 'gap');
}

export function rippleDeleteClips(app: ClipProject, ids: string[]): RippleResult {
  const { clips } = selectedClips(app, ids);
  if (clips.some((clip) => clip.track !== clips[0].track)) throw Error('波纹删除请只选择同一轨道的片段。');
  return batchRipple(app, clips, 'delete');
}
