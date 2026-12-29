// 组合、复合片段与音画联动只维护成员关系，渲染和字幕仍引用原始片段。
import { timelineLimits, type Timeline, type TimelineClip } from '@/domain/timeline';
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { selectionFor, type SelectionMode } from '@/pages/smartEdit/lib/contextTarget';
import { clipProblem } from '@/pages/smartEdit/lib/timelineInteraction';

export type CollectionAction = 'group' | 'ungroup' | 'compound' | 'unpack' | 'rename';
export type Compound = {
  id: string;
  name: string;
  ids: string[];
  start: number;
  end: number;
  tracks: string[];
};

export function compounds(timeline: Timeline) {
  const result = new Map<string, Compound>();
  for (const clip of timeline.clips) {
    const id = clip.compoundId;
    if (!id) continue;
    const entry: Compound = result.get(id) ?? {
      id,
      name: clip.compoundName || '复合片段',
      ids: [],
      start: clip.start,
      end: clip.start,
      tracks: [],
    };
    entry.ids.push(clip.id);
    if (!entry.tracks.includes(clip.track)) entry.tracks.push(clip.track);
    entry.start = Math.min(entry.start, clip.start);
    entry.end = Math.max(entry.end, clip.start + clip.duration);
    result.set(id, entry);
  }
  return [...result.values()].sort((a, b) => a.start - b.start);
}

export function collectionIds(
  clips: readonly TimelineClip[],
  ids: readonly string[],
  opened?: string,
  moving = false
) {
  const chosen = new Set(ids);
  // 不同编组可通过 J/L 剪辑联动，仅移动时扩展到对应的音频或画面。
  let previous = -1;
  while (previous !== chosen.size) {
    previous = chosen.size;
    const groups = new Set<string>(),
      parents = new Set<string>();
    for (const clip of clips) {
      if (!chosen.has(clip.id)) continue;
      if (clip.groupId) groups.add(clip.groupId);
      if (clip.compoundId && clip.compoundId !== opened) parents.add(clip.compoundId);
      if (moving && clip.splitLinked && clip.detachedFrom) chosen.add(clip.detachedFrom);
    }
    for (const clip of clips) {
      if (
        (clip.groupId && groups.has(clip.groupId)) ||
        (clip.compoundId && parents.has(clip.compoundId)) ||
        (moving && clip.splitLinked && clip.detachedFrom && chosen.has(clip.detachedFrom))
      )
        chosen.add(clip.id);
    }
  }
  return [...chosen];
}
export function chooseMembers(
  clips: readonly TimelineClip[],
  selected: readonly string[],
  id: string,
  mode: SelectionMode,
  opened?: string
) {
  if (mode === 'toggle' && selected.includes(id)) {
    const same = new Set(collectionIds(clips, [id], opened));
    return selected.filter((prev) => !same.has(prev));
  }
  return collectionIds(clips, selectionFor(clips, selected, id, mode), opened);
}
export function cleanMembership(clips: TimelineClip[]) {
  const counts = new Map<string, number>();
  const ids = new Set(clips.map((clip) => clip.id));
  for (const clip of clips) {
    if (clip.stemPair) counts.set(clip.stemPair, (counts.get(clip.stemPair) ?? 0) + 1);
    if (clip.groupId) counts.set(clip.groupId, (counts.get(clip.groupId) ?? 0) + 1);
    if (clip.compoundId) counts.set(clip.compoundId, (counts.get(clip.compoundId) ?? 0) + 1);
  }
  return clips.map((clip) => {
    const singleStem = clip.stemPair && counts.get(clip.stemPair) === 1;
    const singleGroup = clip.groupId && counts.get(clip.groupId) === 1;
    const singleParent = clip.compoundId && counts.get(clip.compoundId) === 1;
    const orphan = clip.splitLinked && (!clip.detachedFrom || !ids.has(clip.detachedFrom));
    if (!singleStem && !singleGroup && !singleParent && !orphan) return clip;
    const next = { ...clip };
    if (singleStem) delete next.stemPair;
    if (singleGroup) delete next.groupId;
    if (singleParent) {
      delete next.compoundId;
      delete next.compoundName;
    }
    if (orphan) delete next.splitLinked;
    return next;
  });
}
export function changeCollection(
  timeline: MultitrackTimeline,
  ids: readonly string[],
  action: CollectionAction,
  name = '复合片段'
) {
  const creating = action === 'group' || action === 'compound';
  const parent = action === 'compound' || action === 'unpack' || action === 'rename';
  const field = parent ? 'compoundId' : 'groupId';
  const selected = timeline.clips.filter((clip) => ids.includes(clip.id));
  if (!selected.length || selected.length !== new Set(ids).size) throw Error('请重新选择片段。');
  const current = selected[0][field];
  if (creating) {
    if (selected.length < 2) throw Error('请至少选择两个片段。');
    if (selected.some((clip) => clip[field]))
      throw Error(parent ? '请先拆开已有复合片段。' : '请先取消原有编组。');
    if (action === 'group' && selected.some((clip) => clip.compoundId !== selected[0].compoundId))
      throw Error('不能跨复合片段编组。');
    if (
      action === 'compound' &&
      collectionIds(timeline.clips, ids, undefined, true).length !== selected.length
    )
      throw Error('请同时选择编组和音画联动的全部片段。');
  } else if (!current || selected.some((clip) => clip[field] !== current))
    throw Error('请在同一组片段中操作。');
  const members = creating ? selected : timeline.clips.filter((clip) => clip[field] === current);
  if (members.some((clip) => !timeline.tracks.some((t) => t.id === clip.track && !t.locked)))
    throw Error('请先解锁全部成员所在轨道。');
  const title = name.trim();
  if ((action === 'compound' || action === 'rename') && (!title || title.length > 60))
    throw Error('名称请输入 1 至 60 个字符。');
  const value = creating ? crypto.randomUUID() : current;
  const clips = timeline.clips.map((clip) => {
    if (!members.includes(clip)) return clip;
    const next = { ...clip };
    if (action === 'group') next.groupId = value;
    if (action === 'ungroup') delete next.groupId;
    if (action === 'unpack') {
      delete next.compoundId;
      delete next.compoundName;
    }
    if (action === 'compound' || action === 'rename') {
      next.compoundId = value;
      next.compoundName = title;
    }
    return next;
  });
  return { ...timeline, clips };
}

export function moveSelection(
  app: Pick<EditorController, 'timeline' | 'assets'>,
  ids: readonly string[],
  lead: string,
  delta: number,
  destination?: string,
  opened?: string
): MultitrackTimeline {
  const timeline = app.timeline;
  if (!timeline || !Number.isSafeInteger(delta) || !ids.includes(lead))
    throw Error('请重新选择要移动的片段。');
  const moving = new Set(collectionIds(timeline.clips, ids, opened, true));
  const source = timeline.clips.find((c) => c.id === lead);
  const from = timeline.tracks.find((t) => t.id === source?.track);
  const target = destination ? timeline.tracks.find((t) => t.id === destination) : from;
  if (!from || !target || from.kind !== target.kind) throw Error('请移到同类型的轨道。');
  const siblings = timeline.tracks.filter((t) => t.kind === from.kind);
  const offset = siblings.indexOf(target) - siblings.indexOf(from);
  const changed = timeline.clips.filter((c) => moving.has(c.id));
  if (changed.length !== moving.size) throw Error('关联片段已变化，请重新选择。');
  if (!offset && !delta) return timeline;
  const clips = timeline.clips.map((clip) => {
    if (!moving.has(clip.id)) return clip;
    const index = siblings.findIndex((t) => t.id === clip.track);
    const track = index < 0 ? clip.track : siblings[index + offset]?.id;
    if (!track) throw Error('没有足够的同类轨道，无法整体移动。');
    if (
      clip.start + delta < 0 ||
      clip.start + clip.duration + delta > timelineLimits.projectSeconds * timeline.fps
    )
      throw Error('选区超出时间线范围。');
    return { ...clip, track, start: clip.start + delta };
  });
  const next = { ...timeline, clips };
  for (const [index, clip] of clips.entries()) {
    const previous = timeline.clips[index];
    if (previous === clip) continue;
    const issue = clipProblem(next, previous, clip, app.assets[clip.asset]);
    if (issue) throw Error(issue);
  }
  return next;
}
