// 剪辑时间轴的轨道、编辑工具、播放控制与缩放操作。
import type { LocalEditIntent } from '@/pages/smartEdit/components/LocalEditAssistant';
import { Button, Icon, IconButton, Input, OptionSelect } from '@/components/ui';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type KeyboardEvent,
} from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';
import { frameTime, type EditorPlayback } from '@/hooks/useEditorPlayback';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import { readScenes } from '@/components/TemplateProperties';
import { templateDuration, templateLanes } from '@/templateTimeline';
import { templateTargets, editTarget, type Parameters, type TemplateTarget } from '@/templateEditing';
import { useBindings } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';
import {
  remapCaptions,
  hasAutomation,
  extendedOutput,
  extendedSource,
  type TimeMap,
} from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import TimelineTimingTool from '@/components/TimelineTimingTool';

import { compounds } from '@/pages/smartEdit/lib/clipCollections';
import AdjustmentLayers from '@/pages/smartEdit/components/AdjustmentLayers';
import GraphicLayers from '@/pages/smartEdit/components/GraphicLayers';
import SequenceLanes from '@/pages/smartEdit/components/SequenceLanes';
import type { SequenceChoice } from '@/pages/smartEdit/components/SequencePanel';
import type { SequenceInstance } from '@/domain/timeline';
import LanguageTracks, {
  type LanguageSelection,
} from '@/pages/smartEdit/components/EditorTimeline/components/LanguageTracks';
import CompoundLane from '@/pages/smartEdit/components/EditorTimeline/components/CompoundLane';
import { useMarquee } from '@/pages/smartEdit/components/EditorTimeline/hooks/useMarquee';
import TimelineContextMenu from '@/pages/smartEdit/components/TimelineContextMenu';
import { contextKey, hitPart, type MenuTarget, type ClipPart } from '@/pages/smartEdit/lib/contextTarget';
import type { TrackItem, TrackRow } from '@/pages/smartEdit/lib/timelineRows';
import TrackHeader from '@/pages/smartEdit/components/TrackHeader';
import TimelineActions from '@/pages/smartEdit/components/TimelineActions';
import TimelineMarkers from '@/pages/smartEdit/components/EditorTimeline/components/TimelineMarkers';
import ClipControls from '@/pages/smartEdit/components/EditorTimeline/components/ClipControls';
import {
  editingRows,
  trackAudible,
  type DragMode,
  type TimelineMarker,
} from '@/pages/smartEdit/lib/timelineInteraction';
import './style.css';

function captionRow(app: EditorController, selected?: string): TrackRow {
  return {
    id: 'captions',
    name: '字幕',
    kind: 'captions',
    readonly: true,
    items: remapCaptions(app.editing.captions, app.identityMap, app.timeMap).map((c) => ({
      id: c.id,
      caption: c.id,
      name: c.text,
      start: c.start,
      end: c.end,
      selected: c.id === selected,
    })),
  };
}
function ClipCurve({
  map,
  start,
  end,
  kind,
  original,
}: {
  map: TimeMap;
  start: number;
  end: number;
  kind: string;
  original?: boolean;
}) {
  const speed = kind === 'video',
    y = (t: number) => {
      const v = map.at(map.toSource(t));
      return speed ? 3 + ((2 - Math.log2(v.speed)) / 4) * 26 : 29 - (original ? v.gain : 1) * 13;
    };
  const color = speed ? 'var(--run)' : 'var(--ok)';
  return (
    <svg
      className="clip-curve"
      viewBox="0 0 1000 32"
      preserveAspectRatio="none"
      role="img"
      aria-label={speed ? '全局速度曲线' : '原片音量曲线'}
    >
      <line x1="0" x2="1000" y1={16} y2="16" />
      <path
        stroke={color}
        d={Array.from(
          { length: 101 },
          (_, i) => `${i ? 'L' : 'M'}${i * 10} ${y(start + ((end - start) * i) / 100)}`
        ).join(' ')}
      />
      {map.points
        .filter((p) => map.toOutput(p.at) >= start && map.toOutput(p.at) <= end)
        .map((p) => (
          <circle
            key={p.at}
            stroke={color}
            cx={((map.toOutput(p.at) - start) / Math.max(0.001, end - start)) * 1000}
            cy={y(map.toOutput(p.at))}
            r="2.8"
          />
        ))}
    </svg>
  );
}
export function templateTracks(app: EditorController, duration: number, selected: number | null): TrackRow[] {
  const p = app.viewParams(),
    scenes = readScenes(p),
    main = app.assets[app.template.manifest.duration.slot || 'main'];
  const rows: TrackRow[] = templateLanes(
    app.template.manifest,
    { ...p, subtitles_enabled: app.subtitles },
    duration
  )
    .filter((row) => !app.editing.captions.length || !/^template_(cues|words)_/.test(row.id))
    .map((row) => ({
      ...row,
      items: row.items.map((item) => ({
        ...item,
        selected: item.scene !== undefined && item.scene === selected,
      })),
    }));
  if (app.editing.captions.length) rows.push(captionRow(app));
  if (main)
    rows.push({
      id: 'main',
      name: '主视频',
      kind: 'video',
      items: [
        {
          id: 'main',
          name: main.name,
          start: 0,
          end: duration,
          asset: main,
          timeMap: app.timeMap,
          originalStart: 0,
          originalAudio: true,
        },
      ],
    });
  const material = scenes.flatMap((s, i) =>
    typeof s.media === 'string'
      ? [
          {
            id: `media_${i}`,
            name: app.assets[s.media]?.name || `${s.media} · 待关联`,
            start: s.start,
            end: s.end,
            scene: i,
            asset: app.assets[s.media],
          },
        ]
      : []
  );
  if (material.length) rows.push({ id: 'material', name: '辅助素材', kind: 'video', items: material });
  if (main?.has_audio)
    rows.push({
      id: 'audio',
      name: '原声',
      kind: 'audio',
      items: [
        {
          id: 'audio',
          name: main.name,
          start: 0,
          end: duration,
          asset: main,
          timeMap: app.timeMap,
          originalStart: 0,
          originalAudio: true,
        },
      ],
    });
  return rows;
}

export default function EditorTimeline({
  app,
  playback,
  transport,
  historyControls,
  cachedRanges = [],
  selectedGraphic,
  sequences,
  onGraphic,
  languageSelection,
  onLanguageCaption,
  visible = true,
  onSplit,
  onProperties,
  onAssistant,
  onReveal,
  onBeat,
  onVoiceover,
  onMixer,
  onRangeExport,
  editing,
  selected,
  select,
  locked,
  visuals,
  targetId,
  selectTarget,
  fitRequest = 0,
  showCurves = false,
  onTimingOpen,
  onCaption,
  selectedCaption,
}: {
  transport?: React.ReactNode;
  historyControls?: React.ReactNode;
  cachedRanges?: readonly { start: number; end: number }[];
  selectedGraphic?: string;
  sequences?: {
    choices: SequenceChoice[];
    locked: boolean;
    onChange: (instances: SequenceInstance[]) => void;
    onSelect: (id: string) => void;
    onEnter: (id: string) => void;
    onExtract: (id: string, name: string) => void;
  };
  onGraphic?: (id: string, frame?: number) => void;
  languageSelection?: LanguageSelection;
  onLanguageCaption?: (selection: LanguageSelection, startSeconds: number) => void;
  visible?: boolean;
  onSplit?: () => void;
  onProperties?: (section?: string) => void;
  onAssistant?: (intent?: LocalEditIntent) => void;
  onReveal?: (slot: string, frame: number) => void;
  onBeat?: (clipId: string) => void;
  onVoiceover?: (id: string) => void;
  onMixer?: (id: string) => void;
  onRangeExport?: () => void;
  showCurves?: boolean;
  onTimingOpen?: () => void;
  onCaption?: (id: string) => void;
  selectedCaption?: string;
  fitRequest?: number;
  app: EditorController;
  playback: EditorPlayback;
  editing: MultitrackEditing;
  selected: number | null;
  select: (value: number | null) => void;
  locked: boolean;
  targetId?: string;
  selectTarget?: (id: string | null, scene?: number) => void;
  visuals?: (
    item: TrackItem,
    kind: TrackRow['kind'],
    visibleStart: number,
    visibleEnd: number,
    px: number
  ) => React.ReactNode;
}) {
  const ownerDocument = useWorkspaceDocument();
  const labelWidth = app.timelineActive ? 148 : 112;
  const [thumbnails, setThumbnails] = useState(true);
  const [activeMarker, setActiveMarker] = useState<string>();
  const scroll = useRef<HTMLDivElement>(null),
    [available, setAvailable] = useState(800),
    [zoom, setZoom] = useState<number | null>(null),
    [left, setLeft] = useState(0);
  const [clipMenu, setClipMenu] = useState<MenuTarget>();
  const [layerRequest, setLayerRequest] = useState<{ frame: number; id: string }>();
  useEffect(() => setLayerRequest(undefined), [app.editorProject.generation, app.timelineBook.activeId]);
  const marquee = useMarquee(editing, app.timelineActive && !locked);
  const visibleSelection = marquee.preview?.ids ?? editing.selectedIds;
  function addAdjustment(frame: number) {
    if (!locked) setLayerRequest({ id: crypto.randomUUID(), frame });
  }
  const [scrubbing, setScrubbing] = useState<number | null>(null),
    pending = useRef<number | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bindings = useBindings();
  const [timingOpen, setTimingOpen] = useState(false);
  const curvesVisible = showCurves || timingOpen || hasAutomation(app.editing.automation);
  useEffect(() => setTimingOpen(false), [app.editorProject.generation, app.template.id, app.timelineActive]);
  useEffect(() => {
    setZoom(null);
    if (scroll.current) scroll.current.scrollLeft = 0;
  }, [fitRequest]);
  const fps = app.timelineActive ? editing.t.fps : app.template.manifest.canvas.fps;
  const duration = app.timelineActive
    ? app.timeMap.duration || 1
    : templateDuration(
        app.template.manifest,
        app.viewParams(),
        playback.state.duration || app.timeMap.duration
      );
  const draft = editing.draft?.clip;
  const displayTimeline = draft
    ? {
        ...editing.t,
        clips: editing.draft?.clips ?? editing.t.clips.map((item) => (item.id === draft.id ? draft : item)),
      }
    : editing.t;
  const draftEnd = draft ? Math.max(...displayTimeline.clips.map((c) => c.start + c.duration)) : 0;
  const displayMap =
    draft && draftEnd > app.timeMap.sourceDuration * fps
      ? { ...app.timeMap, toOutput: (seconds: number) => extendedOutput(app.timeMap, seconds) }
      : app.timeMap;
  const displayDuration = draft ? Math.max(duration, displayMap.toOutput(draftEnd / fps)) : duration;
  const pxSec = zoom ?? Math.max(0.5, available / Math.max(1, duration)),
    width = Math.max(available, displayDuration * pxSec),
    px = pxSec / fps;
  const maxZoom = app.timelineActive ? Math.max(600, available / duration, pxSec) : 600;
  const frame = playback.state.target ?? playback.state.frame;
  const targets = app.timelineActive
    ? []
    : templateTargets(app.template.manifest, app.viewParams(), duration);
  const templateDrag = useRef<{
    x: number;
    target: TemplateTarget;
    params: Parameters;
    mode: 'move' | 'left' | 'right';
    text: string;
  } | null>(null);
  const [dragError, setDragError] = useState('');
  function multiDown(event: React.PointerEvent, id: string, mode: DragMode) {
    event.stopPropagation();
    const clip = editing.t.clips.find((item) => item.id === id);
    if (
      locked ||
      event.button !== 0 ||
      !clip ||
      editing.t.tracks.some((track) => track.id === clip.track && track.locked)
    )
      return;
    if (event.currentTarget.getAttribute('role') === 'slider') {
      event.preventDefault();
      event.currentTarget.closest<HTMLElement>('.editor-track-clip')?.focus({ preventScroll: true });
    }
    playback.command('pause');
    editing.down(event, id, mode, px);
  }
  useEffect(() => {
    const ownerWindow = ownerDocument.defaultView;
    const cancel = () => editing.cancel();
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) cancel();
    };
    ownerWindow?.addEventListener('blur', cancel);
    ownerDocument.addEventListener('keydown', escape);
    return () => {
      ownerWindow?.removeEventListener('blur', cancel);
      ownerDocument.removeEventListener('keydown', escape);
    };
  }, [ownerDocument, editing.cancel]);
  useEffect(() => {
    setClipMenu(undefined);
  }, [app.editorProject.generation, app.timelineBook.activeId, app.timeline, locked, app.editorRevision]);
  useEffect(() => setActiveMarker(undefined), [app.editorProject.generation, app.timelineBook.activeId]);

  useEffect(() => {
    templateDrag.current = null;
    setDragError('');
  }, [app.editorProject.generation, app.template.id, app.template.hash, app.timelineActive]);
  function templateDown(e: React.PointerEvent, target: TemplateTarget, mode: 'move' | 'left' | 'right') {
    if (locked || !target.mode || (mode === 'move' && !['range', 'point'].includes(target.mode))) return;
    e.preventDefault();
    e.stopPropagation();
    playback.command('pause');
    selectTarget?.(target.id, target.scene);
    templateDrag.current = { x: e.clientX, target, params: app.viewParams(), mode, text: app.paramsText };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragError('');
  }
  function templateMove(e: React.PointerEvent) {
    const d = templateDrag.current;
    if (!d || locked) return;
    if (Math.abs(e.clientX - d.x) < 3) return;
    const delta = Math.round(((e.clientX - d.x) / pxSec) * fps) / fps,
      min = d.target.min ?? 0,
      max =
        d.target.max ??
        (app.template.manifest.duration.mode === 'slot' ? duration : app.template.manifest.duration.max_sec),
      step = 1 / fps;
    const { start, end, mode } = d.target;
    let patch: Record<string, number>;
    if (d.mode === 'move') {
      const at = Math.max(min, Math.min(max - (mode === 'point' ? 0 : end - start), start + delta));
      patch = mode === 'point' ? { start: at } : { start: at, end: at + end - start };
    } else if (d.mode === 'left') patch = { start: Math.max(min, Math.min(end - step, start + delta)) };
    else patch = { end: Math.min(max, Math.max(start + step, end + delta)) };
    try {
      app.setViewParams(editTarget(app.template.manifest, d.params, d.target.id, patch, duration));
      setDragError('');
    } catch (error) {
      setDragError((error as Error).message);
    }
  }
  function templateUp() {
    templateDrag.current = null;
  }
  const chapters = app.timelineActive
    ? []
    : readScenes(app.viewParams())
        .map((s, i) => ({ s, i }))
        .filter(({ s }) => s.type === 'chapter');
  const zoomScroll = useRef<number | null>(null);
  function changeZoom(next: number) {
    zoomScroll.current = Math.max(0, (frame / fps) * next - ((frame / fps) * pxSec - left));
    setZoom(next);
  }
  useEffect(() => {
    if (scroll.current && zoomScroll.current !== null) {
      scroll.current.scrollLeft = zoomScroll.current;
      zoomScroll.current = null;
    }
  }, [zoom]);
  // 播放头逐帧更新不重建素材行或复合片段。选中状态在绘制时读取，不改缓存行。
  const { trackRows, bundles, collapsed } = useMemo(() => {
    const bundles = app.timelineActive ? compounds(displayTimeline) : [];
    const collapsed = new Set(
      bundles.filter((bundle) => bundle.id !== editing.openedCompound).flatMap((bundle) => bundle.ids)
    );
    const trackRows = app.timelineActive ? editingRows(displayTimeline, app.assets, displayMap, '') : [];
    if (collapsed.size) {
      for (const row of trackRows) row.items = row.items.filter((item) => !collapsed.has(item.id));
    }
    return { trackRows, bundles, collapsed };
  }, [app.timelineActive, displayTimeline, app.assets, displayMap, editing.openedCompound]);
  const rows = app.timelineActive ? [...trackRows] : templateTracks(app, duration, selected);
  const visibleTracks = rows.filter((row) => row.track && !row.linked).map((row) => row.id);
  if (app.timelineActive && app.editing.captions.length) rows.unshift(captionRow(app, selectedCaption));
  const selectedClips = new Set(visibleSelection);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!visible || !element) return;
    // 从简览展开时先同步读可见宽度，不能用隐藏时的零宽来计算首屏剪辑点。
    const measure = () => {
      if (element.clientWidth > labelWidth) setAvailable(Math.max(100, element.clientWidth - labelWidth));
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    return () => resize.disconnect();
  }, [labelWidth, visible]);
  const markers = app.timelineActive
    ? [...(editing.t.markers ?? [])]
        .sort((a, b) => a.frame - b.frame)
        .map((marker) => {
          const seconds = app.timeMap.toOutput(marker.frame / fps);
          return { marker, x: seconds * pxSec, outputFrame: Math.round(seconds * fps) };
        })
    : [];
  function chooseMarker(marker?: TimelineMarker) {
    setActiveMarker(marker?.id);
    if (!marker || locked) return;
    const seconds = app.timeMap.toOutput(marker.frame / fps);
    if (playback.state.ready) playback.seek(Math.round(seconds * fps));
    const x = seconds * pxSec;
    if (scroll.current && (x < left || x > left + available - 20))
      scroll.current.scrollLeft = Math.max(0, x - available * 0.3);
  }
  const rangeStart =
    editing.t.inFrame === undefined ? undefined : app.timeMap.toOutput(editing.t.inFrame / fps) * pxSec;
  const rangeEnd =
    editing.t.outFrame === undefined ? undefined : app.timeMap.toOutput(editing.t.outFrame / fps) * pxSec;

  const scrubStart = useRef<number | null>(null);
  const scrubTick = useRef<number | null>(null);
  useEffect(() => {
    setScrubbing(null);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      if (scrubTick.current !== null) cancelAnimationFrame(scrubTick.current);
      timer.current = pending.current = scrubStart.current = scrubTick.current = null;
    };
  }, [playback.url, app.timelineBook.activeId, locked]);
  useEffect(() => {
    setZoom(null);
    setLeft(0);
    if (scroll.current) scroll.current.scrollLeft = 0;
  }, [app.editorProject.generation, app.timelineBook.activeId, app.template.id, app.timelineActive]);
  function queue(frame: number, immediate = false) {
    if (app.timelineActive) {
      if (scrubTick.current !== null) cancelAnimationFrame(scrubTick.current);
      scrubTick.current = null;
      if (immediate || scrubbing === null) playback.command(immediate ? 'seek' : 'scrub', frame);
      else
        scrubTick.current = requestAnimationFrame(() => {
          scrubTick.current = null;
          playback.command('scrub', frame);
        });
      return;
    }
    pending.current = frame;
    const send = () => {
      timer.current = null;
      if (pending.current !== null) playback.seek(pending.current);
      pending.current = null;
    };
    if (immediate) {
      if (timer.current) clearTimeout(timer.current);
      send();
    } else if (!timer.current) timer.current = setTimeout(send, 100);
  }
  function seekAt(e: React.PointerEvent) {
    const el = scroll.current!;
    return Math.max(
      0,
      Math.min(
        Math.ceil(duration * fps) - 1,
        Math.round((e.clientX - el.getBoundingClientRect().left + el.scrollLeft - labelWidth) / px)
      )
    );
  }
  function scrubDown(e: React.PointerEvent) {
    if (e.button !== 0 || !playback.state.ready || locked) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubStart.current = playback.state.frame;
    playback.command('pause');
    const f = seekAt(e);
    setScrubbing(f);
    queue(f, !app.timelineActive);
  }
  function scrubMove(e: React.PointerEvent) {
    if (locked || scrubStart.current === null) return;
    const f = seekAt(e);
    if (f !== scrubbing) {
      setScrubbing(f);
      queue(f);
    }
  }
  function scrubUp(e: React.PointerEvent) {
    if (locked || scrubStart.current === null) return;
    queue(
      e.type === 'pointercancel' || e.type === 'lostpointercapture' ? scrubStart.current : seekAt(e),
      true
    );
    scrubStart.current = null;
    setScrubbing(null);
  }
  function openContext(
    event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
    row?: TrackRow,
    item?: TrackItem
  ) {
    const keyboard = 'key' in event;
    if (keyboard && !contextKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (locked || editing.draft || editing.ripple || (!item && !app.timelineActive)) return;
    const el = event.currentTarget;
    const source = event.target instanceof Element ? event.target : el;
    const area = scroll.current?.getBoundingClientRect();
    if (!area) return;
    const rect = (keyboard ? source : el).getBoundingClientRect();
    const kx = Math.min(area.right - 1, Math.max(area.left + labelWidth + 1, rect.left + rect.width / 2));
    const point = keyboard
      ? { x: kx, y: Math.min(area.bottom - 1, Math.max(area.top, rect.top + rect.height / 2)) }
      : { x: event.clientX, y: event.clientY };
    const lane = el.closest('.editor-track-lane') ?? (row ? null : el);
    const originX =
      lane?.getBoundingClientRect().left ?? area.left + labelWidth - (scroll.current?.scrollLeft ?? 0);
    const outputFrame = Math.max(0, Math.round((point.x - originX) / px));
    let part: ClipPart | undefined;
    if (item && !item.caption && app.timelineActive) {
      const linked = !!row?.linked;
      const hit = source.closest('.clip-gain')
        ? 'gain'
        : source.closest('.clip-fade-handle.head')
          ? 'fadeIn'
          : source.closest('.clip-fade-handle.tail')
            ? 'fadeOut'
            : source.closest('.clip-trim.left')
              ? 'in'
              : source.closest('.clip-trim.right')
                ? 'out'
                : undefined;
      const overlap = el.querySelector('.clip-transition')?.getBoundingClientRect().width ?? 0;
      part = keyboard ? hit : hitPart(hit, point.x - rect.left, rect.width, overlap);
      if (hit === 'fadeIn' && overlap && !linked) part = 'transition';
      if (row?.id.startsWith('compound:')) {
        part = undefined;
        const container = bundles.find((bundle) => bundle.id === row.id.slice('compound:'.length));
        if (container) editing.selectIds(container.ids, item.id, false, true);
      } else editing.selectClip(item.id, 'context', linked);
    }
    setClipMenu({
      row,
      item,
      part,
      point,
      outputFrame,
      frame: Math.round(extendedSource(app.timeMap, outputFrame / fps) * fps),
      playhead: editing.frame,
      playheadOutput: frame,
      revision: app.editorRevision,
      tab: app.timelineBook.activeId,
      origin: source.closest<HTMLElement>('[tabindex]') ?? el,
    });
  }
  const step =
    [1 / fps, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * pxSec >= 80) || 600;
  const timelineHint =
    dragError ||
    (scrubbing !== null
      ? `定位 ${frameTime(scrubbing, fps)}`
      : playback.state.target !== null
        ? '正在读取目标帧'
        : app.timelineActive
          ? editing.selectedIds.length > 1
            ? '已选 ' + editing.selectedIds.length + ' 段 · 右键批量编辑'
            : editing.clip && !editing.linkedSelection
              ? 'Q / W · 波纹修剪'
              : ''
          : playback.state.ready
            ? '拖动播放头定位'
            : '打开预览后可定位画面');
  const tickStart = Math.max(0, Math.floor(left / pxSec / step) - 1),
    tickEnd = Math.min(Math.ceil(displayDuration / step), Math.ceil((left + available) / pxSec / step) + 1);
  return (
    <section
      tabIndex={-1}
      style={{ '--timeline-label-width': labelWidth + 'px' } as React.CSSProperties}
      data-markers={!!markers.length || undefined}
      className={app.timelineActive ? 'editor-time-area multitrack-time' : 'editor-time-area'}
      aria-label="剪辑时间轴"
    >
      <div className="editor-time-tools">
        <div className="timeline-edit-tools">
          {historyControls ?? <strong>时间轴</strong>}
          {app.timelineActive && (
            <TimelineActions
              onAdjustment={() => addAdjustment(editing.frame)}
              editing={editing}
              locked={locked}
              onSplit={onSplit}
              playback={playback}
              map={app.timeMap}
              thumbnails={thumbnails}
              onThumbnails={() => setThumbnails((value) => !value)}
              onMarker={chooseMarker}
            />
          )}
          <TimelineTimingTool
            app={app}
            playback={playback}
            locked={locked}
            open={timingOpen}
            setOpen={setTimingOpen}
            onOpen={onTimingOpen}
          />
          {!app.timelineActive && (
            <Button
              className="button small ghost"
              disabled={locked}
              onClick={() => {
                select(null);
                selectTarget?.(null);
              }}
            >
              全局属性
            </Button>
          )}
          {!app.timelineActive && chapters.length > 0 && (
            <OptionSelect
              disabled={locked}
              aria-label="跳转章节"
              value=""
              onChange={(selectedValue) => {
                const chapter = chapters.find((c) => String(c.i) === selectedValue);
                if (!chapter) return;
                select(chapter.i);
                selectTarget?.(`scene_${chapter.i}`, chapter.i);
                if (scroll.current)
                  scroll.current.scrollLeft = Math.max(0, chapter.s.start * pxSec - available * 0.2);
                if (playback.state.ready) playback.seek(Math.round(chapter.s.start * fps));
              }}
            >
              <option value="">跳转章节</option>
              {chapters.map(({ s, i }) => (
                <option key={i} value={i}>
                  {String(s.title || '章节 ' + (i + 1))}
                </option>
              ))}
            </OptionSelect>
          )}
        </div>
        {transport}
        <div className="timeline-zoom">
          {timelineHint && (
            <span className="timeline-hint" role={dragError ? 'status' : undefined} title={timelineHint}>
              {timelineHint}
            </span>
          )}
          <IconButton
            variant="bare"
            label="缩小时间轴"
            icon={<Icon name="min" size={16} />}
            onClick={() => changeZoom(Math.max(0.5, pxSec / 1.6))}
          />
          {app.timelineActive && (
            <Input
              type="range"
              aria-label="时间轴缩放"
              title="时间轴缩放"
              min={-1}
              max={Math.log2(maxZoom)}
              step="any"
              value={Math.log2(pxSec)}
              aria-valuetext={`每秒 ${pxSec.toFixed(1)} 像素`}
              onChange={(event) => changeZoom(2 ** event.currentTarget.valueAsNumber)}
            />
          )}
          <IconButton
            variant="bare"
            label="放大时间轴"
            icon={<Icon name="plus" size={16} />}
            onClick={() => changeZoom(Math.min(maxZoom, pxSec * 1.6))}
          />
          <Button
            className="button small secondary"
            onClick={() => {
              setZoom(null);
              if (scroll.current) scroll.current.scrollLeft = 0;
            }}
          >
            适配
          </Button>
        </div>
      </div>
      {app.timelineActive && editing.error && (
        <div className="timeline-problem" role="status">
          {editing.error}
        </div>
      )}
      <div className="editor-time-scroll" ref={scroll} onScroll={(e) => setLeft(e.currentTarget.scrollLeft)}>
        <div className="editor-tracks" style={{ width: width + labelWidth }} {...marquee.events}>
          {marquee.preview && <div className="timeline-marquee" style={marquee.preview.box} aria-hidden />}
          <div className="editor-ruler">
            {app.timelineActive ? (
              <TimelineMarkers
                key={app.timelineBook.activeId}
                editing={editing}
                locked={locked}
                markers={markers}
                activeId={activeMarker}
                choose={chooseMarker}
              />
            ) : (
              <div className="track-label ruler-label">{fps} fps</div>
            )}
            <div
              className="ruler-scale"
              style={{ '--tick-step': (step * pxSec) / 5 + 'px' } as React.CSSProperties}
              tabIndex={0}
              aria-label="时间标尺"
              onContextMenu={(event) => openContext(event)}
              onKeyDown={(event) => openContext(event)}
              onPointerDown={scrubDown}
              onPointerMove={scrubMove}
              onPointerUp={scrubUp}
              onPointerCancel={scrubUp}
              onLostPointerCapture={scrubUp}
            >
              {Array.from({ length: tickEnd - tickStart + 1 }, (_, i) => i + tickStart).map((i) => (
                <span key={i} style={{ left: i * step * pxSec }}>
                  {frameTime(Math.round(i * step * fps), fps)}
                </span>
              ))}
              {cachedRanges.length > 0 && (
                <div
                  className="timeline-cache-track"
                  title="实线表示当前预览可复用的已缓存区间"
                  aria-label={'已缓存 ' + cachedRanges.length + ' 个预览区间'}
                >
                  {cachedRanges.map(({ start, end }) => (
                    <div
                      key={start + ':' + end}
                      style={{ left: (start / fps) * pxSec, width: ((end - start) / fps) * pxSec }}
                    />
                  ))}
                </div>
              )}
              {app.timelineActive && (rangeStart !== undefined || rangeEnd !== undefined) && (
                <div
                  className="timeline-in-out"
                  style={{ left: rangeStart ?? 0, right: rangeEnd === undefined ? 0 : width - rangeEnd }}
                >
                  {rangeStart !== undefined && <b className="timeline-in">I</b>}
                  {rangeEnd !== undefined && <b className="timeline-out">O</b>}
                </div>
              )}
            </div>
          </div>
          {app.timelineActive && (
            <div className="timeline-guides" aria-hidden>
              {rangeStart !== undefined && (
                <div className="timeline-shade before" style={{ width: rangeStart }} />
              )}
              {rangeEnd !== undefined && <div className="timeline-shade after" style={{ left: rangeEnd }} />}
              {markers.map(({ marker, x }) => (
                <i key={marker.id} style={{ left: x, borderColor: marker.color }} />
              ))}
            </div>
          )}
          {app.timelineActive && (
            <AdjustmentLayers
              key={'adjustments-' + app.timelineBook.activeId}
              app={app}
              editing={editing}
              locked={locked}
              pxSec={pxSec}
              request={layerRequest}
            />
          )}
          {app.timelineActive && onGraphic && (
            <GraphicLayers
              key={'graphics-' + app.timelineBook.activeId}
              app={app}
              pxSec={pxSec}
              selected={selectedGraphic}
              select={onGraphic}
              locked={locked}
            />
          )}
          {app.timelineActive && sequences && !!app.timeline?.nested?.length && (
            <SequenceLanes
              key={'sequences-' + app.timelineBook.activeId}
              instances={app.timeline.nested}
              fps={app.timeline.fps}
              map={displayMap}
              pxSec={pxSec}
              {...sequences}
            />
          )}
          {app.timelineActive && onLanguageCaption && (
            <LanguageTracks
              app={app}
              pxSec={pxSec}
              left={left}
              visibleWidth={available}
              locked={locked}
              selected={languageSelection}
              onSelect={onLanguageCaption}
            />
          )}
          {bundles.map((entry) => (
            <CompoundLane
              key={entry.id}
              onExtract={sequences?.locked ? undefined : sequences?.onExtract}
              item={entry}
              editing={editing}
              selected={visibleSelection}
              map={displayMap}
              pxSec={pxSec}
              locked={locked}
              onMenu={openContext}
              onMove={(event, id) => multiDown(event, id, 'move')}
            />
          ))}
          {app.timelineActive &&
            !rows.length &&
            !app.timeline?.graphics?.length &&
            !app.timeline?.nested?.length && (
              <div className="timeline-empty" style={{ width: available + labelWidth }}>
                <Icon name="layers" size={21} />
                将素材添加到轨道后，在这里剪辑
              </div>
            )}
          {rows.map((row) => {
            const tone = row.id.startsWith('template_global')
              ? 'global'
              : /template_(labels|key_lines|effects)/.test(row.id)
                ? 'emphasis'
                : row.kind;
            return (
              <div
                className={`editor-track-row ${row.kind}${app.timelineActive && !row.readonly ? ' editable-track' : ''}${row.readonly ? ' template-track' : ''}${curvesVisible && ['video', 'audio'].includes(row.kind) ? ' curve-open' : ''}`}
                key={row.id}
                data-tone={tone}
                data-linked={!!row.linked}
                style={
                  row.track
                    ? ({
                        '--lane-height': row.track.height ? row.track.height + 'px' : undefined,
                        '--row-accent': row.track.color,
                      } as React.CSSProperties)
                    : undefined
                }
                data-primary={row.badge === 'V1' || undefined}
                data-locked={row.track?.locked || undefined}
                data-inactive={
                  (row.kind === 'audio' && row.track
                    ? !trackAudible(editing.t, row.track)
                    : row.track?.hidden) || undefined
                }
              >
                {app.timelineActive && row.kind === 'captions' ? (
                  <div className="track-label">
                    <strong className="track-badge">T1</strong>字幕
                  </div>
                ) : (
                  <TrackHeader
                    row={row}
                    editing={editing}
                    locked={locked}
                    visible={visibleTracks}
                    onVoiceover={onVoiceover}
                    onMixer={onMixer}
                  />
                )}
                <div
                  className="editor-track-lane"
                  data-track={row.track?.id}
                  tabIndex={row.track && !row.linked ? 0 : undefined}
                  aria-label={row.track ? row.name + '轨道区域' : undefined}
                  onContextMenu={(event) => openContext(event, row)}
                  onKeyDown={(event) => {
                    if (event.target === event.currentTarget) openContext(event, row);
                  }}
                  onClick={(event) => {
                    if (event.currentTarget === event.target && !locked) editing.setSelected('');
                  }}
                >
                  {row.track &&
                    bundles.some(
                      (bundle) =>
                        bundle.tracks.includes(row.track?.id ?? '') && bundle.id !== editing.openedCompound
                    ) &&
                    displayTimeline.clips
                      .filter((c) => collapsed.has(c.id) && c.track === row.track?.id)
                      .map((c) => (
                        <span
                          key={c.id}
                          className="compound-ghost"
                          aria-hidden="true"
                          style={{
                            left: displayMap.toOutput(c.start / fps) * pxSec,
                            width:
                              (displayMap.toOutput((c.start + c.duration) / fps) -
                                displayMap.toOutput(c.start / fps)) *
                              pxSec,
                          }}
                        >
                          {c.compoundName}
                        </span>
                      ))}
                  {row.items.length ? (
                    row.items.map((item) => {
                      const clip = item.clip;
                      const highlighted = item.caption
                        ? item.caption === selectedCaption
                        : app.timelineActive
                          ? selectedClips.has(item.id)
                          : item.selected || item.id === targetId;
                      // 保留正在拖动或打开菜单的片段，避免滚动时丢失指针捕获与焦点。
                      const pinned =
                        item.id === editing.selected ||
                        item.id === draft?.id ||
                        item.id === clipMenu?.item?.id ||
                        (item.caption && item.caption === selectedCaption);
                      if (
                        app.timelineActive &&
                        !pinned &&
                        (item.end * pxSec < left - 80 || item.start * pxSec > left + available + 80)
                      )
                        return null;
                      const target = row.readonly ? targets.find((t) => t.id === item.id) : undefined,
                        point = target?.mode === 'point',
                        short = (item.end - item.start) * pxSec < 20;
                      const compact = clip && short && !pinned;
                      const label = row.linked
                        ? item.name + ' · 联动原声'
                        : item.name || target?.title || row.name;
                      const drawing = row.readonly && item.id.startsWith('drawing_');
                      const chosen = () => {
                        if (locked) return;
                        if (drawing) {
                          if (playback.state.ready) {
                            playback.command('pause');
                            playback.seek(
                              Math.ceil((item.start + Math.min(0.3, (item.end - item.start) / 2)) * fps)
                            );
                          }
                          return;
                        }
                        if (item.caption) {
                          onCaption?.(item.caption);
                          return;
                        }
                        if (app.timelineActive) editing.selectClip(item.id, 'single', !!row.linked);
                        else if (selectTarget) selectTarget(target?.id || null, target?.scene ?? item.scene);
                        else select(item.scene ?? null);
                      };
                      const bodyDrag = app.timelineActive
                        ? 'move'
                        : target?.mode === 'range' || point
                          ? 'move'
                          : null;
                      return (
                        <div
                          role="button"
                          tabIndex={0}
                          aria-label={label}
                          key={item.id}
                          aria-pressed={highlighted}
                          className={`editor-track-clip ${highlighted ? 'selected' : ''} ${point ? 'time-point' : ''} ${row.readonly ? 'template-clip' : ''}`}
                          data-motion-clip={item.caption ?? item.id}
                          data-motion-lane={item.caption ? 'caption' : row.kind}
                          data-short={(row.readonly && short) || undefined}
                          style={{
                            left: item.start * pxSec,
                            width: point ? 8 : Math.max(3, (item.end - item.start) * pxSec),
                          }}
                          title={`${label} · ${item.start.toFixed(2)}–${item.end.toFixed(2)} 秒${row.readonly && !target?.mode ? ' · 时间由模板计算' : app.timelineActive && !item.caption ? ' · 右击编辑，Shift 连选，⌘ / Ctrl 多选' : ''}`}
                          data-grouped={clip?.groupId || undefined}
                          data-compound={clip?.compoundId || undefined}
                          data-disabled={clip?.disabled || undefined}
                          data-silent={(row.kind === 'audio' && clip?.audioMuted) || undefined}
                          aria-haspopup="menu"
                          onClick={(event) => {
                            if (
                              app.timelineActive &&
                              !item.caption &&
                              !locked &&
                              (event.metaKey || event.ctrlKey || event.shiftKey)
                            ) {
                              editing.selectClip(item.id, event.shiftKey ? 'range' : 'toggle', !!row.linked);
                            } else if (!app.timelineActive || item.caption || event.detail === 0) chosen();
                          }}
                          onDoubleClick={(event) => {
                            if (
                              locked ||
                              item.caption ||
                              !app.timelineActive ||
                              !(event.target instanceof Element) ||
                              event.target.closest('[role=slider],.clip-trim')
                            )
                              return;
                            editing.selectClip(item.id, 'single', !!row.linked);
                            onProperties?.(row.linked ? '声音淡变' : undefined);
                          }}
                          onContextMenu={(event) => openContext(event, row, item)}
                          onKeyDown={(e) => {
                            if (contextKey(e)) openContext(e, row, item);
                            else if (e.currentTarget === e.target && e.key === 'Enter') chosen();
                          }}
                          onPointerDown={(e) => {
                            if (
                              e.button !== 0 ||
                              drawing ||
                              (app.timelineActive && !item.caption && (e.metaKey || e.ctrlKey || e.shiftKey))
                            )
                              return;
                            if (item.caption || !app.timelineActive || row.track?.locked) chosen();
                            if (item.caption) return;
                            if (app.timelineActive) multiDown(e, item.id, 'move');
                            else if (target && bodyDrag) templateDown(e, target, bodyDrag);
                          }}
                          onPointerMove={(e) => {
                            if (app.timelineActive) editing.move(e);
                            else templateMove(e);
                          }}
                          onPointerUp={(e) => {
                            if (app.timelineActive) editing.up(e);
                            else templateUp();
                          }}
                          onLostPointerCapture={(event) => {
                            if (app.timelineActive) editing.cancel(event.pointerId);
                          }}
                          onPointerCancel={(event) => {
                            if (app.timelineActive) editing.cancel(event.pointerId);
                            else {
                              const d = templateDrag.current;
                              if (d) app.setParamsText(d.text);
                              templateUp();
                            }
                          }}
                        >
                          {!row.readonly &&
                            !compact &&
                            (thumbnails || row.kind !== 'video') &&
                            visuals?.(
                              item,
                              row.kind,
                              Math.max(item.start, left / pxSec),
                              Math.min(item.end, (left + available) / pxSec),
                              pxSec
                            )}
                          {curvesVisible && !compact && ['video', 'audio'].includes(row.kind) && (
                            <ClipCurve
                              map={app.timeMap}
                              start={item.start}
                              end={item.end}
                              kind={row.kind}
                              original={item.originalAudio}
                            />
                          )}
                          {clip &&
                            (clip.groupId || clip.compoundId || clip.sourceDuration || clip.splitLinked) && (
                              <span className="timeline-clip-badges" aria-hidden>
                                {clip.groupId && <Icon name="link" size={12} />}
                                {clip.compoundId && <Icon name="layers" size={12} />}
                                {clip.splitLinked && <b>J/L</b>}
                                {clip.sourceDuration && (
                                  <b>{Number((clip.sourceDuration / clip.duration).toFixed(2))}×</b>
                                )}
                              </span>
                            )}
                          {clip && !compact && (
                            <ClipControls
                              editing={editing}
                              clip={clip}
                              audio={row.kind === 'audio'}
                              asset={item.asset}
                              name={label}
                              locked={locked || Boolean(row.track?.locked)}
                              map={displayMap}
                              pxSec={pxSec}
                              down={multiDown}
                            />
                          )}
                          {(drawing || item.caption || (row.readonly && item.id === 'global')) && (
                            <span className="clip-name">{label}</span>
                          )}
                          {app.timelineActive && !item.caption ? (
                            !locked &&
                            !compact &&
                            !row.track?.locked && (
                              <>
                                <span
                                  className="clip-trim left"
                                  onPointerDown={(e) => multiDown(e, item.id, 'left')}
                                />
                                <span
                                  className="clip-trim right"
                                  onPointerDown={(e) => multiDown(e, item.id, 'right')}
                                />
                              </>
                            )
                          ) : target?.mode && target.mode !== 'point' ? (
                            <>
                              {target.mode === 'range' && (
                                <span
                                  className="clip-trim left"
                                  aria-label="调整开始时间"
                                  onPointerDown={(e) => templateDown(e, target, 'left')}
                                />
                              )}
                              <span
                                className="clip-trim right"
                                aria-label="调整结束时间"
                                onPointerDown={(e) => templateDown(e, target, 'right')}
                              />
                            </>
                          ) : null}
                        </div>
                      );
                    })
                  ) : (
                    <span className="track-empty">
                      {row.track &&
                      displayTimeline.clips.some((c) => collapsed.has(c.id) && c.track === row.track?.id)
                        ? ''
                        : app.timelineActive && !row.readonly
                          ? row.kind === 'video'
                            ? '添加视频素材'
                            : '添加音频素材'
                          : '暂无内容'}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {(!app.timelineActive || rows.length > 0) && (
            <div
              className={`editor-playhead ${playback.state.target !== null ? 'pending' : ''}`}
              style={{
                left: labelWidth + (scrubbing ?? frame) * px,
                visibility: (scrubbing ?? frame) * px < left ? 'hidden' : 'visible',
              }}
              role="slider"
              tabIndex={0}
              aria-label="播放头"
              aria-valuemin={0}
              aria-valuemax={Math.ceil(duration * fps) - 1}
              aria-valuenow={frame}
              aria-disabled={!playback.state.ready || locked}
              onKeyDown={(e) => {
                if (locked) return;
                if (matchesKey(bindings.frameBack, e) || matchesKey(bindings.frameNext, e)) {
                  e.preventDefault();
                  e.stopPropagation();
                  playback.command('step', matchesKey(bindings.frameNext, e) ? 1 : -1);
                }
              }}
              onPointerDown={scrubDown}
              onPointerMove={scrubMove}
              onPointerUp={scrubUp}
              onPointerCancel={scrubUp}
              onLostPointerCapture={scrubUp}
            >
              <span />
              {scrubbing !== null && (
                <output
                  aria-hidden="true"
                  className="seek-clock"
                  data-flip={scrubbing * px - left > available - 104 || undefined}
                >
                  {frameTime(scrubbing, fps)}
                </output>
              )}
            </div>
          )}
        </div>
      </div>
      <TimelineContextMenu
        target={clipMenu}
        close={() => setClipMenu(undefined)}
        app={app}
        editing={editing}
        playback={playback}
        locked={locked}
        onAssistant={onAssistant}
        onBeat={onBeat}
        onMixer={onMixer}
        onReveal={onReveal}
        onProperties={onProperties}
        onCaption={onCaption}
        onMarker={setActiveMarker}
        onAdjustment={addAdjustment}
        onRangeExport={onRangeExport}
        onFit={() => {
          setZoom(null);
          if (scroll.current) scroll.current.scrollLeft = 0;
        }}
        selectTarget={selectTarget}
      />
    </section>
  );
}
