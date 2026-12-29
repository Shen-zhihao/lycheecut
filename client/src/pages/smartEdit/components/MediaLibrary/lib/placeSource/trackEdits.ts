// 插入和覆盖先计算旧片段的变化，再核对转场和跨轨关联，最后生成保留片段。
import type { FrameRange, MultitrackTimeline } from '@/domain/multitrack';
import { linkedClipGroups, splitClip, type TimelineClip, type TimelineTrack } from '@/domain/timeline';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { validClipOverlaps } from '@/pages/smartEdit/lib/timelineInteraction/runtime.ts';

export type OverwriteConflict = FrameRange & { clipId: string; trackId: string };
type ClipChange = { kind: 'shift' | 'remove' } | { kind: 'cut'; keep: FrameRange[] };

export const clipEnd = (clip: TimelineClip) => clip.start + clip.duration;
export const intersects = (clip: TimelineClip, start: number, end: number) =>
  clip.start < end && start < clipEnd(clip);

function checkRelations(timeline: MultitrackTimeline, changes: Map<string, ClipChange>) {
  const relationError = '这次编辑会拆开编组、复合片段、分离声部或关联音画，请调整剪点、轨道或解除关联。';
  const groups = new Map<string, ClipChange['kind'] | undefined>();
  const audioByVideo = new Map<string, TimelineClip[]>();
  const byId = new Map(timeline.clips.map((clip) => [clip.id, clip]));
  for (const clip of timeline.clips) {
    const kind = changes.get(clip.id)?.kind;
    for (const key of [
      clip.groupId && 'group:' + clip.groupId,
      clip.compoundId && 'compound:' + clip.compoundId,
      clip.stemPair && 'stem:' + clip.stemPair,
    ]) {
      if (!key) continue;
      if (kind === 'cut' || (groups.has(key) && groups.get(key) !== kind)) throw Error(relationError);
      groups.set(key, kind);
    }
    if (!clip.detachedFrom) continue;
    if (!byId.has(clip.detachedFrom)) {
      if (clip.splitLinked && (kind === 'shift' || kind === 'cut')) throw Error(relationError);
      continue;
    }
    const sounds = audioByVideo.get(clip.detachedFrom);
    if (sounds) sounds.push(clip);
    else audioByVideo.set(clip.detachedFrom, [clip]);
  }

  const partitionedAudio = new Map<string, string>();
  for (const [videoId, sounds] of audioByVideo) {
    const change = changes.get(videoId);
    if (sounds.some((sound) => changes.get(sound.id)?.kind !== change?.kind)) throw Error(relationError);
    if (change?.kind !== 'cut') continue;
    const picture = byId.get(videoId)!;
    const [sound] = sounds;
    // 只有一对同素材、同起止的联动音画可一一对应切开。J/L 错位和多声部只能整体处理。
    if (
      sounds.length !== 1 ||
      !sound.splitLinked ||
      !picture.audioDetached ||
      picture.asset !== sound.asset ||
      picture.start !== sound.start ||
      picture.duration !== sound.duration ||
      picture.in !== sound.in ||
      (picture.sourceDuration ?? picture.duration) !== (sound.sourceDuration ?? sound.duration) ||
      Boolean(picture.effects?.reverse && !picture.effects.disabled) !==
        Boolean(sound.effects?.reverse && !sound.effects.disabled)
    )
      throw Error(relationError);
    partitionedAudio.set(sound.id, videoId);
  }
  return partitionedAudio;
}

function keepRange(
  timeline: MultitrackTimeline,
  neighbors: TimelineClip[],
  clip: TimelineClip,
  { start, end }: FrameRange,
  image: boolean
) {
  const keepLeft = start === clip.start;
  const frame = keepLeft ? end : start;
  const offset = frame - clip.start;
  const effects = clip.effects;
  if (effects && !effects.disabled) {
    if (effects.freeze !== undefined || effects.speedRamp || (effects.ramp && effects.ramp !== 'normal'))
      throw Error('剪点会改变片内曲线变速或定格，请先调整效果。');
  }
  if (!Number.isSafeInteger(((clip.sourceDuration ?? clip.duration) * offset) / clip.duration))
    throw Error('剪点未落在完整素材帧上，请调整时码。');
  if (offset < clip.fade_in || clip.duration - offset < clip.fade_out)
    throw Error('剪点位于画面淡变或转场中，请先调整淡变。');

  // 关系已经在整次编辑中校验。局部调用只借用核心的切点约束和片内参数换算。
  const localClip = clip.splitLinked ? { ...clip, splitLinked: false } : clip;
  const split = splitClip({ ...timeline, clips: [localClip, ...neighbors] }, clip.id, frame);
  const part = split.clips[keepLeft ? 0 : 1];
  return {
    ...part,
    ...(image && { in: clip.in }),
    ...(clip.splitLinked && { splitLinked: true }),
  };
}

export function planTrackEdits(
  timeline: MultitrackTimeline,
  assets: EditorController['assets'],
  targets: TimelineTrack[],
  mode: 'insert' | 'overwrite',
  start: number,
  duration: number
) {
  const end = start + duration;
  const targetIds = new Set(targets.map((track) => track.id));
  const laneById = new Map(timeline.tracks.map((track) => [track.id, track]));
  const changes = new Map<string, ClipChange>();
  const conflicts: OverwriteConflict[] = [];
  for (const clip of timeline.clips) {
    const target = targetIds.has(clip.track);
    const lane = laneById.get(clip.track);
    const finish = clipEnd(clip);
    if (mode === 'insert') {
      if ((!target && lane?.syncLocked !== true) || finish <= start) continue;
      if (lane?.locked)
        throw Error('「' + lane.name + '」已启用同步锁且轨道锁定，请先解锁轨道或关闭同步锁。');
      if (clip.start >= start) changes.set(clip.id, { kind: 'shift' });
      else {
        if (!target) throw Error('「' + lane?.name + '」的同步锁轨道有片段跨越剪点，请先分割或关闭同步锁。');
        changes.set(clip.id, {
          kind: 'cut',
          keep: [
            { start: clip.start, end: start },
            { start, end: finish },
          ],
        });
      }
    } else if (target && intersects(clip, start, end)) {
      const overlap = { start: Math.max(start, clip.start), end: Math.min(end, finish) };
      conflicts.push({ clipId: clip.id, trackId: clip.track, ...overlap });
      const keep: FrameRange[] = [];
      if (clip.start < overlap.start) keep.push({ start: clip.start, end: overlap.start });
      if (overlap.end < finish) keep.push({ start: overlap.end, end: finish });
      changes.set(clip.id, keep.length ? { kind: 'cut', keep } : { kind: 'remove' });
    }
  }
  if (mode === 'insert') {
    const groups = linkedClipGroups(timeline.clips);
    let previous = -1;
    while (changes.size !== previous) {
      previous = changes.size;
      for (const members of groups) {
        if (!members.some((clip) => changes.get(clip.id)?.kind === 'shift')) continue;
        for (const clip of members) {
          if (changes.has(clip.id)) continue;
          const lane = laneById.get(clip.track);
          if (clip.start < start || !lane || lane.locked || lane.syncLocked === false)
            throw Error('插入会错开关联片段，请检查联动轨道的锁定状态和剪点。');
          // 扩入关联成员所在轨的完整后段，保持本轨间隙与转场关系。
          for (const other of timeline.clips) {
            if (other.track !== clip.track || clipEnd(other) <= start) continue;
            if (other.start < start) throw Error('关联轨道跨越剪点，请先分割或调整切点。');
            changes.set(other.id, { kind: 'shift' });
          }
        }
      }
    }
  }
  const partitionedAudio = checkRelations(timeline, changes);
  const replacements = new Map<string, TimelineClip[]>();
  for (const clip of timeline.clips) {
    const change = changes.get(clip.id);
    if (!change) continue;
    if (change.kind === 'remove') replacements.set(clip.id, []);
    if (change.kind === 'shift') replacements.set(clip.id, [{ ...clip, start: clip.start + duration }]);
    if (change.kind !== 'cut') continue;
    const asset = assets[clip.asset];
    if (!availableMedia(asset)) throw Error('剪点处素材已离线，请先重新关联。');
    const neighbors = timeline.clips.filter(
      (other) => other !== clip && other.track === clip.track && intersects(other, clip.start, clipEnd(clip))
    );
    const parts = change.keep.map((range, index) => {
      const part = keepRange(timeline, neighbors, clip, range, asset.kind === 'image');
      return {
        ...part,
        id: index === 0 ? clip.id : part.id,
        start: part.start + (mode === 'insert' && part.start >= start ? duration : 0),
      };
    });
    replacements.set(clip.id, parts);
  }
  for (const [audioId, videoId] of partitionedAudio) {
    const pictures = replacements.get(videoId)!;
    const sounds = replacements.get(audioId)!;
    replacements.set(
      audioId,
      sounds.map((clip, index) => ({ ...clip, detachedFrom: pictures[index].id }))
    );
  }
  const clips = timeline.clips.flatMap((clip) => replacements.get(clip.id) ?? [clip]);
  if (!validClipOverlaps(clips)) throw Error('操作会破坏同轨转场，请先调整转场。');
  const main = timeline.tracks.find((track) => track.kind === 'video');
  const affectsProgram = Boolean(
    main &&
    (targetIds.has(main.id) || timeline.clips.some((clip) => clip.track === main.id && changes.has(clip.id)))
  );
  const sliced = [...replacements].flatMap(([id, parts]) => (changes.get(id)?.kind === 'cut' ? parts : []));
  return { clips, conflicts, affectsProgram, sliced };
}
