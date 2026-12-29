// 多轨编辑统一检查候选锁、轨道锁和叠化，指针拖动仅在松手后提交一次。
import {
  changeCollection,
  chooseMembers,
  collectionIds,
  moveSelection,
  type CollectionAction,
} from '@/pages/smartEdit/lib/clipCollections';
import { type SelectionMode } from '@/pages/smartEdit/lib/contextTarget';
import { duplicateClips, removeClips } from '@/pages/smartEdit/lib/clipOperations';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  emptyTimeline,
  planTrackAppend,
  timelineFrames,
  timelineLimits,
  type TimelineClip,
  type TimelineTrack,
} from '@/domain/timeline';
import type { LocalAsset } from '@/native';
import { appendTrackAsset } from '@/lib/editorMedia';
import {
  adjustClip,
  clipProblem,
  markerAt,
  planRipple,
  setRangePoint,
  snapStart,
  toggleTrack,
  type DragMode,
  type RangePoint,
  type RippleMode,
  type TimelineMarker,
  type TrackSwitch,
} from '@/pages/smartEdit/lib/timelineInteraction';

interface Drag {
  pointer: number;
  x: number;
  y: number;
  px: number;
  height: number;
  clip: TimelineClip;
  ids: Set<string>;
  mode: DragMode;
  map: EditorController['timeMap'];
}

export function useMultitrack(app: EditorController, frame: number, locked: boolean) {
  const t = app.timeline ?? emptyTimeline();
  const [opened, setOpened] = useState<string>();
  const openedCompound = opened && t.clips.some((clip) => clip.compoundId === opened) ? opened : undefined;
  useLayoutEffect(() => setOpened(undefined), [app.timelineBook.activeId, app.editorProject.generation]);
  const [selection, setSelection] = useState<{
    ids: string[];
    lead: string;
    linked: boolean;
    fromMenu: boolean;
  }>({ ids: [], lead: '', linked: false, fromMenu: false });
  const selectedIds = useMemo(() => {
    if (!selection.ids.length) return [];
    const members = new Set(t.clips.map((clip) => clip.id));
    return collectionIds(
      t.clips,
      selection.ids.filter((id) => members.has(id)),
      openedCompound
    );
  }, [t.clips, selection.ids, openedCompound]);
  // 候选预览会重建片段，仍保留原选区 ID 供助手和 MCP 核对。
  const selected = selectedIds.includes(selection.lead)
    ? selection.lead
    : (selectedIds.at(-1) ?? selection.lead);
  function selectIds(ids: string[], lead = ids.at(-1) ?? '', linked = false, fromMenu = false) {
    setSelection({ ids, lead, linked, fromMenu });
  }
  const setSelected = useCallback((id: string) => {
    setSelection({ ids: id ? [id] : [], lead: id, linked: false, fromMenu: false });
  }, []);
  function selectClip(id: string, mode: SelectionMode, linked = false) {
    setError('');
    const ids = chooseMembers(t.clips, selectedIds, id, mode, openedCompound);
    selectIds(ids, ids.includes(id) ? id : ids.at(-1), linked, mode === 'context');
  }
  function openCompound(id?: string) {
    if (locked) return;
    const members = t.clips.filter((c) => c.compoundId === (id ?? openedCompound) && !!c.compoundId);
    setOpened(id);
    selectIds(id ? [] : members.map((c) => c.id), id ? '' : (members[0]?.id ?? ''), false, true);
  }
  function collect(action: CollectionAction, name?: string) {
    if (locked || drag.current) return;
    try {
      const next = changeCollection(t, selectedIds, action, name);
      app.setTimeline(next);
      if (action === 'compound' || action === 'unpack') setOpened(undefined);
      if (action === 'ungroup') selectIds([selected], selected, false, true);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请核对所选片段。');
    }
  }
  const [snap, setSnap] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<{ clip: TimelineClip; mode: DragMode; clips?: TimelineClip[] }>();
  const drag = useRef<Drag | null>(null);
  const [ripple, setRipple] = useState<{
    mode: RippleMode;
    id: string;
    plan: ReturnType<typeof planRipple>;
  }>();
  const clip = t.clips.find((item) => item.id === selected);
  const linkedSelection = !!clip && selection.linked && !clip.audioDetached;
  const trackLocked = Boolean(clip && t.tracks.find((track) => track.id === clip.track)?.locked);

  const cancel = useCallback((pointer?: number) => {
    if (pointer !== undefined && pointer !== drag.current?.pointer) return;
    drag.current = null;
    setDraft(undefined);
  }, []);

  useLayoutEffect(() => {
    cancel();
    setRipple(undefined);
    setError('');
  }, [
    locked,
    app.timeline,
    app.editing,
    app.assets,
    app.timelineBook.activeId,
    app.editorProject.generation,
  ]);

  function patch(id: string, value: Partial<TimelineClip>) {
    if (locked) return;
    const source = t.clips.find((item) => item.id === id);
    if (!source) return;
    const fields = Object.keys(value) as (keyof TimelineClip)[];
    if (fields.every((field) => source[field] === value[field])) return;
    const next = { ...source, ...value };
    if (
      value.start !== undefined &&
      value.start !== source.start &&
      value.duration === undefined &&
      value.in === undefined &&
      value.track === undefined
    ) {
      try {
        app.setTimeline(moveSelection(app, [id], id, value.start - source.start, undefined, openedCompound));
        setError('');
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '无法移动选区。');
      }
      return;
    }
    const problem = clipProblem(t, source, next, app.assets[next.asset]);
    setError(problem);
    if (problem) return;
    const clips = t.clips.map((item) => (item === source ? next : item));
    app.setTimeline({ ...t, clips });
  }

  function add(asset: LocalAsset, timeline = t, assets = app.assets) {
    if (locked) return;
    const { track, start, duration } = planTrackAppend(timeline, asset);
    const binding = appendTrackAsset(assets, asset);
    const c: TimelineClip = {
      id: crypto.randomUUID(),
      asset: binding.slot,
      track: track.id,
      start,
      in: 0,
      duration,
      volume_db: 0,
      fade_in: 0,
      fade_out: 0,
    };
    const nextAssets = binding.assets;
    const nextTimeline = { ...timeline, clips: [...timeline.clips, c] };
    app.setAssets(nextAssets);
    app.setTimeline(nextTimeline);
    setSelected(c.id);
    setError('');
    return { name: track.name, assets: nextAssets, timeline: nextTimeline };
  }

  function down(event: PointerEvent, id: string, mode: DragMode, px: number) {
    if (locked || drag.current || event.button !== 0) return;
    const source = t.clips.find((item) => item.id === id);
    if (!source || t.tracks.find((track) => track.id === source.track)?.locked) return;
    event.stopPropagation();
    const linked =
      typeof Element !== 'undefined' &&
      event.currentTarget instanceof Element &&
      event.currentTarget.closest('.editor-track-row')?.getAttribute('data-linked') === 'true';
    if (linked && (mode === 'left' || mode === 'right')) {
      setError('要单独修剪声音，请右击选择「展开音频 · J/L 剪辑」。');
      return;
    }
    const ids =
      mode === 'move' && selectedIds.includes(id)
        ? selectedIds
        : collectionIds(t.clips, [id], openedCompound);
    const moving = new Set(mode === 'move' ? collectionIds(t.clips, ids, openedCompound, true) : [id]);
    if (
      t.clips.some((c) => moving.has(c.id) && t.tracks.some((track) => track.id === c.track && track.locked))
    ) {
      setError('有成员所在轨道已锁定，无法一起移动。');
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    selectIds(ids, id, linked, ids.length > 1 || !!source.compoundId);
    setError('');
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      px,
      height:
        mode === 'volume'
          ? Math.max(1, event.currentTarget.parentElement?.getBoundingClientRect().height ?? 1)
          : 1,
      clip: source,
      ids: moving,
      mode,
      map: app.timeMap,
    };
  }

  function dragValue(event: PointerEvent, current: Drag) {
    const { clip, mode, map, x, y, px } = current;
    const dx = event.clientX - x;
    const delta = mode === 'volume' ? (event.clientY - y) / current.height : dx / px;
    if (mode === 'move' && Math.abs(dx) < 3) return clip;
    const next = adjustClip(t, clip, mode, delta, map, app.assets[clip.asset]);
    if (mode === 'move') {
      const moving = t.clips.filter((c) => current.ids.has(c.id));
      const first = Math.min(...moving.map((c) => c.start));
      const last = Math.max(...moving.map((c) => c.start + c.duration));
      const offset = clip.start - first;
      let start = Math.max(
        0,
        Math.min(timelineLimits.projectSeconds * t.fps - (last - first), next.start - offset)
      );
      if (snap) {
        const rest =
          current.ids.size > 1 ? { ...t, clips: t.clips.filter((c) => !current.ids.has(c.id)) } : t;
        start = snapStart(rest, { ...clip, start: first, duration: last - first }, start, map, frame, px);
      }
      return { ...next, start: start + offset };
    }
    return next;
  }

  function move(event: PointerEvent) {
    const current = drag.current;
    if (!current || locked || event.pointerId !== current.pointer) return;
    const clip = dragValue(event, current);
    if (current.mode === 'move' && current.ids.size > 1) {
      const delta = clip.start - current.clip.start;
      const clips = t.clips.map((c) =>
        current.ids.has(c.id) ? { ...c, start: Math.max(0, c.start + delta) } : c
      );
      setDraft({ clip, mode: current.mode, clips });
    } else setDraft({ clip, mode: current.mode });
  }

  function translate(ids: string[], lead: string, delta: number, destination?: string) {
    if (locked || !lead || !ids.length) return;
    try {
      const next = moveSelection(app, ids, lead, delta, destination, openedCompound);
      if (next !== t) app.setTimeline(next);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请核对落点和可用轨道。');
    }
  }
  function up(event: PointerEvent) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    cancel();
    if (locked) return;
    const next = dragValue(event, current);
    if (current.mode === 'move') {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 3) return;
      const destination = event.currentTarget.ownerDocument
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>('[data-track]')?.dataset.track;
      const target =
        destination && t.tracks.some((track) => track.id === destination) ? destination : undefined;
      translate([...current.ids], current.clip.id, next.start - current.clip.start, target);
    } else if (next !== current.clip) patch(current.clip.id, next);
  }

  function updateTrack(
    id: string,
    changes: Partial<
      Pick<TimelineTrack, 'name' | 'height' | 'color' | 'gainDb' | 'duckUnder' | 'duckDb' | 'syncLocked'>
    >
  ) {
    const row = t.tracks.find((item) => item.id === id);
    if (locked || !row || row.locked) return;
    if (
      changes.duckUnder &&
      (!t.tracks.some((item) => item.id === changes.duckUnder) || changes.duckUnder === id)
    )
      return;
    app.setTimeline({
      ...t,
      tracks: t.tracks.map((item) => (item === row ? { ...item, ...changes } : item)),
    });
  }
  function addTrack(kind: 'audio' | 'video', relativeTo?: string, placement?: 'above' | 'below') {
    if (locked || t.tracks.length >= timelineLimits.tracks) return;
    const tracks = [...t.tracks];
    const sameKind = tracks.filter((track) => track.kind === kind);
    const uppermost = sameKind.at(-1);
    // 新轨紧邻同类轨道，保留手动排序和原来的默认素材落点。
    const reference = tracks.findIndex((track) => track.id === relativeTo);
    if (relativeTo && reference < 0) return;
    const index =
      reference >= 0
        ? reference + (placement === 'below' ? 0 : 1)
        : uppermost
          ? tracks.indexOf(uppermost) + 1
          : kind === 'video'
            ? tracks.length
            : 0;
    tracks.splice(index, 0, {
      id: crypto.randomUUID(),
      name: `${kind === 'video' ? '视频' : '音频'} ${sameKind.length + 1}`,
      kind,
      muted: false,
      hidden: false,
    });
    app.setTimeline({ ...t, tracks });
  }

  function toggle(id: string, field: TrackSwitch) {
    if (locked) return;
    const next = toggleTrack(t, id, field);
    if (next !== t) app.setTimeline(next);
  }

  function reorder(id: string, direction: number) {
    if (locked) return;
    const tracks = [...t.tracks];
    const from = tracks.findIndex((item) => item.id === id);
    const to = from + direction;
    if (!tracks[from] || !tracks[to] || from === to || tracks[from].locked || tracks[to].locked) return;
    [tracks[from], tracks[to]] = [tracks[to], tracks[from]];
    app.setTimeline({ ...t, tracks });
  }

  function removeTrack(id: string) {
    if (
      locked ||
      t.tracks.length < 2 ||
      !t.tracks.some((item) => item.id === id && !item.locked) ||
      t.clips.some((item) => item.track === id)
    )
      return;
    app.setTimeline({
      ...t,
      tracks: t.tracks
        .filter((track) => track.id !== id)
        .map((track) =>
          track.duckUnder === id ? { ...track, duckUnder: undefined, duckDb: undefined } : track
        ),
    });
  }

  function remove(id = selected) {
    if (locked || !id) return;
    if (linkedSelection) {
      setError('原声与画面联动。请右击原声选择静音、分离，或明确选择音画一起编辑。');
      return;
    }
    try {
      app.setTimeline(removeClips(app, selectedIds.includes(id) ? selectedIds : [id]));
      setSelected('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '所选片段暂时无法移除。');
    }
  }

  function duplicate(id = selected) {
    if (locked || linkedSelection || !id) return;
    try {
      const result = duplicateClips(app, selectedIds.includes(id) ? selectedIds : [id]);
      app.setTimeline(result.timeline);
      selectIds(result.ids);
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : '无法复制所选片段。');
    }
  }

  function requestRipple(mode: RippleMode, id = selected, allowLinked = false, at = frame) {
    if (locked || drag.current) return;
    try {
      if (linkedSelection && !allowLinked && mode !== 'gap')
        throw Error('请从视频片段选择波纹删除，画面和原声会一起移除。');
      const plan = planRipple(t, app.editing, app.assets, id, mode, at);
      setError('');
      setRipple({ mode, id, plan });
    } catch (reason) {
      setRipple(undefined);
      setError(reason instanceof Error ? reason.message : '请核对片段和字幕的时间。');
    }
  }

  function confirmRipple() {
    if (locked || !ripple) return;
    const { plan, mode, id } = ripple;
    app.setTimeline(plan.timeline);
    if (plan.editing !== app.editing) app.setEditing(plan.editing);
    setSelected(mode === 'delete' ? '' : id);
    setRipple(undefined);
  }

  const total = useMemo(() => timelineFrames(t), [t.clips, t.graphics]);
  function mark(at = frame) {
    if (locked || !total || drag.current) return;
    const marker = markerAt(t, Math.max(0, Math.min(total - 1, at)));
    if (t.markers?.includes(marker)) return marker;
    const markers = [...(t.markers ?? []), marker].sort((a, b) => a.frame - b.frame);
    app.setTimeline({ ...t, markers });
    return marker;
  }

  function editMarker(id: string, change?: Pick<TimelineMarker, 'label' | 'color'>) {
    if (locked || !t.markers?.some((item) => item.id === id)) return;
    const markers = t.markers.flatMap((item) =>
      item.id !== id ? item : change ? { ...item, ...change } : []
    );
    app.setTimeline({ ...t, markers });
  }

  function range(point: RangePoint, at = frame) {
    if (locked || drag.current || (!total && point !== 'clear')) return;
    app.setTimeline(setRangePoint(t, point, Math.max(0, Math.min(total - 1, at))));
  }

  return {
    frame,
    t,
    clip,
    selected,
    selectedIds,
    openedCompound,
    openCompound,
    collect,
    nudge: (frames: number) => translate(selectedIds, selected, frames),
    linkedSelection,
    fromMenu: selection.fromMenu,
    selectClip,
    selectIds,
    setSelected,
    trackLocked,
    snap,
    setSnap,
    error,
    patch,
    add,
    down,
    move,
    up,
    cancel,
    draft,
    updateTrack,
    addTrack,
    removeTrack,
    toggle,
    reorder,
    duplicate,
    remove,
    ripple,
    requestRipple,
    confirmRipple,
    cancelRipple: () => setRipple(undefined),
    mark,
    editMarker,
    range,
  };
}
export type MultitrackEditing = ReturnType<typeof useMultitrack>;
