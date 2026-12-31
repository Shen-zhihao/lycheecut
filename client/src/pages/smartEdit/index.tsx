// 独立剪辑工作区，集中管理素材、文字稿、AI 候选、预览和多轨时间线。
import {
  type ReactNode,
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { safeMessage } from '@/api';
import CaptionEditor from '@/components/CaptionEditor';
import { useConfirm } from '@/components/Confirm';
import EditorProjectBar, { type ProjectActions } from '@/components/EditorProjectBar';
import EditorTimeline from '@/pages/smartEdit/components/EditorTimeline';
import { DeliveryOverlay, useDelivery } from '@/pages/smartEdit/components/DeliveryControls';
import { BusyButton, Spinner } from '@/components/Loading';
import MediaVisuals from '@/pages/smartEdit/components/MediaVisuals';
import PlaybackBar from '@/components/PlaybackBar';
import VideoScopes from '@/pages/smartEdit/components/VideoScopes';
import { PreviewSettings } from '@/pages/smartEdit/components/PreviewSettings';
import { ExportPanel } from '@/pages/smartEdit/components/ExportPanel';
import { ExportQueue } from '@/pages/smartEdit/components/ExportQueue';
import { BatchExport } from '@/pages/smartEdit/components/BatchExport';
import { useBackgroundExport } from '@/pages/smartEdit/hooks/useBackgroundExport';
import { Button, Icon, IconButton, Input, Tabs } from '@/components/ui';
import { appendImportedMedia, libraryAssets } from '@/lib/editorMedia';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { useAutoPreview } from '@/hooks/useAutoPreview';
import { useEditorPlayback } from '@/hooks/useEditorPlayback';
import { useEditorShortcuts } from '@/hooks/useEditorShortcuts';
import { useMultitrack } from '@/pages/smartEdit/hooks/useMultitrack';
import { useMultitrackHistory } from '@/pages/smartEdit/hooks/useMultitrackHistory';
import { MultitrackProperties } from '@/pages/smartEdit/components/MultitrackProperties';
import TimelineReview from '@/pages/smartEdit/components/TimelineReview';
import { useTimelineReview } from '@/pages/smartEdit/hooks/useTimelineReview';
import { usePreviewCache } from '@/pages/smartEdit/hooks/usePreviewCache';
import WholeEdit from '@/pages/smartEdit/components/WholeEdit';
import { useWholeEdit } from '@/pages/smartEdit/hooks/useWholeEdit';
import { useExportQuality } from '@/pages/smartEdit/hooks/useExportQuality';
import McpSharing from '@/pages/smartEdit/components/McpSharing';
import TranscriptPanel from '@/pages/smartEdit/components/TranscriptPanel';
import { LocalMediaButton, LocalMediaImport } from '@/pages/smartEdit/components/LocalMediaImport';
import { useLocalMediaImport } from '@/pages/smartEdit/hooks/useLocalMediaImport';
import AudioMixer from '@/pages/smartEdit/components/AudioMixer';
import Voiceover from '@/pages/smartEdit/components/Voiceover';
import LocalEditAssistant, { type LocalEditIntent } from '@/pages/smartEdit/components/LocalEditAssistant';
import MediaLibrary from '@/pages/smartEdit/components/MediaLibrary';
import GraphicsWorkspace from '@/pages/smartEdit/components/GraphicsWorkspace';
import GraphicOverlay from '@/pages/smartEdit/components/GraphicOverlay';
import type { LanguageSelection } from '@/pages/smartEdit/components/EditorTimeline/components/LanguageTracks';
import SourceMonitor from '@/pages/smartEdit/components/SourceMonitor';
import {
  markSource,
  sourceFrames,
  type SourceSelection,
} from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import { changeTimeline, resolveSequences, sequenceChoices } from '@/domain/timelineBook';
import SequencePanel from '@/pages/smartEdit/components/SequencePanel';
import { extractSequence } from '@/pages/smartEdit/lib/sequenceExtraction';
import { transcriptSource } from '@/domain/multitrack';
import MulticamWorkspace from '@/pages/smartEdit/components/MulticamWorkspace';
import TemplateWorkspace from '@/pages/smartEdit/components/TemplateWorkspace';
import TimelineTabs from '@/pages/smartEdit/components/TimelineTabs';
import WorkspaceDivider from '@/pages/smartEdit/components/WorkspaceDivider';
import EditCursors from '@/pages/smartEdit/components/EditCursors';
import { useEditCursors } from '@/pages/smartEdit/hooks/useEditCursors';
import WorkspaceMenu from '@/pages/smartEdit/components/WorkspaceMenu';
import {
  defaultWorkspaceLayout,
  focusWorkspacePanel,
  normalizeWorkspaceLayout,
  toggleWorkspacePanel,
  type WorkspacePanelId,
} from '@/domain/workspaceLayout';
import type { EditScope, TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { previewProcessKey } from '@/lib/previewPolicy';
import { captionHighlightColor, createTimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import CanvasRail from '@/pages/smartEdit/components/CanvasRail';
import TimelineOverview from '@/pages/smartEdit/components/TimelineOverview';
import CameraPalette from '@/pages/smartEdit/components/CameraPalette';
import BeatCuts from '@/pages/smartEdit/components/BeatCuts';
import TimelineHistory from '@/pages/smartEdit/components/TimelineHistory';
import { registerRemoteLocalMediaHandler } from '@/lib/remoteLocalMedia';
import { useHeadlessHandoff } from '@/pages/smartEdit/hooks/useHeadlessHandoff';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';
import { useMediaOwner } from '@/mediaTasks';
import { isDesktop, type LocalAsset } from '@/native';
import { importLibraryMedia } from '@/pages/smartEdit/lib/mediaImport';
import { emptyTimeline, splitClip, type SequenceInstance } from '@/domain/timeline';
import { smartEditPanelTabs } from '@/pages/smartEdit/data/panelTabs';
import '@/styles/templates.css';
import './style.css';
import './studio.css';

function matchesRemoteImportCommand(text: string, alias: string) {
  const start = text.indexOf(alias);
  if (start < 0) return false;
  const tail = text.slice(start + alias.length).trimStart();
  return (
    /^(?:目录|文件夹)/u.test(tail) &&
    /(?:导入|加入)/u.test(tail) &&
    /(?:剪辑|精剪|处理)/u.test(tail) &&
    /(?:帮我|请你|麻烦)/u.test(tail)
  );
}

function MultitrackWorkspace({
  app,
  onDirty,
  chrome,
}: {
  chrome?: ReactNode;
  app: EditorController;
  onDirty: (dirty: boolean) => void;
}) {
  const workspace = useRef<HTMLElement>(null);
  const cursors = useEditCursors(app);
  const delivery = useDelivery(app);
  const background = useBackgroundExport(app, delivery);
  const owner = useMediaOwner(),
    confirm = useConfirm();
  const ownerDocument = useWorkspaceDocument();
  const panelId = useId();
  const projectActions = useRef<ProjectActions>(null),
    [fitRequest, setFitRequest] = useState(0);
  const [captionId, setCaptionId] = useState('');
  const [graphicId, setGraphicId] = useState<string>();
  const [writingPath, setWritingPath] = useState(false);
  useLayoutEffect(
    () => setWritingPath(false),
    [graphicId, app.editorProject.generation, app.timelineBook.activeId]
  );
  const [languageSelection, setLanguageSelection] = useState<LanguageSelection>();
  useLayoutEffect(
    () => setLanguageSelection(undefined),
    [app.editorProject.generation, app.timelineBook.activeId]
  );
  useLayoutEffect(() => setGraphicId(undefined), [app.editorProject.generation, app.timelineBook.activeId]);
  const [intent, setIntent] = useState<LocalEditIntent>();
  const [reveal, setReveal] = useState<{ slot: string; frame: number }>();
  const [beatRequest, setBeatRequest] = useState<{ clipId: string }>();
  const [mixer, setMixer] = useState<{ trackId?: string }>();
  const closeMixer = useCallback(() => setMixer(undefined), []);
  const openMixer = useCallback((trackId?: string) => setMixer({ trackId }), []);
  const [voiceover, setVoiceover] = useState<{ trackId: string; frame: number }>();
  const [inspectorTarget, setInspectorTarget] = useState<{ section?: string }>();
  const [assistantPending, setAssistantPending] = useState(false);
  const [sourcePreview, setSourcePreview] = useState<{ url: string; name: string; time: number }>();
  const [sourceSelection, setSourceSelection] = useState<SourceSelection>();
  const [sourceMonitorOpen, setSourceMonitorOpen] = useState(false);
  const [monitorView, setMonitorView] = useState<'source' | 'program'>('source');
  const sourceFps = app.timeline?.fps ?? 30;
  useLayoutEffect(() => {
    setSourceSelection(undefined);
    setSourceMonitorOpen(false);
    setMonitorView('source');
  }, [app.editorProject.generation, app.timelineBook.activeId, sourceFps]);
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const narrow = viewport.width <= 980;
  const [drawer, setDrawer] = useState<'left' | 'right'>();
  const wasNarrow = useRef(narrow);
  useLayoutEffect(() => {
    if (narrow && !wasNarrow.current && sourceMonitorOpen)
      setDrawer((current) => (current === 'left' ? undefined : current));
    wasNarrow.current = narrow;
  }, [narrow, sourceMonitorOpen]);
  const [focused, setFocused] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [assistantFolded, setAssistantFolded] = useState(false);
  const [assistantLarge, setAssistantLarge] = useState(false);
  const [ratioPreview, setRatioPreview] = useState(false);
  const [motionOpen, setMotionOpen] = useState(false);
  useEffect(() => {
    const measure = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  useEffect(() => {
    if (mixer || (!drawer && !focused && !assistantLarge && !motionOpen)) return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !ownerDocument.querySelector('dialog[open],[data-popup-layer]')
      ) {
        if (focused) setFocused(false);
        else if (drawer) setDrawer(undefined);
        else if (motionOpen) setMotionOpen(false);
        else setAssistantLarge(false);
      }
    };
    ownerDocument.addEventListener('keydown', close);
    return () => ownerDocument.removeEventListener('keydown', close);
  }, [drawer, ownerDocument, focused, assistantLarge, motionOpen, mixer]);
  const [autoAppend, setAutoAppend] = useState(true);
  const [left, setLeft] = useState<'media' | 'transcript' | 'whole'>('media');
  const script = left === 'transcript';
  const [right, setRight] = useState('properties');
  const wholeReturnLeft = useRef(left);
  const dirty = useRef(onDirty);
  dirty.current = onDirty;
  const libraryScroll = useRef<HTMLDivElement>(null),
    propertiesScroll = useRef<HTMLDivElement>(null);
  const assistantLauncher = useRef<HTMLButtonElement>(null);
  const library = libraryAssets(app.assets);
  const [marked, setMarked] = useState<string[]>([]);
  const [referencedAssets, setReferencedAssets] = useState<string[]>([]);
  const [workspaceLayout, setWorkspaceLayout] = useState(() => {
    // 临时收起交给窄窗布局，拉宽后仍沿用桌面工作区中主动选择的面板。
    try {
      return normalizeWorkspaceLayout(
        localStorage.getItem('lycheecut.workspace-layout'),
        Math.max(981, window.innerWidth)
      );
    } catch {
      return defaultWorkspaceLayout();
    }
  });
  const { panels } = workspaceLayout;
  const assistantOpen = script && !assistantFolded && !focused;
  const libraryCollapsed = focused || (!script && drawer !== 'left');
  const propertiesCollapsed = focused || drawer !== 'right';
  const timelineVisible = !focused && panels.timeline.visible;
  const railVisible = !narrow && !focused && !script && libraryCollapsed && panels.media.visible;
  const paletteVisible =
    !focused && propertiesCollapsed && (!script ? !narrow && panels.properties.visible : motionOpen);
  const maxSide = narrow
    ? Math.max(244, Math.min(400, viewport.width - 32))
    : Math.max(244, Math.min(520, Math.floor((viewport.width - 372) / 2)));
  const leftWidth = Math.min(maxSide, panels.media.width);
  const rightWidth = Math.min(maxSide, Math.max(300, panels.properties.width));
  const maxHeight = Math.max(170, viewport.height - (script ? 450 : narrow ? 462 : 405));
  const timelineHeight = Math.min(maxHeight, panels.timeline.width);
  const sizes = {
    '--canvas-aspect': (app.timeline?.width ?? 1080) / (app.timeline?.height ?? 1440),
    '--library-size': leftWidth + 'px',
    '--inspector-size': rightWidth + 'px',
    '--track-height': timelineHeight + 'px',
  } as CSSProperties;
  function updateWorkspaceLayout(next: ReturnType<typeof defaultWorkspaceLayout>) {
    setWorkspaceLayout(next);
    try {
      localStorage.setItem('lycheecut.workspace-layout', JSON.stringify(next));
    } catch {
      app.setNotice('当前布局只在本次打开期间生效。');
    }
  }
  function resizePanel(id: WorkspacePanelId, width: number) {
    updateWorkspaceLayout({ ...workspaceLayout, panels: { ...panels, [id]: { ...panels[id], width } } });
  }
  function chooseMode(next: 'canvas' | 'script') {
    closeMixer();
    setFocused(false);
    setDrawer(undefined);
    setAssistantLarge(false);
    setSourcePreview(undefined);
    setMotionOpen(false);
    if (next === 'script') setAssistantFolded(false);
    setLeft(next === 'script' ? 'transcript' : 'media');
  }
  function setAssistantOpen(open: boolean) {
    if (open) {
      chooseMode('script');
      setAssistantFolded(false);
    } else {
      setAssistantLarge(false);
      setAssistantFolded(true);
    }
  }
  function showInspector(tab: string) {
    closeMixer();
    setFocused(false);
    setRight(tab);
    setMotionOpen(false);
    setDrawer('right');
  }
  function showLibrary(tab: string) {
    closeMixer();
    if (tab === 'transcript') {
      chooseMode('script');
      return;
    }
    setLeft(tab === 'whole' ? 'whole' : 'media');
    setDrawer('left');
    setFocused(false);
  }
  function togglePanel(id: WorkspacePanelId) {
    setFocused(false);
    if (id === 'ai') {
      setAssistantOpen(!assistantOpen);
      return;
    }
    if (id === 'transcript') {
      chooseMode(script ? 'canvas' : 'script');
      return;
    }
    if (id === 'media') {
      if (script || (!railVisible && libraryCollapsed)) {
        if (script) chooseMode('canvas');
        showLibrary('media');
      } else setDrawer(undefined);
      updateWorkspaceLayout({
        ...workspaceLayout,
        focus: null,
        panels: {
          ...panels,
          media: { ...panels.media, visible: script || (!railVisible && libraryCollapsed) },
        },
      });
      return;
    }
    if (id === 'properties') {
      if (script) {
        if (!propertiesCollapsed || motionOpen) {
          setMotionOpen(false);
          setDrawer(undefined);
        } else showInspector('properties');
        return;
      }

      if (!propertiesCollapsed || paletteVisible) {
        setDrawer(undefined);
        updateWorkspaceLayout({
          ...workspaceLayout,
          focus: null,
          panels: { ...panels, properties: { ...panels.properties, visible: false } },
        });
      } else showInspector(right);
      return;
    }
    updateWorkspaceLayout(toggleWorkspacePanel(workspaceLayout, id));
  }
  useEffect(() => {
    setRatioPreview(false);
    setDrawer(undefined);
    setMotionOpen(false);
  }, [app.timelineBook.activeId]);
  useEffect(() => {
    const events = window.__TAURI__?.event;
    if (!events) return;
    let live = true;
    let stop: (() => void) | undefined;
    void events
      .listen<string>('lycheecut-menu', ({ payload }) => {
        if (payload === 'workspace-new-project') {
          void app.run(async () => projectActions.current?.create());
        } else if (payload === 'workspace-open-project') {
          void app.run(async () => projectActions.current?.open());
        } else if (payload === 'workspace-save-project') {
          void app.run(async () => projectActions.current?.save());
        } else if (payload === 'workspace-export-project') {
          showInspector('export');
        } else if (payload === 'workspace-show-script') {
          chooseMode('script');
        } else if (payload === 'workspace-show-canvas') {
          chooseMode('canvas');
        } else if (payload === 'workspace-show-ai') {
          setAssistantOpen(true);
        }
      })
      .then((unsubscribe) => {
        if (live) stop = unsubscribe;
        else unsubscribe();
      });
    return () => {
      live = false;
      stop?.();
    };
  }, [app]);
  useEffect(() => {
    setSourcePreview(undefined);
  }, [left, libraryCollapsed, app.timelineBook.activeId]);
  const { tabs: timelineTabs, activeId: activeTimelineId } = app.timelineBook;
  const [sequencePanel, setSequencePanel] = useState<{ id?: string }>();
  const [multicamOpen, setMulticamOpen] = useState(false);
  const [parents, setParents] = useState<string[]>([]);
  const parentTab = timelineTabs.find((tab) => tab.id === parents.at(-1));
  useLayoutEffect(() => setParents([]), [app.editorProject.generation, app.timelineActive]);
  useLayoutEffect(() => {
    setSequencePanel(undefined);
    setMulticamOpen(false);
  }, [app.editorProject.generation, app.timelineActive, activeTimelineId, app.page]);
  const choices = useMemo(
    () =>
      app.timeline && (sequencePanel || app.timeline.nested?.length)
        ? sequenceChoices(app.timelineBook, {
            timeline: app.timeline,
            editing: app.editing,
            subtitles: app.subtitles,
          })
        : [],
    [app.timelineBook, app.timeline, app.editing, app.subtitles, sequencePanel]
  );
  useLayoutEffect(() => {
    setIntent(undefined);
    setReveal(undefined);
    setBeatRequest(undefined);
    closeMixer();
    setVoiceover(undefined);
    setInspectorTarget(undefined);
  }, [activeTimelineId]);
  const [trial, setTrial] = useState<{
    id: string;
    plan: TimelinePlan;
    revision: string;
    token: string;
  }>();
  const plan = trial?.revision === app.editorRevision && trial.token === app.token ? trial.plan : undefined;
  useLayoutEffect(() => {
    if (plan) setVoiceover(undefined);
    if (!plan && trial) setTrial(undefined);
  }, [plan, trial]);
  useLayoutEffect(() => {
    setMarked([]);
    setReferencedAssets([]);
  }, [app.timeline, app.editing.captions, app.assets]);
  const identityMap = useMemo(
    () => (plan ? createTimeMap(undefined, plan.sourceDuration, plan.timeline.fps) : app.identityMap),
    [app.identityMap, plan]
  );
  const previewApp = plan ? { ...app, ...plan, identityMap } : app;
  const projectFps = previewApp.timeline?.fps ?? 30;
  const empty =
    !previewApp.timeline?.clips.length &&
    !previewApp.timeline?.graphics?.length &&
    !previewApp.timeline?.nested?.length;
  useEffect(() => {
    // 放弃首次上轨预览或撤销到空轨后，没有下一次预览来接替旧进程。
    if (empty && app.page === 'edit' && app.renderMode === 'preview' && app.activeTask) {
      void app.closePreview(true).catch((reason) => app.setError(safeMessage(reason)));
    }
  }, [empty, app.page, app.renderMode, app.activeTask]);
  const candidateId = plan ? trial?.id : undefined;
  const { previewKey, candidateProblem } = useMemo(() => {
    if (!plan) return { previewKey: app.previewKey, candidateProblem: '' };
    try {
      const key = previewProcessKey(
        { ...app.compose('', plan), previewSettings: app.previewSettings },
        app.editorProject.generation,
        candidateId
      );
      return { previewKey: key, candidateProblem: '' };
    } catch (reason) {
      // 其他候选或预览期间发生的素材变化也须停在可撤销的界面，不能沿用原来的预览。
      return { previewKey: '', candidateProblem: safeMessage(reason) };
    }
  }, [plan, candidateId, app.previewKey, app.previewSettings, app.editorProject.generation, app.assets]);
  // 尝试启动预览不代表画面已切换。旧进程退出前仍可能发来旧地址。
  const previewUrl =
    previewKey && app.previewLoadedKey === previewKey && app.renderMode === 'preview' && app.activeTask
      ? app.previewUrl
      : '';
  const captions = useMemo(
    () =>
      plan || !previewUrl
        ? undefined
        : {
            captions: app.editing.captions,
            caption_primary_enabled: app.editing.caption_primary_enabled,
            caption_tracks: app.editing.caption_tracks,
            style: app.editing.caption_style,
            enabled: app.subtitles,
          },
    [
      plan,
      previewUrl,
      app.editing.captions,
      app.editing.caption_primary_enabled,
      app.editing.caption_tracks,
      app.editing.caption_style,
      app.subtitles,
    ]
  );
  const playback = useEditorPlayback(
    previewUrl,
    app.template.id,
    '{}',
    `${app.editorProject.generation}:${activeTimelineId}:${projectFps}:${app.timelineActive}:${app.template.id}:${app.template.hash}`,
    false,
    previewApp.timeMap,
    true,
    captions,
    projectFps
  );
  const previousPlan = useRef(plan);
  const switching = previousPlan.current !== plan;
  useLayoutEffect(() => {
    if (previewUrl) previousPlan.current = plan;
  }, [plan, previewUrl]);
  const canSplit =
    playback.mediaReady && !app.previewStarting && !!previewKey && previewKey === app.previewAttempt;
  const previewPercent = app.render?.type === 'progress' ? app.render.percent : undefined;
  const previewStatus =
    (app.previewSettings?.proxy ? '正在准备代理预览' : '正在准备预览') +
    (typeof previewPercent === 'number' &&
    Number.isFinite(previewPercent) &&
    previewKey === app.previewAttempt
      ? ' · ' + Math.round(previewPercent) + '%'
      : '');
  const busy =
    app.analysisActivity.active ||
    app.busy ||
    app.localFilesBusy ||
    app.storage.changing ||
    app.renderMode === 'export' ||
    app.transcribing ||
    Boolean(owner && owner !== 'editor');
  const locked = busy || Boolean(plan);
  const sourceAsset = sourceSelection ? app.assets[sourceSelection.slot] : undefined;
  const monitorFrames = sourceAsset ? sourceFrames(sourceAsset, sourceFps) : 0;
  const dualMonitor = Boolean(
    sourceMonitorOpen &&
    sourceSelection &&
    !focused &&
    !plan &&
    sourceAsset?.asset_id === sourceSelection.assetId &&
    !sourceAsset?.missing &&
    sourceAsset?.path &&
    monitorFrames >= sourceSelection.end
  );
  function setSourceFrame(frame: number) {
    if (locked || !Number.isSafeInteger(frame) || frame < 0 || frame >= monitorFrames) return;
    setSourceSelection((current) => (current && current.frame !== frame ? { ...current, frame } : current));
  }
  function setSourceMark(point: 'i' | 'o' | 'clear') {
    if (locked || !monitorFrames) return;
    setSourceSelection(
      (current) =>
        current && {
          ...current,
          ...(point === 'clear'
            ? { start: 0, end: monitorFrames }
            : markSource(current, point, current.frame, monitorFrames)),
        }
    );
  }
  useLayoutEffect(() => {
    if (
      plan ||
      focused ||
      voiceover ||
      app.page !== 'edit' ||
      (!app.timeline?.clips.length && !app.timeline?.nested?.length)
    )
      closeMixer();
  }, [
    plan,
    focused,
    voiceover,
    app.page,
    app.timeline?.clips.length,
    app.timeline?.nested?.length,
    closeMixer,
  ]);
  const interacting = useAutoPreview(
    previewKey,
    app.previewAttempt,
    isDesktop && app.page === 'edit' && !multicamOpen,
    busy,
    () => app.startPreview(plan, candidateId),
    (error) => app.setError(safeMessage(error)),
    switching
  );
  const history = useMultitrackHistory(app, playback, interacting, locked);
  function selectCaption(id: string) {
    setLanguageSelection(undefined);
    m.setSelected('');
    setCaptionId(id);
    if (id && !plan && !script) showInspector('captions');
  }
  const m = useMultitrack(
    previewApp,
    Math.round(previewApp.timeMap.toSource(playback.state.frame / projectFps) * projectFps),
    locked
  );
  const selectedGraphic = m.t.graphics?.find((layer) => layer.id === graphicId);
  function selectGraphic(id?: string, frame?: number) {
    if (locked) return;
    playback.command('pause');
    m.setSelected('');
    setCaptionId('');
    setGraphicId(id);
    showInspector('graphics');
    if (frame !== undefined) {
      if (playback.state.ready)
        playback.seek(Math.round(app.timeMap.toOutput(frame / projectFps) * projectFps));
      else playback.resumeAtSourceFrame(frame);
    }
  }
  const previewCache = usePreviewCache({
    url: !plan && app.timelineActive ? previewUrl : '',
    playback,
    map: app.timeMap,
    fps: projectFps,
    inFrame: m.t.inFrame,
    outFrame: m.t.outFrame,
    blocked: locked || interacting || background.busy || !!voiceover,
  });
  useEffect(() => {
    if (m.selected) {
      if (
        !m.fromMenu &&
        !mixer &&
        !plan &&
        !script &&
        expanded &&
        !narrow &&
        drawer === 'right' &&
        right !== 'properties'
      )
        showInspector('properties');
      setCaptionId('');
      setMarked([]);
    }
  }, [m.selected, m.fromMenu]);
  const selection: EditScope = marked.length
    ? { kind: 'captions', ids: marked }
    : m.clip
      ? { kind: 'clip', id: m.clip.id }
      : captionId && app.editing.captions.some((item) => item.id === captionId)
        ? { kind: 'captions', ids: [captionId] }
        : { kind: 'all' };
  // 预告片会重建片段。助手核对原工程的选区，避免把预览切换当成用户换选。
  const assistantSelection: EditScope =
    plan && !marked.length && app.timeline?.clips.some((clip) => clip.id === m.selected)
      ? { kind: 'clip', id: m.selected }
      : selection;
  function preview(plan?: TimelinePlan) {
    playback.command('pause');
    setTrial(
      plan && {
        id: crypto.randomUUID(),
        plan,
        revision: app.editorRevision,
        token: app.token,
      }
    );
  }
  function openWholePanel() {
    if (left !== 'whole') wholeReturnLeft.current = left;
    showLibrary('whole');
  }
  const whole = useWholeEdit(app, playback, plan, preview, busy, openWholePanel, cursors.onApplied);
  const reviewScope: EditScope =
    !marked.length && m.selected && !m.clip ? { kind: 'clip', id: m.selected } : selection;
  const review = useTimelineReview(
    app,
    plan,
    candidateId,
    reviewScope,
    busy || Boolean(whole.progress) || (assistantPending && !plan) || whole.selectionChanged
  );
  const reviewing = review.state?.phase === 'running';
  const localMedia = useLocalMediaImport(
    app,
    history,
    assistantPending || plan || whole.result?.plan || whole.active
      ? '请先处理当前剪辑候选。'
      : busy || interacting || whole.progress
        ? 'busy'
        : '',
    autoAppend
  );
  const remoteEditor = useRef({ app, localMedia, whole });
  useLayoutEffect(() => {
    remoteEditor.current = { app, localMedia, whole };
  });
  useEffect(
    () =>
      registerRemoteLocalMediaHandler({
        available: () =>
          remoteEditor.current.app.page === 'edit' && remoteEditor.current.localMedia.remoteReady,
        matches: (text) => {
          const alias = remoteEditor.current.localMedia.remoteAlias.trim();
          return (
            remoteEditor.current.app.page === 'edit' && !!alias && matchesRemoteImportCommand(text, alias)
          );
        },
        prepare: async (request) => {
          const alias = remoteEditor.current.localMedia.remoteAlias.trim();
          const prepared = await remoteEditor.current.localMedia.prepareRemote({
            ...request,
            remote: true,
            sourceAlias: alias,
            autoAppend: true,
            apply: async (_assets, install) => {
              install();
            },
          });
          return {
            ...prepared,
            commit: async (candidateIds) => {
              const summary = await prepared.commit(candidateIds);
              if (summary?.added) {
                request.progress?.('正在本机转写并生成精剪候选');
                await new Promise((resolve) => window.setTimeout(resolve, 0));
                const report = await remoteEditor.current.whole.start(12, undefined, async () => undefined);
                if (!report?.plan) throw Error('本机未能生成可预览的精剪候选。');
                request.progress?.('已生成可预览的精剪候选');
              }
              return summary;
            },
          };
        },
        run: async (request) => {
          const alias = remoteEditor.current.localMedia.remoteAlias.trim();
          const summary = await remoteEditor.current.localMedia.request({
            ...request,
            remote: true,
            sourceAlias: alias,
            autoAppend: true,
            apply: async (_assets, install) => {
              install();
            },
          });
          if (summary?.added && summary.appended === 0) throw Error('素材已入库，但没有素材成功加入时间线。');
          if (summary?.added) {
            request.progress('正在本机转写并生成精剪候选');
            await new Promise((resolve) => window.setTimeout(resolve, 0));
            const report = await remoteEditor.current.whole.start(12, undefined, async () => undefined);
            if (!report?.plan) throw Error('本机未能生成可预览的精剪候选。');
            request.progress('已生成可预览的精剪候选');
          }
          return summary;
        },
      }),
    []
  );
  useEffect(
    () => dirty.current(app.editorProject.dirty || app.editAssistantDirty),
    [app.editorProject.dirty, app.editAssistantDirty]
  );
  useEffect(() => {
    if (libraryScroll.current) libraryScroll.current.scrollTop = 0;
  }, [left, app.template.id, app.editorProject.generation]);
  useEffect(() => {
    if (propertiesScroll.current) propertiesScroll.current.scrollTop = 0;
  }, [right, app.template.id, app.editorProject.generation]);
  useEffect(() => {
    if (!inspectorTarget) return;
    const panel = propertiesScroll.current;
    if (!panel) return;
    const fold = Array.from(panel.querySelectorAll<HTMLButtonElement>('.clip-fold')).find(
      (button) => button.getAttribute('aria-label') === inspectorTarget.section
    );
    if (fold) {
      if (fold.getAttribute('aria-expanded') === 'false') fold.click();
      fold.focus({ preventScroll: true });
      fold.scrollIntoView({ block: 'start' });
    } else {
      panel.scrollTop = 0;
      panel.focus({ preventScroll: true });
    }
    setInspectorTarget(undefined);
  }, [inspectorTarget]);
  async function openTemplates() {
    if (
      app.editAssistantDirty &&
      !(await confirm('切换模式将丢弃未发送的剪辑要求并停止接收本轮建议。已提交的请求仍可能完成，确认切换？'))
    )
      return;
    if (owner === 'editor') await app.closePreview(true);
    app.setTimelineActive(false);
  }
  const switchingBlocked =
    locked ||
    assistantPending ||
    !!whole.result ||
    !!whole.progress ||
    reviewing ||
    app.editorProject.saving ||
    !!voiceover ||
    localMedia.open ||
    !!(app.mcpActivity && app.mcpActivity !== 'connected');
  const quality = useExportQuality(app, playback, whole, switchingBlocked || background.busy);
  function switchTimeline(
    id: string,
    create: Parameters<typeof changeTimeline>[3] = false,
    trail: string[] = []
  ) {
    if (!app.timeline || id === activeTimelineId || switchingBlocked) return;
    const next = changeTimeline(
      app.timelineBook,
      { timeline: app.timeline, editing: app.editing, subtitles: app.subtitles },
      id,
      create
    );
    void app.run(async () => {
      playback.command('pause');
      if (app.renderMode === 'preview') await app.closePreview(true);
      if (
        remoteEditor.current.app.editorRevision !== app.editorRevision ||
        remoteEditor.current.app.timelineBook !== app.timelineBook
      )
        throw Error('工程内容已变化，请重新切换时间线。');
      setParents(trail);
      m.setSelected('');
      setCaptionId('');
      setMarked([]);
      setReferencedAssets([]);
      app.setTimelineBook(next.book);
      app.setTimeline(next.content.timeline);
      app.setEditing(next.content.editing);
      app.setSubtitles(next.content.subtitles);
    });
  }
  function convertCompound(id: string, name: string) {
    const timeline = app.timeline;
    if (!timeline || switchingBlocked) return;
    try {
      let title = name;
      for (let index = 2; timelineTabs.some((tab) => tab.name === title); index++)
        title = name.slice(0, 54) + ' ' + index;
      const next = extractSequence(
        app.timelineBook,
        { timeline, editing: app.editing, subtitles: app.subtitles },
        id,
        title
      );
      const parent = next.content.timeline;
      if (
        timeline.transcriptSource !== undefined &&
        timeline.transcriptSource === transcriptSource(timeline, app.assets)
      )
        parent.transcriptSource = transcriptSource(parent, app.assets);
      playback.command('pause');
      history.extract(next.book, next.sourceId, parent);
      m.setSelected('');
      app.setNotice('已创建子序列「' + title + '」。');
    } catch (reason) {
      app.setError(safeMessage(reason));
    }
  }
  function enterSequence(id: string) {
    if (
      !app.timeline?.nested?.some((item) => item.sourceId === id) ||
      !timelineTabs.some((tab) => tab.id === id && tab.draft)
    )
      return;
    switchTimeline(id, false, [...parents, activeTimelineId]);
  }
  function editSequences(id?: string) {
    if (switchingBlocked) return;
    playback.command('pause');
    setSequencePanel({ id });
  }
  function changeSequences(next: SequenceInstance[]) {
    if (!app.timeline || switchingBlocked) return;
    const timeline = { ...app.timeline };
    if (next.length) timeline.nested = next;
    else delete timeline.nested;
    try {
      const active = { timeline, editing: app.editing, subtitles: app.subtitles };
      resolveSequences(app.timelineBook, active);
      for (const tab of timelineTabs) {
        if (tab.draft?.timeline.nested?.length) resolveSequences(app.timelineBook, active, tab.id);
      }
    } catch (reason) {
      // 子时间线缩短后允许逐一修复多处越界引用。
      const old = app.timeline.nested ?? [];
      const repair =
        next.length <= old.length &&
        next.every((item) => {
          const prior = old.find((existing) => existing.id === item.id);
          return (
            prior === item ||
            (prior &&
              prior.sourceId === item.sourceId &&
              item.start === prior.start &&
              item.duration <= prior.duration &&
              item.in + item.duration < prior.in + prior.duration)
          );
        });
      if (!repair) {
        app.setError(safeMessage(reason));
        return;
      }
    }
    playback.command('pause');
    app.setTimeline(timeline);
    app.setError('');
  }
  function importIntoProject(files: LocalAsset[], failures: string[] = []) {
    const result = appendImportedMedia(m.t, app.assets, files, autoAppend);
    if (result.assets !== app.assets) app.setAssets(result.assets);
    if (result.timeline !== m.t) app.setTimeline(result.timeline);
    failures.push(...result.failures.map((item) => `${item.file}：${item.message}`));
    const { accepted, summary } = result;
    if (failures.length) {
      app.setError(
        safeMessage(
          `${accepted ? summary : ''}${failures[0]}${failures.length > 1 ? `（共 ${failures.length} 项异常）` : ''}`
        )
      );
    } else if (accepted) app.setNotice(result.notice);
  }
  async function importMedia(dropped?: File[]) {
    await app.withLocalFiles(async () => {
      const files: LocalAsset[] = [],
        failures: string[] = [];
      for (const source of dropped ?? [undefined]) {
        try {
          const file = await importLibraryMedia(source);
          if (file) files.push(file);
        } catch (error) {
          if (!source) throw error;
          failures.push(`${source.name}：${safeMessage(error)}`);
        }
      }
      importIntoProject(files, failures);
    });
  }
  async function startPreview() {
    const invalid = ownerDocument.querySelector<HTMLInputElement>('.workbench-properties input:invalid');
    if (invalid) {
      invalid.reportValidity();
      throw Error('请修正属性中的无效字段');
    }
    await app.startPreview(plan, candidateId);
  }
  const trackLocked = m.trackLocked;
  const singleEditable = !m.linkedSelection && m.selectedIds.length === 1;
  const ratioTarget =
    m.t.width * 16 === m.t.height * 9 ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
  const showingRatio = ratioPreview && !!delivery.options.size;
  const highlighted = app.editing.caption_style.word_mode === 'highlight';
  function toggleWords() {
    if (locked) return;
    app.setEditing((old) => ({
      ...old,
      caption_style: {
        ...old.caption_style,
        word_mode: highlighted ? 'sentence' : 'highlight',
        highlight_color: old.caption_style.highlight_color ?? captionHighlightColor,
      },
    }));
    if (!highlighted) {
      app.setSubtitles(true);
      if (!app.speech?.words.some((word) => word.level === 'token'))
        app.setNotice('暂无逐词时间，当前按整句显示。可使用本地转写获取词时间。');
    }
  }
  function splitSelected() {
    const clip = m.clip;
    if (!locked && singleEditable && !trackLocked && canSplit && app.timelineActive && clip)
      void app.run(async () => app.setTimeline(splitClip(m.t, clip.id, m.frame)));
  }
  const keyboard = useEditorShortcuts(
    {
      undo: history.undo,
      redo: history.redo,
      play: () => playback.command(playback.state.playing ? 'pause' : 'play'),
      frameBack: () => playback.command('step', -1),
      frameNext: () => playback.command('step', 1),
      save: () => void app.run(async () => projectActions.current?.save()),
      open: () => void app.run(async () => projectActions.current?.open()),
      new: () => void app.run(async () => projectActions.current?.create()),
      fit: () => setFitRequest((v) => v + 1),
      split: splitSelected,
      remove: () => {
        if (app.timelineActive && m.clip && !trackLocked && m.selectedIds.length === 1) m.remove(m.clip.id);
      },
    },
    locked
  );
  const previewTools = (
    <div className="stage-tools">
      <VideoScopes playback={playback} previewUrl={previewUrl} />
      <PreviewSettings
        fps={projectFps}
        value={app.previewSettings}
        onChange={app.setPreviewSettings}
        cache={previewCache}
        disabled={busy || !isDesktop}
      />
      {script && !empty && propertiesCollapsed && (
        <Button
          size="sm"
          variant="ghost"
          label="运镜"
          aria-expanded={motionOpen}
          onClick={() => setMotionOpen((value) => !value)}
        />
      )}
      {script && (
        <Button
          size="sm"
          variant="ghost"
          label="逐词高亮"
          aria-pressed={highlighted}
          disabled={locked || !app.editing.captions.length}
          onClick={toggleWords}
        />
      )}
      {!empty && (
        <Button
          size="sm"
          variant="ghost"
          title={showingRatio ? '恢复工程画幅' : '预览另一种画幅'}
          label={showingRatio ? '原画幅' : ratioTarget.width === 1080 ? '看竖版' : '看横版'}
          disabled={locked}
          onClick={() => {
            if (showingRatio) {
              delivery.update({ size: undefined, offset: 0.5 });
              setRatioPreview(false);
            } else {
              delivery.update({ size: ratioTarget, offset: 0.5 });
              setRatioPreview(true);
            }
          }}
        />
      )}
      <IconButton
        size="sm"
        variant="ghost"
        label={script ? '字幕样式' : '片段属性'}
        title={script ? '字幕样式' : '片段属性'}
        icon={<Icon name={script ? 'text' : 'gear'} size={16} />}
        onClick={() => showInspector(script ? 'captions' : 'properties')}
      />
    </div>
  );
  // 按主轨的真实剪点定位，叠化两端、空隙和全局变速共用输出帧映射。
  const editPoints = useMemo(() => {
    const timeline = previewApp.timeline;
    if (!timeline) return [];
    const track =
      timeline.tracks.find(
        (t) => t.kind === 'video' && !t.hidden && timeline.clips.some((c) => c.track === t.id && !c.disabled)
      ) ?? timeline.tracks.find((t) => t.kind === 'audio' && !t.muted);
    const fps = timeline.fps;
    const end = Math.max(0, Math.round(previewApp.timeMap.duration * fps) - 1);
    const edits = timeline.clips
      .filter((c) => !c.disabled && c.track === track?.id)
      .flatMap((c) => [c.start, c.start + c.duration])
      .map((frame) => Math.min(end, Math.round(previewApp.timeMap.toOutput(frame / fps) * fps)));
    return [...new Set([0, ...edits, end])].sort((a, b) => a - b);
  }, [previewApp.timeline, previewApp.timeMap]);
  return (
    <section
      ref={workspace}
      className="editor-workbench multitrack-editor studio-editor"
      data-motion={motionOpen && script && !focused && !empty && propertiesCollapsed}
      data-mixer={!!mixer && !plan && !focused}
      data-mode={script ? 'script' : 'canvas'}
      data-focus={focused}
      data-full={expanded && timelineVisible}
      data-timeline={timelineVisible}
      data-ai={assistantOpen}
      data-ai-large={assistantLarge && assistantOpen}
      data-drawer={drawer}
      data-export-panel={right === 'export' && !propertiesCollapsed}
      data-rail={railVisible}
      data-palette={paletteVisible}
      data-has-media={!empty}
      style={sizes}
      tabIndex={-1}
      onKeyDown={keyboard}
      onFocusCapture={history.onFocusCapture}
      onBlurCapture={history.onBlurCapture}
      onDragOver={(event) => {
        if (!isDesktop || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = locked ? 'none' : 'copy';
      }}
      onDrop={(event) => {
        if (!isDesktop || event.defaultPrevented || !event.dataTransfer.files.length) return;
        event.preventDefault();
        if (locked || app.page !== 'edit') return;
        const files = Array.from(event.dataTransfer.files);
        void app.run(() => importMedia(files));
      }}
    >
      <header className="workbench-toolbar" data-tauri-drag-region="true">
        <div className="studio-project">
          <img
            className="studio-logo"
            src="/lycheecut.png"
            alt="LycheeCut（荔剪）"
            title="LycheeCut（荔剪）"
          />
          <EditorProjectBar
            compact
            app={app}
            disabled={Boolean(plan)}
            pauseSave={
              interacting ||
              reviewing ||
              assistantPending ||
              Boolean(whole.progress || whole.result || localMedia.open || voiceover)
            }
            actionsRef={projectActions}
          />
        </div>
        <nav className="editing-modes" aria-label="剪辑模式">
          <button type="button" aria-pressed={!script} onClick={() => chooseMode('canvas')}>
            <Icon name="film" size={16} />
            沉浸画布
          </button>
          <button type="button" aria-pressed={script} onClick={() => chooseMode('script')}>
            <Icon name="text" size={16} />
            文稿精剪
          </button>
        </nav>
        <div className="studio-actions">
          <Button
            size="sm"
            className="focus-stage"
            aria-label={focused ? '退出专注' : '专注预览'}
            title={focused ? '退出专注' : '专注预览'}
            variant="ghost"
            icon={<Icon name={focused ? 'min' : 'expand'} size={16} />}
            label={focused ? '退出专注' : '专注预览'}
            onClick={() => setFocused(!focused)}
          />
          <div className="workbench-actions" role="group" aria-label="剪辑操作">
            <WorkspaceMenu
              cursors={cursors}
              layout={{
                ...workspaceLayout,
                panels: {
                  ...panels,
                  media: { ...panels.media, visible: railVisible || (!libraryCollapsed && !script) },
                  transcript: { ...panels.transcript, visible: !libraryCollapsed && left === 'transcript' },
                  properties: { ...panels.properties, visible: !propertiesCollapsed || paletteVisible },
                  ai: { ...panels.ai, visible: assistantOpen },
                },
              }}
              onToggle={togglePanel}
              onFocus={(id: WorkspacePanelId | null) => {
                if (id === 'ai') {
                  setAssistantOpen(true);
                  setAssistantLarge(true);
                  return;
                }
                if (id === 'timeline') {
                  chooseMode('canvas');
                  setExpanded(true);
                }
                if (!id) {
                  setAssistantLarge(false);
                  setFocused(false);
                  setExpanded(true);
                }
                updateWorkspaceLayout(focusWorkspacePanel(workspaceLayout, id));
              }}
              onReset={() => {
                if (plan) {
                  app.setNotice('请先处理预览中的候选。');
                  return;
                }
                chooseMode('canvas');
                setExpanded(true);
                updateWorkspaceLayout(defaultWorkspaceLayout());
              }}
            />
          </div>
          <Button
            data-cursor-origin="ai"
            ref={assistantLauncher}
            size="sm"
            variant={assistantOpen ? 'secondary' : 'ghost'}
            icon={<Icon name="spark" size={15} />}
            className="studio-assistant-trigger"
            label="AI 剪辑"
            aria-expanded={assistantOpen}
            aria-controls={panelId + '-assistant'}
            onClick={() => setAssistantOpen(!assistantOpen)}
          />
          <div className="export-queue-launcher">
            <IconButton
              label="导出任务"
              title={background.count ? '后台任务 ' + background.count + ' 项' : '导出任务与历史'}
              variant="ghost"
              size="sm"
              icon={<Icon name="list" size={17} />}
              onClick={() => background.open('queue')}
            />
            {background.count > 0 ? (
              <span aria-label={'未完成 ' + background.count + ' 项'}>{background.count}</span>
            ) : (
              background.failed > 0 && <span aria-label="有未完成的导出记录">!</span>
            )}
          </div>
          <Button
            size="sm"
            variant="primary"
            icon={<Icon name="upload" />}
            label={app.renderMode === 'export' ? '导出中' : '导出'}
            disabled={Boolean(plan) || empty}
            onClick={() => showInspector('export')}
          />
        </div>
        {chrome}
      </header>
      <div
        className={`workbench-panels${libraryCollapsed ? ' library-collapsed' : ''}${propertiesCollapsed ? ' properties-collapsed' : ''}`}
      >
        {railVisible && (
          <CanvasRail
            canImport={isDesktop && !locked}
            onImport={() => void app.run(importMedia)}
            app={previewApp}
            editing={m}
            playback={playback}
            locked={locked}
            onOpen={(slot) => {
              showLibrary('media');
              if (slot) setReveal({ slot, frame: 0 });
            }}
            onReview={openWholePanel}
          />
        )}
        {paletteVisible && !empty && (
          <CameraPalette
            app={previewApp}
            editing={m}
            locked={locked}
            onDetails={() => showInspector('properties')}
            onMixer={openMixer}
          />
        )}
        {narrow && drawer && (
          <button className="studio-shade" aria-label="收起侧栏" onClick={() => setDrawer(undefined)} />
        )}
        <aside className="workbench-library" inert={libraryCollapsed} hidden={libraryCollapsed}>
          <div className="studio-panel-tabs" hidden={script}>
            <Tabs
              label="剪辑素材面板"
              disabled={Boolean(plan) || reviewing || !!whole.progress}
              size="sm"
              value={left}
              onChange={(next) => {
                if (left === 'whole') whole.stopLoop();
                if (next === 'whole' && left !== 'whole') wholeReturnLeft.current = left;
                showLibrary(next);
              }}
              panelId={panelId + '-library'}
              items={smartEditPanelTabs}
            />
            <IconButton
              size="sm"
              variant="ghost"
              label="收起素材栏"
              title="收起素材栏"
              icon={<Icon name="x" size={16} />}
              onClick={() => setDrawer(undefined)}
            />
          </div>
          <div
            className="workbench-scroll"
            ref={libraryScroll}
            tabIndex={-1}
            id={panelId + '-library'}
            role="tabpanel"
          >
            {(left === 'whole' || plan) && (
              <TimelineReview
                review={review}
                selection={reviewScope}
                candidate={Boolean(plan)}
                playback={playback}
                ready={canSplit && !busy && !switching && Boolean(previewUrl)}
                showStop={left !== 'whole'}
              />
            )}
            {left === 'whole' && (
              <>
                <WholeEdit
                  key={whole.result?.id}
                  editor={whole}
                  app={app}
                  onCaption={selectCaption}
                  busy={busy}
                  back={() => showLibrary(wholeReturnLeft.current)}
                />
              </>
            )}
            <div className="script-document" hidden={!script}>
              <TranscriptPanel
                onApplied={cursors.onApplied}
                visible={script && !focused}
                key={activeTimelineId}
                previewReady={canSplit && !switching && Boolean(previewUrl)}
                preview={preview}
                previewed={plan}
                busy={busy}
                selected={marked}
                setSelected={setMarked}
                app={app}
                playback={playback}
                locked={locked}
                selectedId={captionId}
                onSelect={selectCaption}
              />
            </div>
            {left === 'media' && !libraryCollapsed && (
              <>
                <div className="workbench-media-imports">
                  <BusyButton
                    className="button small secondary"
                    disabled={locked || !isDesktop}
                    onClick={() => app.run(importMedia)}
                  >
                    <Icon name="plus" />
                    导入素材
                  </BusyButton>
                </div>
                <LocalMediaButton controller={localMedia} />
                {!isDesktop && <p className="helper">本地素材请在桌面应用中导入。</p>}
                <label className="check">
                  <Input
                    type="checkbox"
                    disabled={locked}
                    checked={autoAppend}
                    onChange={(event) => setAutoAppend(event.target.checked)}
                  />
                  导入后自动加入轨道
                </label>
                <MediaLibrary
                  reveal={reveal}
                  onRevealed={() => setReveal(undefined)}
                  playheadFrame={m.frame}
                  onPreview={setSourcePreview}
                  selected={sourceSelection}
                  onSelect={(selection) => {
                    setSourceSelection(selection);
                    if (!selection) setSourceMonitorOpen(false);
                  }}
                  onMonitor={(selection) => {
                    setSourceSelection(selection);
                    setSourceMonitorOpen(true);
                    if (narrow) setDrawer(undefined);
                    setMonitorView('source');
                    playback.command('pause');
                  }}
                  app={app}
                  locked={locked}
                  onAdd={(slot) => {
                    const asset = app.assets[slot];
                    if (asset)
                      void app.run(async () => {
                        m.add(asset);
                      });
                  }}
                  onReference={(slot) => {
                    setReferencedAssets((old) => (old.includes(slot) ? old : [...old, slot]));
                    app.setNotice('已把素材加入本轮 AI 上下文。');
                  }}
                />
              </>
            )}
          </div>
        </aside>
        {!libraryCollapsed && !script && !narrow && (
          <WorkspaceDivider
            side="left"
            min={240}
            max={maxSide}
            value={leftWidth}
            onChange={(value) => resizePanel('media', value)}
          />
        )}
        <section
          className="workbench-preview"
          aria-label="预览画面"
          data-monitor-view={dualMonitor ? monitorView : undefined}
        >
          <div className="preview-caption" hidden={focused || (!script && !plan && !dualMonitor)}>
            {dualMonitor && (
              <div className="monitor-switch" role="group" aria-label="监视器布局">
                <Button
                  size="sm"
                  variant="ghost"
                  label="源素材画面"
                  aria-pressed={monitorView === 'source'}
                  onClick={() => {
                    playback.command('pause');
                    setMonitorView('source');
                  }}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  label="节目画面"
                  aria-pressed={monitorView === 'program'}
                  onClick={() => setMonitorView('program')}
                />
              </div>
            )}
            <div className="stage-title">
              {plan ? (
                <Button
                  size="sm"
                  variant="secondary"
                  label="方案预览 · 未应用"
                  onClick={() => {
                    if (whole.active) openWholePanel();
                    else chooseMode('script');
                  }}
                />
              ) : (
                <span>
                  {m.t.width} × {m.t.height} · {projectFps} fps
                </span>
              )}
            </div>
            {!focused && (script || plan) && previewTools}
          </div>
          <div className={dualMonitor ? 'monitor-deck' : 'program-deck'}>
            {dualMonitor && sourceAsset && sourceSelection && (
              <div className="workbench-source-monitor">
                <SourceMonitor
                  key={sourceSelection.assetId + ':' + sourceFps}
                  asset={sourceAsset}
                  workspaceId={app.editorProject.workspaceId}
                  fps={sourceFps}
                  selection={sourceSelection}
                  locked={locked}
                  paused={monitorView === 'program' || playback.state.playing}
                  onSeek={setSourceFrame}
                  onMark={setSourceMark}
                  onPlay={() => {
                    playback.command('pause');
                    setMonitorView('source');
                  }}
                  onClose={() => setSourceMonitorOpen(false)}
                />
              </div>
            )}
            <div className="studio-monitor" aria-label={dualMonitor ? '节目监视器' : undefined}>
              <div className="preview-picture">
                {previewUrl &&
                  app.previewSettings &&
                  !playback.state.loadedUrl &&
                  !playback.state.error &&
                  !playback.captionError && (
                    <div className="preview-media-wait" role="status">
                      <Spinner size={14} />
                      {previewStatus}
                    </div>
                  )}
                {((right === 'export' && !propertiesCollapsed) || showingRatio) &&
                  !focused &&
                  !plan &&
                  delivery.video &&
                  !delivery.problem &&
                  previewUrl && (
                    <DeliveryOverlay state={delivery} frame={playback.state.frame} disabled={locked} />
                  )}
                {sourcePreview &&
                  !dualMonitor &&
                  !plan &&
                  !playback.state.playing &&
                  left === 'media' &&
                  !libraryCollapsed && (
                    <div className="studio-source">
                      <img src={sourcePreview.url} alt={sourcePreview.name} />
                      <span>
                        源素材 · {sourcePreview.name} · {sourcePreview.time.toFixed(2)} 秒
                      </span>
                    </div>
                  )}
                {previewUrl &&
                  !plan &&
                  !focused &&
                  right === 'graphics' &&
                  !propertiesCollapsed &&
                  !playback.state.playing &&
                  selectedGraphic &&
                  !selectedGraphic.disabled &&
                  m.frame >= selectedGraphic.start &&
                  m.frame < selectedGraphic.start + selectedGraphic.duration && (
                    <GraphicOverlay
                      app={app}
                      layer={selectedGraphic}
                      frame={m.frame}
                      locked={locked}
                      writing={writingPath}
                    />
                  )}
                {previewUrl ? (
                  <iframe
                    key={playback.url}
                    ref={playback.iframe}
                    src={playback.url}
                    title="剪辑画面预览"
                    sandbox="allow-scripts allow-same-origin"
                    allow="autoplay"
                    onLoad={playback.sync}
                  />
                ) : (
                  <div className="preview-empty">
                    {candidateProblem ? (
                      <p role="alert">{candidateProblem}</p>
                    ) : previewKey && app.previewFailureKey === previewKey ? (
                      <>
                        <p role="alert">
                          {app.previewSettings?.proxy
                            ? '代理预览未完成，可关闭代理或重试。'
                            : '预览未完成，请检查素材后重试。'}
                        </p>
                        <Button size="sm" disabled={busy} onClick={() => void app.run(startPreview)}>
                          重试预览
                        </Button>
                      </>
                    ) : (app.previewStarting || app.activeTask) && app.renderMode === 'preview' ? (
                      <>
                        <Spinner size={28} />
                        <p role="status">{previewStatus}</p>
                      </>
                    ) : empty ? (
                      <>
                        <span className="import-symbol" aria-hidden="true">
                          <Icon name="film" size={27} />
                        </span>
                        <strong>{library.length ? '从素材库加入轨道' : '拖入视频、图片或音频'}</strong>
                        <p>
                          {library.length
                            ? '在素材库挑选镜头，再点击「上轨」'
                            : autoAppend
                              ? '导入后将自动加入对应轨道'
                              : '导入后可从素材库手动加入轨道'}
                        </p>
                        <BusyButton
                          className="button primary"
                          disabled={locked || !isDesktop}
                          onClick={() => app.run(importMedia)}
                        >
                          <Icon name="plus" />
                          导入素材
                        </BusyButton>
                        {library.length > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            label="打开素材库"
                            onClick={() => showLibrary('media')}
                          />
                        )}
                      </>
                    ) : (
                      <>
                        <strong>多轨画面预览</strong>
                        <p>
                          {plan ? '请在播放栏加载方案预览。' : app.previewProblem || '素材就绪后自动预览。'}
                        </p>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
          {!plan && app.previewUrl && app.previewProblem && (
            <p className="preview-error" role="status">
              {app.previewProblem}
            </p>
          )}
          {playback.captionError && (
            <div className="preview-error" role="alert">
              字幕更新失败，请重新加载预览。
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || app.previewStarting}
                onClick={() => void app.run(startPreview)}
              >
                重新加载预览
              </Button>
            </div>
          )}
          {playback.state.error && (
            <div className="preview-error" role="alert">
              {playback.state.error}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || app.previewStarting}
                onClick={() => playback.seek(playback.state.frame)}
              >
                从这里重新加载
              </Button>
            </div>
          )}
          <PlaybackBar
            editPoints={editPoints}
            metadata={m.t.width + ' × ' + m.t.height + ' · ' + m.t.fps + ' fps'}
            tools={!script && !focused && !plan ? previewTools : undefined}
            playback={playback}
            refresh={() => app.run(startPreview)}
            disabled={busy || !isDesktop || empty}
            preparing={Boolean(
              (app.previewStarting || app.activeTask) && app.renderMode === 'preview' && !app.previewUrl
            )}
          />
        </section>
        {!propertiesCollapsed && !narrow && (
          <WorkspaceDivider
            side="right"
            min={240}
            max={maxSide}
            value={rightWidth}
            onChange={(value) => resizePanel('properties', value)}
          />
        )}
        <aside
          className="workbench-properties"
          inert={Boolean(plan) || propertiesCollapsed}
          hidden={propertiesCollapsed}
        >
          <div className="studio-panel-tabs">
            <Tabs
              label="剪辑属性面板"
              value={right}
              onChange={showInspector}
              panelId={panelId + '-properties'}
              size="sm"
              items={[
                { value: 'properties', label: '片段' },
                { value: 'graphics', label: '图文' },
                { value: 'captions', label: '字幕' },
                { value: 'export', label: '导出设置' },
              ]}
            />
            <IconButton
              label="收起属性"
              size="sm"
              variant="ghost"
              icon={<Icon name="x" size={16} />}
              onClick={() => setDrawer(undefined)}
            />
          </div>
          <div
            className="workbench-scroll"
            ref={propertiesScroll}
            tabIndex={-1}
            id={panelId + '-properties'}
            role="tabpanel"
          >
            {right === 'properties' && (
              <MultitrackProperties
                app={app}
                onReframeCopy={
                  switchingBlocked
                    ? undefined
                    : (timeline, ratio) => {
                        const base = '重构 ' + ratio;
                        let name = base;
                        for (let index = 2; timelineTabs.some((tab) => tab.name === name); index++)
                          name = base + ' · ' + index;
                        switchTimeline(crypto.randomUUID(), { timeline, name, copyCurrent: true });
                      }
                }
                editing={m}
                onSplit={canSplit && singleEditable && !trackLocked ? splitSelected : undefined}
                locked={locked || trackLocked}
              />
            )}
            {right === 'graphics' && (
              <GraphicsWorkspace
                app={app}
                selected={graphicId}
                writing={writingPath}
                setWriting={setWritingPath}
                onSelect={selectGraphic}
                playheadFrame={m.frame}
                locked={locked}
              />
            )}
            {right === 'captions' && (
              <CaptionEditor
                app={app}
                playback={playback}
                locked={locked}
                selectedId={captionId}
                languageSelection={languageSelection}
                onSelected={(id) => {
                  setLanguageSelection(undefined);
                  setCaptionId(id);
                }}
              />
            )}
            {right === 'export' && (
              <ExportPanel
                background={background}
                app={app}
                state={delivery}
                disabled={locked}
                showCaptions={() => showInspector('captions')}
                qualityMessage={quality.message}
                onLocateQuality={quality.locate}
                onSuggestQuality={quality.suggest}
              />
            )}
          </div>
        </aside>
        <div className="smart-edit-assistant-dock" hidden={!assistantOpen}>
          <section
            id={panelId + '-assistant'}
            className="smart-edit-assistant-dock-panel"
            data-editor-shortcuts="off"
            aria-labelledby={panelId + '-assistant-title'}
            hidden={!assistantOpen}
          >
            <header className="smart-edit-assistant-dock-header">
              <div className="smart-edit-assistant-dock-title">
                <span className="smart-edit-assistant-dock-icon" aria-hidden="true">
                  <Icon name="spark" size={16} />
                </span>
                <strong id={panelId + '-assistant-title'}>AI 试剪</strong>
              </div>
              <IconButton
                size="sm"
                variant="ghost"
                label={assistantLarge ? '返回文稿' : '展开 AI 剪辑'}
                title={assistantLarge ? '返回文稿' : '展开 AI 剪辑'}
                icon={<Icon name={assistantLarge ? 'min' : 'expand'} size={15} />}
                onClick={() => setAssistantLarge((value) => !value)}
              />
              <IconButton
                size="sm"
                variant="ghost"
                label="缩小 AI 剪辑"
                title="缩小 AI 剪辑"
                icon={<Icon name="x" size={16} />}
                onClick={() => {
                  setAssistantOpen(false);
                  window.requestAnimationFrame(() => assistantLauncher.current?.focus());
                }}
              />
            </header>
            <div className="smart-edit-assistant-dock-body">
              <LocalEditAssistant
                intent={intent}
                onPending={setAssistantPending}
                key={JSON.stringify([app.editorProject.generation, activeTimelineId])}
                timelineId={activeTimelineId}
                playheadFrame={m.frame}
                app={app}
                referencedAssets={referencedAssets}
                onClearReferences={() => setReferencedAssets([])}
                active={assistantOpen}
                previewed={plan}
                previewReady={canSplit && !switching && Boolean(previewUrl)}
                selection={assistantSelection}
                seek={playback.seek}
                openSource={(source) => {
                  setSourceSelection(source);
                  setSourceMonitorOpen(true);
                  setMonitorView('source');
                  playback.command('pause');
                  chooseMode('canvas');
                  if (!narrow) showLibrary('media');
                }}
                locked={busy}
                previewing={Boolean(plan)}
                preview={preview}
                applied={(committed, hint) => {
                  cursors.onApplied(committed, hint);
                  preview();
                  m.setSelected('');
                  setCaptionId('');
                  setMarked([]);
                }}
              />
            </div>
          </section>
        </div>
        {mixer && !plan && !focused && (
          <AudioMixer
            key={activeTimelineId}
            app={app}
            editing={m}
            playback={playback}
            locked={locked}
            onClose={closeMixer}
            focusTrackId={mixer.trackId}
          />
        )}
      </div>
      {voiceover && <Voiceover app={app} {...voiceover} onClose={() => setVoiceover(undefined)} />}
      {sequencePanel && app.timeline && (
        <SequencePanel
          choices={choices}
          instances={app.timeline.nested ?? []}
          fps={sourceFps}
          frame={m.frame}
          selected={sequencePanel.id}
          locked={switchingBlocked}
          onChange={changeSequences}
          onEnter={enterSequence}
          onClose={() => setSequencePanel(undefined)}
        />
      )}
      {multicamOpen && app.timeline && (
        <MulticamWorkspace
          app={app}
          locked={switchingBlocked}
          onClose={() => setMulticamOpen(false)}
          onCreate={(timeline) =>
            switchTimeline(crypto.randomUUID(), { timeline, name: '多机位 ' + (timelineTabs.length + 1) })
          }
        />
      )}
      <EditCursors key={activeTimelineId} controller={cursors} workspace={workspace} timeMap={app.timeMap} />
      <LocalMediaImport controller={localMedia} projectName={app.editorProject.name} />
      {background.sheet === 'batch' && (
        <BatchExport
          app={app}
          state={delivery}
          busy={background.busy}
          error={background.issue}
          onSubmit={(items) => void background.submit(items)}
          onClose={background.close}
        />
      )}
      {(background.sheet === 'queue' || background.sheet === 'history') && (
        <ExportQueue
          snapshot={background.queue.snapshot}
          loading={background.queue.loading}
          busy={background.busy}
          error={background.queue.error}
          onAction={background.queue.action}
          onClose={background.close}
          onRefresh={background.queue.refresh}
          history={background.sheet === 'history'}
        />
      )}
      <div className="studio-context" hidden={focused}>
        {timelineTabs.length > 0 && (
          <TimelineTabs
            key={app.editorProject.generation}
            tabs={timelineTabs}
            activeId={activeTimelineId}
            disabled={switchingBlocked}
            onSelect={switchTimeline}
            onCreate={() => switchTimeline(crypto.randomUUID(), true)}
            onBlank={() =>
              switchTimeline(crypto.randomUUID(), {
                name: '时间线 ' + (timelineTabs.length + 1),
                timeline: { ...emptyTimeline(sourceFps), width: m.t.width, height: m.t.height },
              })
            }
            onRename={(name) => {
              if (!switchingBlocked)
                app.setTimelineBook({
                  ...app.timelineBook,
                  tabs: timelineTabs.map((tab) => (tab.id === activeTimelineId ? { ...tab, name } : tab)),
                });
            }}
            parent={parentTab?.name}
            onReturn={() => {
              if (parentTab) switchTimeline(parentTab.id, false, parents.slice(0, -1));
            }}
          />
        )}
        <div className="studio-context-tools">
          {(!railVisible || script) && (
            <Button
              variant="ghost"
              size="sm"
              label="素材库"
              icon={<Icon name="film" size={16} />}
              onClick={() => showLibrary('media')}
            />
          )}
          {script && <Button variant="ghost" size="sm" label="审片" onClick={openWholePanel} />}
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="video" size={15} />}
            label="多机位"
            disabled={switchingBlocked}
            onClick={() => {
              playback.command('pause');
              setMulticamOpen(true);
            }}
          />
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="layers" size={15} />}
            label="嵌套序列"
            disabled={switchingBlocked}
            onClick={() => editSequences()}
          />
          <Button
            variant="ghost"
            size="sm"
            label="图文"
            disabled={locked}
            icon={<Icon name="text" size={15} />}
            aria-pressed={right === 'graphics' && !propertiesCollapsed}
            onClick={() => selectGraphic(graphicId)}
          />
          <Button
            size="sm"
            variant="ghost"
            label="调音台"
            className="studio-mixer-trigger"
            icon={<Icon name="mixer" size={16} />}
            aria-pressed={!!mixer}
            disabled={!mixer && (locked || (!app.timeline?.clips.length && !app.timeline?.nested?.length))}
            onClick={() => (mixer ? closeMixer() : openMixer(m.clip?.track))}
          />
          <BusyButton
            className="button small ghost"
            disabled={switchingBlocked}
            onClick={() => app.run(openTemplates)}
          >
            <Icon name="layers" />
            {app.templateChosen ? '模板剪辑' : '选择模板'}
          </BusyButton>
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="spark" />}
            label="压缩停顿"
            disabled={locked || assistantPending || !isDesktop || !m.t.clips.length}
            onClick={() =>
              void whole
                .start(12, undefined, async () => undefined)
                .catch((reason) => whole.setError(safeMessage(reason)))
            }
          />
          <McpSharing
            localMedia={localMedia}
            editor={whole}
            blocked={busy || assistantPending || interacting || Boolean(whole.progress)}
            app={app}
            scope={reviewScope}
            previewing={Boolean(plan)}
            projectActions={projectActions}
          />
        </div>
      </div>
      {timelineVisible && expanded && (
        <WorkspaceDivider
          side="bottom"
          min={170}
          max={maxHeight}
          value={timelineHeight}
          onChange={(value) => resizePanel('timeline', value)}
        />
      )}
      <div className="studio-timeline" hidden={!timelineVisible}>
        <div className="studio-overview" hidden={expanded}>
          <div className="overview-actions">
            <TimelineHistory history={history} locked={locked} />
            <Button
              variant="ghost"
              size="sm"
              icon={<Icon name="layers" size={16} />}
              label="展开多轨"
              onClick={() => setExpanded(true)}
            />
          </div>
          {!timelineVisible || expanded ? null : empty ? (
            <div className="overview-empty">将素材加入轨道后，在这里浏览全片</div>
          ) : (
            <TimelineOverview app={previewApp} playback={playback} script={script} enabled />
          )}
        </div>
        <div className="studio-tracks" hidden={!expanded}>
          <EditorTimeline
            cachedRanges={previewCache.ranges}
            sequences={{
              choices,
              locked: switchingBlocked,
              onChange: changeSequences,
              onSelect: editSequences,
              onEnter: enterSequence,
              onExtract: convertCompound,
            }}
            selectedGraphic={graphicId}
            onGraphic={selectGraphic}
            languageSelection={languageSelection}
            onLanguageCaption={(selection, startSeconds) => {
              if (locked) return;
              m.setSelected('');
              setCaptionId('');
              setLanguageSelection(selection);
              showInspector('captions');
              playback.command('pause');
              if (playback.state.ready) playback.seek(Math.ceil(startSeconds * projectFps - 1e-6));
            }}
            visible={timelineVisible && expanded}
            onProperties={(section) => {
              showInspector('properties');
              setInspectorTarget({ section });
            }}
            onReveal={(slot, frame) => {
              showLibrary('media');
              setReveal({ slot, frame });
            }}
            onAssistant={(request) => {
              setMarked([]);
              setIntent(request);
              setAssistantOpen(true);
            }}
            onBeat={assistantPending || reviewing ? undefined : (clipId) => setBeatRequest({ clipId })}
            onRangeExport={() => {
              delivery.update({ rangeOnly: true });
              showInspector('export');
            }}
            onMixer={openMixer}
            onVoiceover={(trackId) => {
              playback.command('pause');
              setVoiceover({ trackId, frame: m.frame });
            }}
            historyControls={
              <>
                <TimelineHistory history={history} locked={locked} />
                <Button
                  size="sm"
                  variant="ghost"
                  label="收起多轨"
                  title="收起多轨，切换到简览"
                  aria-label="收起多轨"
                  className="timeline-fold"
                  icon={<Icon name="min" size={15} />}
                  onClick={() => setExpanded(false)}
                />
                <BeatCuts
                  request={beatRequest}
                  app={app}
                  editing={m}
                  locked={locked || assistantPending || reviewing}
                />
              </>
            }
            onSplit={canSplit && singleEditable && !trackLocked ? splitSelected : undefined}
            selectedCaption={captionId}
            onCaption={selectCaption}
            fitRequest={fitRequest}
            app={previewApp}
            playback={playback}
            editing={m}
            selected={null}
            select={() => {}}
            locked={locked}
            visuals={(item, kind, start, end, px) => (
              <MediaVisuals
                item={item}
                kind={kind}
                start={start}
                end={end}
                px={px}
                enabled={app.page === 'edit' && !locked && timelineVisible && expanded}
                paused={playback.state.playing || playback.state.target !== null}
                playhead={playback.state.frame / projectFps}
              />
            )}
          />
        </div>
      </div>
    </section>
  );
}

export default function SmartEdit(props: {
  chrome?: ReactNode;
  app: EditorController;
  openJobs: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  useHeadlessHandoff(props.app);
  return props.app.timelineActive ? (
    <MultitrackWorkspace key={props.app.editorProject.generation} {...props} />
  ) : (
    <TemplateWorkspace app={props.app} />
  );
}
