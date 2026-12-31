// 统一管理桌面会话、剪辑工程、素材和本机预览导出。
import { withCaptionWords } from '@/components/CaptionEditor/lib/captionWords';
import { exportExtension, type Delivery } from '@/domain/delivery';
import { initialTimelineBook, resolveSequences, type RenderTimeline } from '@/domain/timelineBook';
import { emptyMediaCatalog, readMediaCatalog } from '@/domain/mediaCatalog';
import { parseQuality, type QualityReport } from '@/domain/exportQuality';
import {
  movieEvidence,
  pruneEditReceipts,
  sameExport,
  type MovieTarget,
  type ExportScope,
  type OperationReceipts,
} from '@/domain/editReceipts';
import type { McpActivity } from '@/domain/editorControl';
import type { McpExport } from '@/pages/smartEdit/lib/editorController';
import { normalizeEditing, reanchorTemplate } from '../../../packages/renderer/runtime/editing.js';
import { resolveTemplateCanvas } from '../../../packages/renderer/runtime/time-values.js';
import { createTimeMap } from '../../../packages/renderer/runtime/automation.js';
import { GEMINI_LINEART_ID } from '../../../packages/templates/gemini-lineart/assets/scene-data.js';
import { templateResume, type TemplateAttempt } from '@/domain/exportResume';
import { subtitleReview, transcriptSource, type MultitrackTimeline } from '@/domain/multitrack';
import {
  projectSpeech,
  readSpeech,
  speechSources,
  templateWordUpdate,
  type SourceSpeech,
} from '@/domain/timelineSpeech';
import { runScopedMedia } from '@/lib/scopedMedia';
import { useConfirm } from '@/components/Confirm';
import type { SmartEditDraft } from '@/smartEditDraft';
import type { AnalysisActivity } from '@/smartEditApply';
import {
  bindTimelineAssets,
  timelineFrames,
  validateGraphics,
  emptyTimeline,
  isTimelineFps,
  timelineLimits,
  type Timeline,
} from '@/domain/timeline';
import { validClipOverlaps } from '../../../packages/renderer/runtime/timelineBounds.js';
import { accepts, keepLibraryName, relinkLibraryAsset, retainMedia } from '@/lib/editorMedia';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { validateParams } from '@/editorParams';
import { bundledTemplates, defaultTemplate, genericParams, templateDefaults } from '@/templates';
import type { TemplateSelection, TemplateManifest } from '@/templates';
import type { ChangeEvent } from 'react';
import { ApiError, defaultApi, apiUrl, request, unwrapList, safeMessage } from '@/api';
import type { Asset, Job, Model, PublicConfig, User } from '@/api';
import { invoke, rendererAssets, isDesktop, segmentProgress } from '@/native';
import { startOwnedRender, listenOwnedRender, cancelOwnedRender, getMediaOwner } from '@/mediaTasks';
import {
  matchesSource,
  missingSourceSlots,
  prepareSmartEditResult,
  requiredSourceSlots,
} from '@/smartEditResult';
import type { SmartEditSource } from '@/smartEditResult';
import type { ComposeTask, LocalAsset, RenderEvent } from '@/native';
import { useEditorProject } from './useEditorProject';
import type { EditorSnapshot } from './useEditorProject';
import { useStorage } from './useStorage';
import type { ActiveLogin } from './useLoginSession';
import { previewProcessKey, type PreviewSettings } from '@/lib/previewPolicy';
import { captureTemplate, restoreTemplateAssets, templateKey } from '@/domain/templateDrafts';
import type { TemplateDraft } from '@/domain/templateDrafts';
import { hasVisibleWorkspace, observeWorkspaceDocuments } from './useWorkspaceDocument';
const initialParams = {
  topic: '',
  intro_sec: 1.6,
  pip_side: 'right',
  focus_x: 50,
  focus_y: 30,
  color_accent: '#FF7A45',
  color_ink: '#1F2430',
  color_paper: '#FBF7EE',
  subtitles_enabled: false,
  cues: '',
  scenes: [],
};
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
type TimelineExportTarget = {
  scope: ExportScope;
  sourceFps: Timeline['fps'];
  fingerprint: string;
  delivery?: Delivery;
  path: string;
  frames: number;
};
type TimelineExportAttempt = TimelineExportTarget & {
  taskId?: string;
  progress?: ReturnType<typeof segmentProgress>;
  cancelling?: boolean;
  stopped?: 'cancelled' | 'failed';
};
type MovieFile = { path: string; expected: string; scope: ExportScope };
type ExportQuality = {
  report: QualityReport;
  source?: MovieFile & {
    taskId: string;
    fingerprint: string;
    endFrame: number;
    outputId?: string;
  };
};

// 只使用实际提交的选区与编码参数。面板在导出完成后会重置，不能从当前选项反推成片范围。
function qualityForResult(
  target: TimelineExportTarget,
  event: RenderEvent,
  report: QualityReport,
  outputId?: string
): ExportQuality | undefined {
  const { scope, fingerprint, path, delivery, frames } = target;
  const { profile, start = 0, end = frames } = delivery ?? {};
  const fps = profile?.kind === 'video' ? profile.fps : target.sourceFps;
  if (
    !event.task_id ||
    event.output !== path ||
    !/\.(mp4|mov)$/i.test(path) ||
    !('verifiedSha256' in event) ||
    typeof event.verifiedSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(event.verifiedSha256) ||
    (profile && profile.kind !== 'video') ||
    report.fps !== fps ||
    report.offset !== start ||
    end > frames ||
    end <= start ||
    event.verifiedFrames !== Math.max(1, Math.round(((end - start) * fps) / target.sourceFps))
  )
    return;
  return {
    report,
    source: {
      taskId: event.task_id,
      path,
      expected: event.verifiedSha256,
      scope,
      fingerprint,
      endFrame: end,
      outputId,
    },
  };
}
export type Page = 'edit';
export function useAppController(
  login: ActiveLogin,
  changeAccount: (change: () => Promise<void>, action?: 'login' | 'logout') => Promise<void>,
  editorVisibleInOtherWindow = false
) {
  const operationReceipts = useMemo<OperationReceipts>(() => new Map(), [login.workspace.id, login.token]);
  useEffect(() => {
    const timer = setInterval(() => pruneEditReceipts(operationReceipts), 60000);
    return () => {
      clearInterval(timer);
      operationReceipts.clear();
    };
  }, [operationReceipts]);
  const aiDraftStore = useRef(new Map<string, SmartEditDraft>()).current;
  const [page, setPage] = useState<Page>('edit');
  const apiBase = defaultApi;
  const [user, setUser] = useState<User | null>(null);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [codeWait, setCodeWait] = useState(0);
  const [loginOpen, setLoginOpen] = useState(false);
  const [serverConfig, setServerConfig] = useState<PublicConfig | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(login.workspace.message);
  const changeAccountRef = useRef(changeAccount);
  changeAccountRef.current = changeAccount;
  const { token } = login;
  const loginRef = useRef(login);
  loginRef.current = login;
  const [busy, setBusy] = useState(false);
  const pendingActions = useRef(0);
  const [timelineBook, setTimelineBook] = useState(initialTimelineBook);
  const [timelineActive, setActiveMode] = useState(true);
  const [timeline, setTimeline] = useState<MultitrackTimeline | undefined>(emptyTimeline);
  const [assets, setAssets] = useState<Record<string, LocalAsset>>({});
  const [catalogDraft, setMediaCatalog] = useState(emptyMediaCatalog);
  const mediaCatalog = useMemo(
    () =>
      readMediaCatalog(
        catalogDraft,
        Object.values(assets).map((file) => file.asset_id)
      ),
    [assets, catalogDraft]
  );
  const [template, setTemplate] = useState<TemplateSelection>(defaultTemplate);
  const [templateChosen, setTemplateChosen] = useState(false);
  const [templateDrafts, setTemplateDrafts] = useState<Record<string, TemplateDraft>>({});
  const [transcript, setTranscript] = useState('');
  const [paramsText, setParamsText] = useState(pretty(initialParams));
  const [subtitles, setSubtitles] = useState(false);
  const [profile, setProfile] = useState<'light' | 'balanced' | 'fast'>('balanced');
  const [aiSource, setAiSource] = useState<SmartEditSource>();
  const [editing, setEditing] = useState(() => normalizeEditing());
  const projectFps = timelineActive ? (timeline?.fps ?? 30) : 30;
  const sourceDuration =
    timelineActive && timeline
      ? timelineFrames(timeline) / projectFps
      : assets[template.manifest.duration.slot || 'main']?.duration || 0;
  const mappedDuration = Math.max(
    0,
    Math.min(timelineActive ? timelineLimits.projectSeconds : timelineLimits.assetSeconds, sourceDuration)
  );
  const timeMap = useMemo(
    () => createTimeMap(editing.automation, mappedDuration, projectFps),
    [editing.automation, mappedDuration, projectFps]
  );
  const identityMap = useMemo(
    () => createTimeMap(undefined, mappedDuration, projectFps),
    [mappedDuration, projectFps]
  );
  function viewParams() {
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(paramsText);
    } catch {
      return {};
    }
    try {
      return reanchorTemplate(template.manifest, value, identityMap, timeMap, { clip: false });
    } catch {
      return value;
    }
  }
  function setViewParams(value: Record<string, unknown>) {
    setParamsText(pretty(reanchorTemplate(template.manifest, value, timeMap, identityMap, { clip: false })));
  }
  const storage = useStorage();
  const [localFilesBusy, setLocalFilesBusy] = useState(false);
  const localAction = useRef(false);
  const withLocalFiles = useCallback(async <T>(action: () => Promise<T>): Promise<T> => {
    if (localAction.current) throw Error('正在处理本地文件，请完成后重试。');
    localAction.current = true;
    setLocalFilesBusy(true);
    try {
      return await action();
    } finally {
      localAction.current = false;
      setLocalFilesBusy(false);
    }
  }, []);
  // 两种模式共用素材，剪掉音画后的字幕与曲线只属于对应时间轴。旧工程首次进入多轨时沿用已有校正。
  function setTimelineActive(active: boolean, boundAssets = assets) {
    if (active === timelineActive) return;
    const previous = timeline?.inactiveMode;
    if (previous) {
      setEditing(normalizeEditing(previous.editing));
      setSubtitles(previous.subtitles === true);
    } else if (!active && !assets.main) {
      setEditing(normalizeEditing());
      setSubtitles(false);
    }
    setTimeline(
      (old) =>
        old && {
          ...old,
          inactiveMode: { editing, subtitles },
          transcriptSource:
            active && !timeline && editing.captions.length
              ? transcriptSource(old, boundAssets)
              : old.transcriptSource,
        }
    );
    setActiveMode(active);
  }
  function applyEditorSnapshot(value: EditorSnapshot) {
    requestedPreview.current = undefined;
    setPreviewFailureKey('');
    runningTimelineExport.current = undefined;
    setInterruptedTimelineExport(undefined);
    setLastExport(null);
    setFailedExport(null);
    verifiedExport.current = undefined;
    setVerification(undefined);
    setTemplateChosen(value.templateChosen ?? true);
    setTemplateDrafts(value.templateDrafts ?? {});
    setTimelineBook(value.timelineBook ?? initialTimelineBook());
    setActiveMode(value.timelineActive ?? Boolean(value.timeline));
    setTimeline(value.timeline);
    setTemplate(value.template || defaultTemplate());
    setAssets(value.assets);
    setMediaCatalog(value.mediaCatalog ?? emptyMediaCatalog());
    setTranscript(value.transcript);
    setParamsText(value.paramsText);
    setSubtitles(value.subtitles);
    setProfile(value.profile);
    setAiSource(value.aiSource);
    setEditing(normalizeEditing(value.editing));
    setPreviewUrl('');
    setActiveTask('');
    setRenderMode('');
    setRender(null);
    setOutput('');
    setExportFingerprint('');
    setExportQuality(undefined);
  }
  const editorProject = useEditorProject(
    login.workspace.id,
    {
      templateChosen,
      templateDrafts,
      timelineActive,
      timeline,
      timelineBook,
      template,
      assets,
      mediaCatalog,
      transcript,
      paramsText,
      subtitles,
      profile,
      aiSource,
      editing,
    },
    applyEditorSnapshot,
    operationReceipts
  );
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewSettings, setPreviewSettings] = useState<PreviewSettings>();
  const [previewFailureKey, setPreviewFailureKey] = useState('');
  const [previewStarting, setPreviewStarting] = useState(false);
  const previewOperation = useRef(false);
  const [previewAttempt, setPreviewAttempt] = useState('');
  const [previewLoadedKey, setPreviewLoadedKey] = useState('');
  const requestedPreview = useRef<{ key: string; timeline: boolean } | undefined>(undefined);
  const [editAssistantDirty, setEditAssistantDirty] = useState(false);
  const backgroundClose = useRef('');
  const [activeTask, setActiveTask] = useState('');
  const [renderMode, setRenderMode] = useState<'preview' | 'export' | ''>('');
  const [render, setRender] = useState<RenderEvent | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const confirm = useConfirm();
  const speechTask = useRef<AbortController | undefined>(undefined);
  const speechCache = editorProject.speechSources;
  const [speechProgress, setSpeechProgress] = useState('');
  const [output, setOutput] = useState('');
  const [exportFingerprint, setExportFingerprint] = useState('');
  const [exportQuality, setExportQuality] = useState<ExportQuality>();
  const [models, setModels] = useState<Model[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [analysisActivity, setAnalysisActivity] = useState<AnalysisActivity>({
    active: false,
    local: false,
    stage: '',
    startedAt: null,
    finishedAt: null,
  });
  const [mcpActivity, setMcpActivity] = useState<McpActivity>();
  const [cloudReady, setCloudReady] = useState(false);
  const [cloudError, setCloudError] = useState('');
  const authRef = useRef({ token, apiBase });
  authRef.current = { token, apiBase };
  const [query, setQuery] = useState('');
  const paramsInput = useRef<HTMLInputElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const assetInput = useRef<HTMLInputElement>(null);
  const sequenceVersions = useMemo(() => {
    if (!timeline?.nested?.length) return;
    try {
      return resolveSequences(timelineBook, { timeline, editing, subtitles }).sources;
    } catch (reason) {
      return {
        problem: reason instanceof Error ? reason.message : '无法读取嵌套序列。',
        tabs: timelineBook.tabs,
      };
    }
  }, [timelineBook, timeline, editing, subtitles]);
  const fingerprint = pretty({
    timelineId: timelineBook.activeId,
    sequenceVersions,
    timelineActive,
    timeline,
    template,
    assets,
    paramsText,
    subtitles,
    profile,
    aiSource,
    editing,
  });
  const currentFingerprint = useRef(fingerprint);
  currentFingerprint.current = fingerprint;
  const editorRevision = pretty({
    fingerprint,
    transcript,
    name: editorProject.name,
    id: editorProject.id,
    generation: editorProject.generation,
  });
  const editorRevisionRef = useRef(editorRevision);
  editorRevisionRef.current = editorRevision;
  const exportingFingerprint = useRef('');
  const verifiedExport = useRef<
    | (MovieTarget & {
        expected: string;
        outputId: string;
        audioSamples: number;
        scope: ExportScope;
        quality?: QualityReport;
        candidateId?: string;
      })
    | undefined
  >(undefined);
  const [verification, setVerification] = useState<{ outputId: string; checked: boolean } | undefined>(
    undefined
  );
  const pendingExport = useRef<
    | {
        target: MovieTarget;
        submission: TimelineExportTarget;
        candidateId?: string;
        taskId?: string;
        resolve: (value: string) => void;
        reject: (reason: Error) => void;
      }
    | undefined
  >(undefined);
  const [lastExport, setLastExport] = useState<TemplateAttempt | null>(null);
  const runningTimelineExport = useRef<TimelineExportAttempt | undefined>(undefined);
  const [interruptedTimelineExport, setInterruptedTimelineExport] = useState<TimelineExportAttempt>();
  const [failedExport, setFailedExport] = useState<RenderEvent | null>(null);
  const exportSnapshot = {
    workspaceId: login.workspace.id,
    id: editorProject.id,
    revision: editorProject.revision,
    generation: editorProject.generation,
    draft: editorProject.draftFingerprint,
  };
  const currentExport = useRef(exportSnapshot);
  currentExport.current = exportSnapshot;
  // 编辑指纹包含活动时间线、字幕开关和素材。另用保存范围核对工作区、工程代次、修订和草稿。
  const qualitySource = exportQuality?.source;
  const qualityCurrent =
    qualitySource &&
    qualitySource.path === output &&
    qualitySource.fingerprint === fingerprint &&
    sameExport(qualitySource.scope, exportSnapshot) &&
    !editorProject.dirty;
  useLayoutEffect(() => {
    // 工程一旦变化，即使随后撤销到相同内容，也只保留旧报告供查看。
    if (exportQuality && qualitySource && !qualityCurrent) setExportQuality({ report: exportQuality.report });
  }, [exportQuality, qualitySource, qualityCurrent]);
  const recovery = templateResume(lastExport, failedExport, exportSnapshot);
  const captionProblem = timelineActive && timeline ? subtitleReview(timeline, assets, editing.captions) : '';
  const generation = editorProject.generation;
  const speech = useMemo(() => {
    if (!timelineActive || !timeline || !speechCache) return;
    try {
      return { result: projectSpeech(timeline, assets, speechCache) };
    } catch (error) {
      return { error: safeMessage(error) };
    }
  }, [timelineActive, timeline, assets, generation, speechCache]);

  const captionProjection = useMemo(
    () => (timelineActive ? withCaptionWords(editing, captionProblem ? undefined : speech?.result) : editing),
    [timelineActive, editing, captionProblem, speech]
  );
  useLayoutEffect(() => {
    if (!transcribing && captionProjection !== editing) setEditing(captionProjection);
  }, [captionProjection, editing, transcribing]);
  const submitting = useRef(false);
  const run = useCallback(async (action: () => Promise<void>) => {
    setError('');
    setNotice('');
    pendingActions.current += 1;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(safeMessage(e));
    } finally {
      pendingActions.current -= 1;
      setBusy(pendingActions.current > 0);
    }
  }, []);
  function stopTimelineExport(attempt: TimelineExportAttempt, cancelled: boolean) {
    if (runningTimelineExport.current !== attempt) return;
    runningTimelineExport.current = undefined;
    attempt.stopped = cancelled ? 'cancelled' : 'failed';
    if (attempt.progress?.completed) setInterruptedTimelineExport(attempt);
  }
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let mounted = true;
    authRef.current = { token, apiBase };
    dispose = listenOwnedRender('editor', (event) => {
      if (!mounted) return;
      const attempt = runningTimelineExport.current;
      const awaiting = pendingExport.current;
      const taskId = attempt?.taskId ?? awaiting?.taskId;
      if (taskId && event.task_id !== taskId) return;
      if (attempt && event.task_id) {
        attempt.taskId = event.task_id;
        const progress = segmentProgress(event);
        if (progress) attempt.progress = progress;
        if (event.type === 'result') runningTimelineExport.current = undefined;
        else if (['error', 'cancelled', 'exit'].includes(event.type))
          stopTimelineExport(attempt, attempt.cancelling || event.type === 'cancelled');
      }
      const chunks = attempt?.progress;
      if (attempt?.stopped === 'cancelled') event = { type: 'cancelled', task_id: attempt.taskId };
      setRender(
        chunks
          ? {
              ...event,
              completed_chunks: chunks.completed,
              total_chunks: chunks.total,
              reused_chunks: chunks.reused,
            }
          : event
      );
      if (event.type === 'preview' && event.url) {
        setPreviewLoadedKey(requestedPreview.current?.key ?? '');
        setPreviewUrl(event.url);
        setActiveTask(event.task_id || 'preview');
      }
      const report = event.type === 'result' ? parseQuality(event.quality, event.verifiedFrames) : undefined;
      let rejectedResult = event.type === 'result' && !!attempt && event.output !== attempt.path;
      let outputId: string | undefined;
      if (awaiting && ['result', 'error', 'cancelled', 'exit'].includes(event.type)) {
        pendingExport.current = undefined;
        const evidence = movieEvidence(awaiting.target, event);
        if (evidence && sameExport(awaiting.submission.scope, currentExport.current)) {
          outputId = crypto.randomUUID();
          verifiedExport.current = {
            ...evidence,
            outputId,
            scope: awaiting.submission.scope,
            quality: report,
            candidateId: awaiting.candidateId,
          };
          setVerification({ outputId, checked: false });
          awaiting.resolve(outputId);
        } else {
          rejectedResult = event.type === 'result';
          awaiting.reject(Error('导出或文件核验未完成。'));
        }
      }
      if (rejectedResult) {
        setError('导出回执与当前工程不一致，请核对文件。');
      } else if (event.type === 'result') {
        const resultPath = event.output || event.path || '';
        const submission = attempt ?? awaiting?.submission;
        setLastExport(null);
        setFailedExport(null);
        setOutput(resultPath);
        setExportFingerprint(submission?.fingerprint ?? exportingFingerprint.current);
        setExportQuality(
          submission && report ? qualityForResult(submission, event, report, outputId) : undefined
        );
        setActiveTask('');
        setNotice(
          'receiptSaved' in event && event.receiptSaved === false
            ? '文件已导出，本机核验记录未保存。请在关闭前核对成片。'
            : awaiting
              ? '文件已导出，请核对成片。'
              : /\.(srt|ass)$/i.test(resultPath)
                ? '字幕文件已导出。'
                : /\.(mp3|wav|m4a)$/i.test(resultPath)
                  ? '音频文件已导出。'
                  : '视频已导出。原片与已有成片均保留。'
        );
      }
      if (event.type === 'error') {
        if (event.resume_job) setFailedExport(event);
        if (!requestedPreview.current?.timeline)
          setError(safeMessage(event.message || event.error || '处理失败，请检查素材后重试。'));
        setActiveTask('');
      }
      if (['result', 'error', 'cancelled', 'exit'].includes(event.type)) {
        if ((event.type === 'error' || event.type === 'exit') && requestedPreview.current?.timeline)
          setPreviewFailureKey(requestedPreview.current.key);
        requestedPreview.current = undefined;
        setActiveTask('');
        setRenderMode('');
      }
    });
    return () => {
      mounted = false;
      authRef.current = { token: '', apiBase: '' };
      dispose?.();
    };
  }, []);
  useEffect(() => {
    let live = true;
    setServerConfig(null);
    if (!token && !loginOpen)
      return () => {
        live = false;
      };
    void request<PublicConfig>(apiBase, '', '/config')
      .then((value) => {
        if (live) setServerConfig(value);
      })
      .catch(() => {
        if (live) setServerConfig(null);
      });
    return () => {
      live = false;
    };
  }, [apiBase, token, loginOpen]);
  useEffect(() => {
    if (!codeWait) return;
    const timer = setTimeout(() => setCodeWait((value) => Math.max(0, value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [codeWait]);
  const refresh = useCallback(async () => {
    if (!token) return;
    const stillCurrent = () => authRef.current.token === token && authRef.current.apiBase === apiBase;
    let me: { user: User };
    try {
      if (loginRef.current.expired()) throw new ApiError('登录已过期，请重新登录。', 401);
      me = await request<{ user: User }>(apiBase, token, '/auth/me');
      if (me.user?.id !== loginRef.current.workspace.userId)
        throw new ApiError('登录已变化，请重新登录。', 401);
    } catch (error) {
      if (stillCurrent() && error instanceof ApiError && error.status === 401) {
        setError('登录已过期，请先处理未保存内容，再重新登录。');
        await changeAccountRef.current(async () => {
          if (stillCurrent()) await loginRef.current.clear('登录已过期，请重新登录。');
        }, 'logout');
      }
      throw error;
    }
    if (!stillCurrent()) return;
    setUser(me.user);
    const [j, m, config] = await Promise.all([
      request<{
        items: Job[];
      }>(apiBase, token, '/jobs'),
      request<{
        items: Model[];
      }>(apiBase, token, '/models'),
      request<PublicConfig>(apiBase, '', '/config'),
    ]);
    if (authRef.current.token !== token || authRef.current.apiBase !== apiBase) return;
    setJobs(unwrapList(j));
    setModels(unwrapList(m));
    setUser(me.user);
    setServerConfig(config);
    setCloudReady(true);
    setCloudError('');
  }, [token, apiBase]);
  useEffect(() => {
    let live = true;
    setCloudReady(false);
    setCloudError('');
    if (!token) {
      setUser(null);
      setJobs([]);
      setModels([]);
      return;
    }
    void refresh().catch(() => {
      if (live) setCloudError('服务数据读取失败，请检查连接后刷新。');
    });
    return () => {
      live = false;
    };
  }, [refresh, token]);
  useEffect(() => {
    if (!token) return;
    let live = true,
      pending = false,
      previous = '',
      lastFull = Date.now();
    async function poll() {
      if (pending || !hasVisibleWorkspace()) return;
      pending = true;
      try {
        const { revision } = await request<{ revision: string }>(apiBase, token, '/jobs/revision');
        if (!live) return;
        if (Date.now() - lastFull > 60000) {
          await refresh();
          lastFull = Date.now();
        } else if (previous !== revision) {
          const [jobs] = await Promise.all([request<{ items: Job[] }>(apiBase, token, '/jobs')]);
          if (!live) return;
          setJobs(unwrapList(jobs));
        }
        previous = revision;
        if (live) setCloudError('');
      } catch (e) {
        if (live && e instanceof ApiError && e.status === 401) {
          void refresh().catch(() => {});
        } else if (live) setCloudError('自动刷新中断，当前显示上次读取的数据。');
      } finally {
        pending = false;
      }
    }
    const timer = setInterval(() => void poll(), 4000);
    const stop = observeWorkspaceDocuments(() => void poll());
    return () => {
      live = false;
      clearInterval(timer);
      stop();
    };
  }, [apiBase, token, refresh]);
  function parsedParams(): Record<string, unknown> {
    const normalized = genericParams(paramsText, template.manifest);
    return {
      ...(template.id === 'pip-lineart'
        ? validateParams(JSON.stringify(normalized), assets.main?.duration, true)
        : normalized),
      subtitles_enabled: subtitles,
    };
  }
  function resetEditor() {
    const next: EditorSnapshot = {
      timelineActive: true,
      timeline: emptyTimeline(),
      template: defaultTemplate(),
      templateChosen: false,
      templateDrafts: {},
      assets: {},
      transcript: '',
      paramsText: pretty(initialParams),
      subtitles: false,
      profile: 'balanced',
    };
    applyEditorSnapshot(next);
    editorProject.reset(next);
  }
  type PreviewEdit = { timeline: Timeline; editing: typeof editing; subtitles: boolean };
  function compose(
    path = '',
    preview?: PreviewEdit,
    rootId = timelineBook.activeId
  ):
    | ComposeTask
    | {
        schema_version: 1;
        kind: 'timeline';
        timeline: RenderTimeline;
        editing: typeof editing;
        subtitles: boolean;
        assets: ReturnType<typeof rendererAssets>;
        output: { path: string };
      } {
    if (timelineActive) {
      const source = preview?.timeline ?? timeline;
      if (!source || !timelineFrames(source)) throw Error('请先添加剪辑片段或图文。');
      if (!isTimelineFps(source.fps)) throw Error('时间线帧率无效，请重新打开工程。');
      if (source.tracks.length > timelineLimits.tracks || source.clips.length > timelineLimits.clips)
        throw Error('工程轨道或片段数量超出上限，请精简后重试。');
      if (
        source.clips.some((clip) => clip.start + clip.duration > source.fps * timelineLimits.projectSeconds)
      )
        throw Error('变速前的时间线不能超过 2 小时。');
      if (!validClipOverlaps(source.clips)) throw Error('同轨叠化无效，请检查片段的重叠区间。');
      const graphics = validateGraphics(source.graphics, source.fps);
      const graph = source.nested?.length
        ? resolveSequences(
            timelineBook,
            { timeline: timeline ?? source, editing, subtitles },
            rootId,
            preview
          )
        : undefined;
      const slots = graph?.slots ?? new Set(source.clips.map((clip) => clip.asset));
      if (graph) {
        for (const child of Object.values(graph.sources)) {
          if (
            child.timeline.graphics?.some(
              (layer) => layer.kind === 'image' && assets[layer.asset]?.kind !== 'image'
            )
          )
            throw Error('子序列中的图片素材缺失，请重新关联。');
          if (
            child.subtitles &&
            child.editing.caption_primary_enabled !== false &&
            subtitleReview(child.timeline, assets, child.editing.captions)
          )
            throw Error('子序列的字幕与素材不一致，请先检查子序列。');
        }
      }
      for (const layer of graphics) {
        if (layer.kind !== 'image') continue;
        if (assets[layer.asset]?.kind !== 'image') throw Error('图文中的图片素材缺失，请重新关联。');
        slots.add(layer.asset);
      }
      const used = Object.fromEntries([...slots].map((id) => [id, assets[id]]));
      if (Object.values(used).some((a) => !a || a.missing)) throw Error('请重新关联缺失素材');
      if (Object.values(used).some((asset) => (asset.duration ?? 0) > timelineLimits.assetSeconds))
        throw Error('单个素材不能超过 60 分钟。');
      const { version, fps, width, height, tracks, clips, adjustments, master } = source;
      return {
        schema_version: 1,
        kind: 'timeline',
        timeline: {
          version,
          fps,
          width,
          height,
          tracks,
          clips,
          ...(adjustments && { adjustments }),
          ...(source.graphics && { graphics }),
          ...(graph && { nested: source.nested, sequenceSources: graph.sources }),
          ...(master && { master }),
        },
        editing: preview
          ? withCaptionWords(
              preview.editing,
              speechCache && !subtitleReview(source, assets, preview.editing.captions)
                ? projectSpeech(source, assets, speechCache)
                : undefined
            )
          : captionProjection,
        subtitles: preview?.subtitles ?? subtitles,
        assets: rendererAssets(used),
        output: { path },
      };
    }
    if (template.manifest.duration.mode === 'slot' && !assets[template.manifest.duration.slot || 'main'])
      throw new Error('请先导入模板所需的主视频。');
    const required = template.manifest.slots.find((s) => !s.optional && !assets[s.id]);
    if (required) throw new Error(`请先关联“${required.label}”素材。`);
    if (template.manifest.slots.some((s) => assets[s.id]?.missing))
      throw new Error('模板素材缺失或校验失败，请重新导入后再预览或导出。');
    const parameters = parsedParams();
    if (
      missingSourceSlots(
        aiSource,
        assets,
        template.id === 'pip-lineart' ? requiredSourceSlots(parameters) : undefined
      ).length
    )
      throw Error('方案需要的原始素材尚未关联或文件摘要不符，请先补齐素材。');
    for (const scene of template.id === 'pip-lineart' ? (parameters.scenes as Record<string, unknown>[]) : [])
      if (scene.media && !assets[String(scene.media)]) throw Error('请先关联场景引用的辅助素材。');
    return {
      schema_version: 1,
      template_id: template.id,
      template_hash: template.hash,
      renderer_version: '0.1.0',
      assets: rendererAssets(
        Object.fromEntries(
          Object.entries(assets).filter(([slot]) => template.manifest.slots.some((s) => s.id === slot))
        )
      ),
      editing,
      params: parameters,
      output: { path, ...resolveTemplateCanvas(template.manifest, parameters) },
      options: { subtitles, watermark: { display: false, metadata: false }, profile },
    };
  }
  async function choose(slot: string) {
    const file = await withLocalFiles(() => invoke<LocalAsset | null>('choose_media', { slot }));
    if (file) {
      const slotDef = template.manifest.slots.find((s) => s.id === slot);
      if (slotDef && !accepts(slotDef.kind, file)) throw Error(`“${slotDef.label}”不支持此素材类型。`);
      const expected = aiSource?.assets[slot];
      if (expected && !matchesSource(file, expected))
        throw Error('所选文件与这份 AI 方案的原始素材不一致。请选择原文件；要使用其他素材，请新建工程。');
      setAssets(relinkLibraryAsset(assets, slot, file, timeline, timelineBook));
      setNotice('素材副本已存入工作目录。原文件不会被修改。');
    }
  }
  async function selectTemplate(selection: TemplateSelection) {
    setTemplateChosen(true);
    if (selection.id === template.id && selection.hash === template.hash) return;
    if (getMediaOwner() === 'editor') await cancelOwnedRender('editor');
    const saved = templateDrafts[templateKey(selection)];
    setTemplateDrafts((old) => ({
      ...old,
      [templateKey(template)]: captureTemplate(template, paramsText, assets, aiSource),
    }));
    const independent = timeline && bindTimelineAssets(timeline, assets);
    if (independent && independent.timeline !== timeline) setTimeline(independent.timeline);
    setAssets(restoreTemplateAssets(independent?.assets ?? assets, template, selection, saved, timeline));
    setTemplate(selection);
    setParamsText(saved?.params_text ?? pretty(templateDefaults(selection.manifest)));
    setAiSource(saved?.ai_source);
    setPreviewUrl('');
    setActiveTask('');
    setRenderMode('');
    setRender(null);
    setOutput('');
    setExportFingerprint('');
    setExportQuality(undefined);
    setNotice('模板已切换，工程素材已保留；切回旧模板可恢复该版本的参数。');
  }
  async function loadSmartEditResult(
    jobId: string,
    confirm: (message: string) => Promise<boolean>,
    intoCurrent = false,
    expectedRevision?: string
  ): Promise<boolean> {
    return withLocalFiles(async () => {
      const session = { apiBase, token };
      const revision = editorRevisionRef.current;
      if (expectedRevision !== undefined && revision !== expectedRevision)
        throw Error('工程已变化，未自动覆盖。请在任务记录中查看方案。');
      const checkCurrent = () => {
        if (
          !session.token ||
          authRef.current.token !== session.token ||
          authRef.current.apiBase !== session.apiBase
        )
          throw Error('登录或服务地址已变化，请重新载入方案。');
        if (editorRevisionRef.current !== revision)
          throw Error('当前工程在等待期间发生了修改，请重新载入方案。');
        const owner = getMediaOwner();
        if (owner && (owner !== 'editor' || renderMode !== 'preview'))
          throw Error('请先完成或取消本地媒体任务，再载入方案。');
      };
      checkCurrent();
      const [job, remote] = await Promise.all([
        request<Job>(apiBase, token, `/jobs/${encodeURIComponent(jobId)}`),
        request<{ items: Asset[] }>(apiBase, token, '/assets?include_analysis=true'),
      ]);
      checkCurrent();
      const templateId = String(job.result?.template_id || 'pip-lineart');
      const templateHash = String(job.result?.template_hash || job.payload?.template_hash || '');
      let manifest: TemplateManifest | undefined;
      if (templateHash) {
        const info = await request<{ manifest: TemplateManifest }>(
          apiBase,
          token,
          `/templates/${encodeURIComponent(templateId)}/versions/${encodeURIComponent(templateHash)}`
        );
        manifest = info.manifest;
        if (
          isDesktop &&
          !bundledTemplates.some((m) => m.id === templateId && m.package_hash === templateHash)
        ) {
          const response = await fetch(
            apiUrl(apiBase, `/templates/${encodeURIComponent(templateId)}/versions/${templateHash}/bundle`),
            { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(180000) }
          );
          if (!response.ok) throw Error('方案模板版本下载失败。');
          await invoke('install_template', { bundle: await response.text() });
        }
        checkCurrent();
      }
      const next = prepareSmartEditResult(job, unwrapList(remote), assets, apiBase, manifest);
      const params =
        templateId === 'pip-lineart'
          ? validateParams(next.paramsText, next.duration, true)
          : genericParams(next.paramsText, manifest!);
      if (intoCurrent && (templateId !== template.id || templateHash !== template.hash))
        throw Error('方案属于其他模板版本，请从任务页另建工程。');
      const prompt = intoCurrent
        ? '将此方案应用到当前工程，替换模板参数与口播文案。已有工程素材保留，修改后将自动保存。继续？'
        : editorProject.dirty || editAssistantDirty
          ? '当前工程有未保存修改。载入方案会用该任务的文案、参数和素材关联建立一个新工程，并放弃当前未保存修改。需要保留时，请取消并等待自动保存完成。继续载入？'
          : '载入后将新建工程并自动保存，带入方案文案、参数和素材关联，原工程文件保留。继续载入？';
      if (expectedRevision === undefined && !(await confirm(prompt))) return false;
      checkCurrent();
      if (getMediaOwner() === 'editor') await cancelOwnedRender('editor');
      checkCurrent();
      if (intoCurrent) {
        const retained = retainMedia(assets, timeline);
        for (const slot of template.manifest.slots) delete retained[slot.id];
        const merged = {
          ...retained,
          ...Object.fromEntries(
            Object.entries(next.assets).map(([slot, file]) => [slot, keepLibraryName(retained, file)])
          ),
        };
        if (Object.keys(merged).length > timelineLimits.assets)
          throw Error('当前工程没有足够的素材位置，请另建工程载入方案。');
        setAssets(merged);
        setTranscript(next.transcript);
        setAiSource(next.aiSource);
        if (templateId === GEMINI_LINEART_ID) {
          const previous = viewParams();
          for (const key of ['focus_x', 'focus_y']) {
            const value = previous?.[key];
            if (typeof value === 'number' && value >= 0 && value <= 100) params[key] = value;
          }
          const aspect = previous?.aspect_ratio;
          const aspectParam = template.manifest.params.find((parameter) => parameter.key === 'aspect_ratio');
          if (
            typeof aspect === 'string' &&
            aspectParam?.options?.some(
              (option) => (typeof option === 'string' ? option : option.value) === aspect
            )
          ) {
            params.aspect_ratio = aspect;
          }
          setParamsText(pretty({ ...params, subtitles_enabled: subtitles }));
          if (!editing.captions.length && next.editing.captions.length)
            setEditing({ ...editing, captions: next.editing.captions });
        } else {
          setParamsText(next.paramsText);
          setSubtitles(next.subtitles);
          setEditing({ ...next.editing, caption_style: editing.caption_style });
        }
        setPreviewUrl('');
        setPreviewAttempt('');
        setActiveTask('');
        setRenderMode('');
        setRender(null);
      } else
        editorProject.importResult(
          { ...next, profile },
          typeof params.topic === 'string' ? params.topic : '智能剪辑方案'
        );
      const missing = missingSourceSlots(next.aiSource, next.assets, requiredSourceSlots(params, manifest));
      setNotice(
        missing.length
          ? '方案已载入，请补齐原始素材。'
          : templateId === GEMINI_LINEART_ID && intoCurrent
            ? '线稿动画已应用，可以播放预览或定位首场动画。'
            : '方案已载入，素材已匹配。请检查内容。'
      );
      return true;
    });
  }
  async function importParams(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await run(async () => {
      if (file.size > 2 * 1024 * 1024) throw new Error('参数文件不能超过 2 MB。');
      const parsed = JSON.parse(await file.text());
      const params = parsed.params ?? parsed;
      if (!params || typeof params !== 'object' || Array.isArray(params))
        throw new Error('参数文件格式不正确。');
      setParamsText(pretty(params));
      setSubtitles(params.subtitles_enabled === true);
      setNotice('参数已导入，素材就绪后会自动更新预览。');
    });
  }
  let previewKey = '',
    previewProblem = '';
  try {
    previewKey = previewProcessKey({ ...compose(), previewSettings }, editorProject.generation);
  } catch (error) {
    previewProblem = safeMessage(error);
  }
  async function closePreview(resumeAutomatically = false) {
    if (renderMode === 'export' || previewOperation.current) throw Error('正在处理媒体任务，请稍后再操作。');
    previewOperation.current = true;
    setPreviewStarting(true);
    try {
      await cancelOwnedRender('editor');
      requestedPreview.current = undefined;
      setPreviewFailureKey('');
      setActiveTask('');
      setPreviewUrl('');
      setRenderMode('');
      if (resumeAutomatically) setPreviewAttempt('');
      // Otherwise an explicit close must not immediately reopen itself.
    } finally {
      previewOperation.current = false;
      setPreviewStarting(false);
    }
  }
  useEffect(() => {
    if (page === 'edit' || editorVisibleInOtherWindow || renderMode !== 'preview') {
      backgroundClose.current = '';
      return;
    }
    if (!previewStarting) {
      const key = page + ':' + activeTask;
      if (backgroundClose.current === key) return;
      backgroundClose.current = key;
      void closePreview(true).catch((error) => setError(safeMessage(error)));
    }
  }, [page, editorVisibleInOtherWindow, renderMode, previewStarting, activeTask]);
  async function startPreview(preview?: PreviewEdit, candidateId?: string) {
    if (previewOperation.current || renderMode === 'export' || localAction.current || storage.changing)
      return;
    if (getMediaOwner() && getMediaOwner() !== 'editor') return;
    const source = compose('', preview);
    // 预览偏好只属于当前工作台，不参与工程指纹、导出任务或分析任务。
    const job = 'kind' in source && previewSettings ? { ...source, previewSettings } : source;
    previewOperation.current = true;
    setPreviewStarting(true);
    const key = previewProcessKey(
      job,
      editorProject.generation,
      preview ? (candidateId ?? 'candidate') : undefined
    );
    setPreviewAttempt(key);
    setPreviewFailureKey('');
    try {
      await cancelOwnedRender('editor');
      requestedPreview.current = { key, timeline: 'kind' in job };
      setActiveTask('');
      setPreviewUrl('');
      setRender({ type: 'progress', message: '正在准备预览…' });
      setRenderMode('preview');
      const id = await startOwnedRender('editor', { job, preview: true });
      setActiveTask(id);
    } catch (error) {
      requestedPreview.current = undefined;
      if ('kind' in job) setPreviewFailureKey(key);
      setRenderMode('');
      setRender({ type: 'error' });
      throw error;
    } finally {
      previewOperation.current = false;
      setPreviewStarting(false);
    }
  }
  function bindExportTask(taskId: string) {
    if (pendingExport.current) pendingExport.current.taskId = taskId;
  }
  async function startExport(delivery?: Delivery) {
    await exportMovie(undefined, undefined, undefined, undefined, { delivery });
  }
  function timelineExportStatus(delivery?: Delivery) {
    const attempt = interruptedTimelineExport;
    const canPause = Boolean(runningTimelineExport.current?.progress?.completed);
    if (!attempt?.progress || !timelineActive || renderMode === 'export') return { canPause };
    const matches = () =>
      sameExport(attempt.scope, currentExport.current) &&
      attempt.fingerprint === currentFingerprint.current &&
      !editorProject.dirty &&
      JSON.stringify(delivery) === JSON.stringify(attempt.delivery);
    const changed = '工程或导出设置已变化，请重新导出。';
    if (!matches()) return { canPause, message: changed };
    const { completed, total } = attempt.progress;
    return {
      canPause,
      message:
        (attempt.stopped === 'cancelled' ? '已暂停' : '导出中断') +
        '，已完成 ' +
        completed +
        '/' +
        total +
        ' 段。请选择新文件名，继续时会核对并复用分段。',
      resume: async () => {
        if (!matches()) throw Error(changed);
        await exportMovie(undefined, undefined, undefined, undefined, {
          delivery: attempt.delivery,
          retry: attempt,
        });
      },
    };
  }
  function chooseLibraryMediaFiles(sessionId: string, snapshotId: string) {
    return invoke<LocalAsset[] | null>('choose_library_media_files', { sessionId, snapshotId });
  }
  function importLibraryMediaFiles(filePaths: string[], sessionId: string, snapshotId: string) {
    return invoke<LocalAsset[]>('import_library_media_files', { filePaths, sessionId, snapshotId });
  }
  async function cancelExport() {
    const attempt = runningTimelineExport.current;
    if (attempt) attempt.cancelling = true;
    try {
      await cancelOwnedRender('editor');
    } finally {
      if (attempt) attempt.cancelling = false;
    }
    // 本机取消可能直接结束子进程，没有额外的 cancelled 事件。
    if (attempt) stopTimelineExport(attempt, true);
    pendingExport.current?.reject(Error('已取消导出。'));
    pendingExport.current = undefined;
    setActiveTask('');
    setRenderMode('');
  }
  async function verifyMovieFile({ path, expected, scope }: MovieFile, report?: QualityReport) {
    const { workspaceId, id, revision } = scope;
    let verified = false;
    try {
      const matches = await invoke<unknown>('verify_editor_movie', {
        path,
        expected,
        workspaceId,
        id,
        revision,
      });
      verified = matches === true && sameExport(scope, currentExport.current);
      return verified;
    } catch {
      throw Error('成片核验未完成，请检查文件和工程版本。');
    } finally {
      if (!verified && report)
        setExportQuality((current) => (current?.report === report ? { report } : current));
    }
  }
  async function exportReceipt(outputId: string) {
    const value = verifiedExport.current;
    if (!value || value.outputId !== outputId || !sameExport(value.scope, currentExport.current)) return;
    setVerification({ outputId, checked: false });
    if (!(await verifyMovieFile(value, value.quality)) || verifiedExport.current !== value) return;
    setVerification({ outputId, checked: true });
    return {
      outputId,
      frames: value.frames,
      audioSamples: value.audioSamples,
      subtitles: value.subtitles,
      fullDecode: true,
      quality: value.quality,
    };
  }
  async function verifyQuality() {
    if (!qualitySource || !qualityCurrent) return false;
    const verified = qualitySource.outputId
      ? await exportReceipt(qualitySource.outputId)
      : await verifyMovieFile(qualitySource, exportQuality?.report);
    return Boolean(verified) && qualitySource.fingerprint === currentFingerprint.current;
  }
  async function exportMovie(
    authorized?: () => boolean,
    checkSession?: () => Promise<void>,
    beforeStart?: () => void,
    outputPath?: string,
    options?: { delivery?: Delivery; retry?: TimelineExportAttempt; mcpExport?: McpExport }
  ) {
    if (previewOperation.current || pendingExport.current || renderMode === 'export')
      throw Error('正在处理媒体，请稍后导出。');
    const delivery = options?.delivery;
    const mcpExport = options?.mcpExport;
    if (
      (outputPath !== undefined || mcpExport) &&
      (!authorized || !checkSession || !outputPath || !mcpExport)
    )
      throw Error('本机导出请求已失效，请重新核对连接。');
    const exportKind = delivery?.profile?.kind ?? 'video';
    const primaryRequired =
      delivery?.profile?.kind === 'subtitles'
        ? !delivery.profile.trackId || delivery.profile.trackId === 'primary'
        : exportKind === 'video' && subtitles && editing.caption_primary_enabled !== false;
    if (primaryRequired && captionProblem) throw Error(captionProblem);
    const job = compose();
    if (delivery && (authorized || !('kind' in job))) throw Error('仅支持在多轨界面选择导出取景。');
    const solo = 'kind' in job && job.timeline.tracks.some((track) => track.solo);
    const verified =
      !delivery &&
      'kind' in job &&
      job.timeline.fps === 30 &&
      !job.timeline.master?.muted &&
      job.timeline.clips.some(
        (clip) =>
          !clip.disabled &&
          !clip.audioMuted &&
          !clip.audioDetached &&
          assets[clip.asset]?.has_audio &&
          job.timeline.tracks.some(
            (track) => track.id === clip.track && !track.muted && (!solo || track.solo)
          )
      );
    if (authorized && !authorized()) throw Error('共享已结束。');
    if (authorized && 'kind' in job && job.timeline.fps !== 30)
      throw Error('当前工程帧率仅支持在工作台本地导出。');
    if (authorized && !verified) {
      // 外部仅收到约定的任务状态，具体原因在当前桌面显示。
      const message = '时间线没有可导出的有声片段，请检查静音、独奏、片段启用状态和素材原声。';
      setError(message);
      throw Error(message);
    }
    const requestedFingerprint = fingerprint;
    const saved = authorized
      ? undefined
      : !('kind' in job) || editorProject.dirty || !editorProject.id || !editorProject.revision
        ? await editorProject.save()
        : { id: editorProject.id, revision: editorProject.revision };
    const scope = {
      ...exportSnapshot,
      id: saved?.id ?? exportSnapshot.id,
      revision: saved?.revision ?? exportSnapshot.revision,
    };
    const path =
      outputPath ??
      (await invoke<string | null>(
        'choose_output',
        delivery?.profile ? { extension: exportExtension(delivery.profile) } : undefined
      ));
    if (!path) return;
    if (options?.retry?.path === path) throw Error('请为继续导出选择新的文件名。');
    if (currentFingerprint.current !== requestedFingerprint || !sameExport(scope, currentExport.current)) {
      throw Error('选择保存位置期间工程已变化，请核对后重新导出。');
    }
    if (authorized && !authorized()) throw Error('共享已结束。');
    if ('kind' in job)
      await invoke('check_editor_revision', {
        workspaceId: scope.workspaceId,
        id: scope.id,
        revision: scope.revision,
      });
    setPreviewAttempt(previewKey);
    setPreviewFailureKey('');
    requestedPreview.current = undefined;
    job.output.path = path;
    setLastExport(null);
    setFailedExport(null);
    if (activeTask) await cancelOwnedRender('editor');
    setActiveTask('');
    setPreviewUrl('');
    setOutput('');
    setExportQuality(undefined);
    await checkSession?.();
    if (authorized && !authorized()) throw Error('共享已结束。');
    exportingFingerprint.current = requestedFingerprint;
    verifiedExport.current = undefined;
    setVerification(undefined);
    setRender({ type: 'progress', message: '正在准备导出…' });
    setRenderMode('export');
    const submission = {
      scope,
      sourceFps: projectFps,
      fingerprint: requestedFingerprint,
      delivery,
      path,
      frames: Math.max(1, Math.round(timeMap.duration * projectFps)),
    };
    const attempt: TimelineExportAttempt | undefined =
      options && !authorized && !outputPath && 'kind' in job && saved ? submission : undefined;
    try {
      let complete: Promise<string> | undefined;
      const target = {
        path,
        frames: submission.frames,
        subtitles:
          subtitles &&
          ((editing.caption_primary_enabled !== false && editing.captions.length > 0) ||
            Boolean(editing.caption_tracks?.some((track) => track.enabled && track.captions.length))),
      };
      if (verified) {
        complete = new Promise<string>((resolve, reject) => {
          pendingExport.current = {
            submission,
            candidateId: editorProject.confirmedId,
            target,
            resolve,
            reject,
          };
        });
        // 启动回执可能晚于任务失败事件，先监听拒绝，后面仍向调用者报告失败。
        void complete.catch(() => undefined);
      }
      const savedExport =
        verified && scope.id && scope.revision && (saved || !editorProject.dirty)
          ? {
              scope: { workspaceId: scope.workspaceId, id: scope.id, revision: scope.revision },
              frames: target.frames,
              subtitles: target.subtitles,
            }
          : undefined;
      const id = await startOwnedRender(
        'editor',
        {
          job: delivery
            ? { ...job, delivery, ...(exportKind !== 'video' && { subtitles: false }) }
            : verified
              ? { ...job, verifyMovie: true }
              : job,
          preview: false,
          ...(savedExport && { savedExport }),
          ...(mcpExport && {
            mcpExport: {
              ...mcpExport,
              workspaceId: scope.workspaceId,
              projectId: scope.id,
              revision: scope.revision,
            },
          }),
        },
        () => {
          if (
            !sameExport(scope, currentExport.current) ||
            currentFingerprint.current !== requestedFingerprint
          )
            throw Error('工程已变化，请重新导出。');
          beforeStart?.();
          // 在原生调用前绑定，进度和失败可能先于 start_render 的返回值到达。
          setInterruptedTimelineExport(undefined);
          runningTimelineExport.current = attempt;
        }
      );
      if (id && saved && !('kind' in job)) setLastExport({ ...exportSnapshot, ...saved, job, taskId: id });
      if (id && attempt) attempt.taskId = id;
      bindExportTask(id);
      setActiveTask(id);
      if (complete) {
        const outputId = await complete;
        // 先复读确认本机文件，再登记成片。两个原生操作都需要当前工作区。
        if (!(await exportReceipt(outputId))) throw Error('成片或工程已变化，请重新核验。');
        return outputId;
      }
    } catch (error) {
      pendingExport.current = undefined;
      setRenderMode('');
      if (attempt) stopTimelineExport(attempt, false);
      if (attempt?.stopped === 'cancelled') return;
      if (!attempt?.progress) setRender({ type: 'error' });
      throw error;
    }
  }
  async function resumeExport() {
    if (timelineActive) throw Error('请在多轨导出设置中确认后继续导出。');
    if (!lastExport || !recovery.job) throw Error(recovery.message || '没有可继续的导出任务，请重新导出。');
    if (submitting.current || previewOperation.current || activeTask || getMediaOwner()) {
      throw Error('正在处理媒体任务，请稍后继续导出。');
    }
    submitting.current = true;
    try {
      // 另一窗口可能已保存同一个工程。只核对原生端当前修订，不把磁盘快照回填到编辑器。
      const stored = await invoke<{ id: string; revision: string; missing_slots: string[] }>(
        'open_editor_project',
        {
          workspaceId: lastExport.workspaceId,
          id: lastExport.id,
        }
      );
      const verified = templateResume(lastExport, failedExport, currentExport.current);
      if (
        !verified.job ||
        stored.id !== lastExport.id ||
        stored.revision !== lastExport.revision ||
        currentFingerprint.current !== exportingFingerprint.current ||
        stored.missing_slots.some((slot) => Object.hasOwn(lastExport.job.assets, slot))
      ) {
        throw Error('工程或素材已变化，请核对后重新导出。');
      }
      setFailedExport(null);
      setRender({ type: 'progress', message: '正在核对并继续导出…' });
      setRenderMode('export');
      const id = await startOwnedRender('editor', { job: verified.job, preview: false });
      if (id) setLastExport({ ...lastExport, taskId: id });
      setActiveTask(id);
    } catch (error) {
      setLastExport(null);
      setRenderMode('');
      setRender({ type: 'error' });
      throw error;
    } finally {
      submitting.current = false;
    }
  }
  const sources = useMemo(
    () => (timelineActive && timeline ? speechSources(timeline, assets) : undefined),
    [timelineActive, timeline, assets]
  );
  const canTranscribe = sources
    ? sources.size > 0
    : !timelineActive &&
      assets.main?.kind === 'video' &&
      !assets.main.missing &&
      Boolean(assets.main.path) &&
      assets.main.has_audio !== false;
  useEffect(() => {
    editorProject.rememberSpeech();
    return () => speechTask.current?.abort();
  }, [login.workspace.id, token, apiBase]);
  useEffect(() => () => speechTask.current?.abort(), [editorRevision, page]);

  function cancelTranscription() {
    speechTask.current?.abort();
  }

  async function transcribeMain() {
    // 用户主动点击本地转写时使用当前选择的模型。分析和重开工程仍可复用实录。
    await transcribe(false, true);
  }
  async function analyzeSpeech(refresh = false, temporary = false) {
    return transcribe(true, refresh, temporary);
  }
  async function transcribe(analysisOnly: boolean, refresh = false, temporary = false) {
    if (!canTranscribe) throw Error('请先在主轨添加有原声的视频。');
    if (speechTask.current || previewOperation.current || renderMode === 'export')
      throw Error('请等待当前媒体任务完成。');
    const controller = new AbortController();
    const { signal } = controller;
    const current = () =>
      !signal.aborted &&
      editorRevisionRef.current === editorRevision &&
      currentExport.current.workspaceId === login.workspace.id &&
      authRef.current.token === token;
    speechTask.current = controller;
    setTranscribing(true);
    setError('');
    try {
      if (activeTask) await closePreview(true);
      if (!current()) return;
      const selected = sources ?? new Map([['main', assets.main]]);
      const completed = new Map<string, SourceSpeech>();
      const cached = sources ? speechCache : undefined;
      for (const [key, file] of selected) {
        if (!current()) return;
        const previous = refresh ? undefined : cached?.get(key);
        if (previous) {
          completed.set(key, previous);
          continue;
        }
        const position = completed.size + 1;
        setSpeechProgress('本地转写 ' + position + ' / ' + selected.size);
        setRender({ type: 'progress', stage: 'transcribe' });
        const result = await runScopedMedia(
          {
            kind: 'transcribe',
            workspaceId: login.workspace.id,
            asset: { kind: file.kind, path: file.path, asset_id: file.asset_id },
          },
          signal,
          (value) => {
            if (current()) setRender({ type: 'progress', ...value });
          }
        );
        if (!current()) return;
        completed.set(key, readSpeech(result));
      }
      if (!current()) return;
      const analysis = sources && timeline ? projectSpeech(timeline, assets, completed) : undefined;
      const main = sources ? undefined : completed.get('main');
      const captions = analysis?.captions ?? main?.captions;
      if (
        !temporary &&
        analysis &&
        (refresh || !cached || [...completed].some(([key, value]) => cached.get(key) !== value))
      ) {
        editorProject.rememberSpeech(new Map([...(cached ?? []), ...completed]));
      }
      if (!captions?.length) throw Error('片段使用范围内没有可用语音，已保留原字幕。');
      if (analysisOnly) return analysis;
      const wordUpdate =
        main && template.manifest.params.some((param) => param.key === 'words')
          ? templateWordUpdate(paramsText, main)
          : undefined;
      if (editing.captions.length || wordUpdate?.replacesWords) {
        const missing = analysis?.skipped ? '有 ' + analysis.skipped + ' 段没有可用实录。' : '';
        const target = wordUpdate?.replacesWords ? '全部字幕、逐词时间轴和强调标记' : '全部字幕和时码';
        const approved = await confirm(
          missing +
            '识别到 ' +
            captions.length +
            ' 句。是否用本次实录替换' +
            target +
            '？取消将保留手工校正，原稿不变。'
        );
        if (!approved || !current()) return;
      }
      if (analysis && timeline) {
        const source = transcriptSource(timeline, assets);
        setTimeline((old) => old && { ...old, transcriptSource: source });
      } else if (main) {
        setTranscript((old) => old || captions.map((item) => item.text).join('\n'));
        if (wordUpdate) setParamsText(wordUpdate.paramsText);
      }
      setEditing((old) => ({ ...old, captions }));
      setSubtitles(true);
      const coarse = main?.words.some((word) => word.level !== 'token');
      const summary = analysis?.skipped
        ? '有 ' + analysis.skipped + ' 段未转写，请核对。'
        : coarse
          ? '部分词时间不完整，模板已按句定位。'
          : '';
      setNotice('本地转写完成，共 ' + captions.length + ' 句。' + summary);
    } catch (error) {
      if (current()) throw Error('转写未完成，已保留原字幕。' + safeMessage(error));
    } finally {
      speechTask.current = undefined;
      setSpeechProgress('');
      setTranscribing(false);
      setRender(null);
    }
  }
  async function downloadParams() {
    const data = parsedParams();
    const url = URL.createObjectURL(new Blob([pretty(data)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = template.id + '-参数.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function signIn() {
    if (!/^1[3-9]\d{9}$/.test(phone.trim()) || !/^\d{6}$/.test(code.trim()))
      throw new Error('请输入有效手机号和 6 位验证码。');
    await changeAccount(async () => {
      const result = await request<{
        token: string;
        user: User;
        expires_at: string;
      }>(apiBase, '', '/auth/login', { phone, code });
      await login.accept({ token: result.token, expires_at: result.expires_at }, result.user?.id);
    }, 'login');
  }
  async function sendCode() {
    if (!/^1[3-9]\d{9}$/.test(phone.trim())) throw new Error('请输入有效的中国大陆手机号。');
    const result = await request<{
      development?: boolean;
      retry_after?: number;
    }>(apiBase, '', '/auth/code', { phone: phone.trim() });
    setCodeWait(result.retry_after || 60);
    setNotice(
      result.development ? '当前为开发模式，请使用本地配置的验证码。' : '验证码已发送，5 分钟内有效。'
    );
  }
  const progress =
    render?.percent ??
    (render?.progress === undefined
      ? undefined
      : render.progress <= 1
        ? render.progress * 100
        : render.progress);
  const receipt = verifiedExport.current;
  const movieReview =
    receipt &&
    receipt.path === output &&
    verification?.outputId === receipt.outputId &&
    sameExport(receipt.scope, exportSnapshot)
      ? {
          outputId: receipt.outputId,
          checked: verification.checked,
          frames: receipt.frames,
          subtitles: receipt.subtitles,
          quality: receipt.quality,
          confirmed: !!receipt.candidateId && receipt.candidateId === editorProject.confirmedId,
        }
      : undefined;
  return {
    timelineBook,
    setTimelineBook,
    movieReview,
    exportQuality: exportQuality && {
      report: exportQuality.report,
      source:
        qualityCurrent && qualitySource
          ? { taskId: qualitySource.taskId, endFrame: qualitySource.endFrame, verify: verifyQuality }
          : undefined,
    },
    operationReceipts,
    captionProblem,
    exportRecovery: recovery,
    timelineExportStatus,
    previewLoadedKey,
    editAssistantDirty,
    setEditAssistantDirty,
    mcpActivity,
    setMcpActivity,
    setAiSource,
    sourceDuration,
    timeMap,
    identityMap,
    viewParams,
    setViewParams,
    editing,
    setEditing,
    analysisActivity,
    setAnalysisActivity,
    editorRevision,
    aiDraftStore,
    templateChosen,
    templateDrafts,
    previewSettings,
    setPreviewSettings,
    previewFailureKey,
    previewKey,
    previewAttempt,
    previewStarting,
    previewProblem,
    closePreview,
    timelineActive,
    setTimelineActive,
    timeline,
    setTimeline,
    template,
    selectTemplate,
    aiSource,
    loadSmartEditResult,
    storage,
    localFilesBusy,
    withLocalFiles,
    chooseLibraryMediaFiles,
    importLibraryMediaFiles,
    editorProject,
    renderMode,
    setRenderMode,
    cloudLoading: Boolean(login.restoring || (token && !cloudReady && !cloudError)),
    cloudReady,
    cloudError,
    resetEditor,
    page,
    setPage,
    apiBase,
    token,
    clearLogin: login.clear,
    restoringLogin: login.restoring,
    user,
    setUser,
    phone,
    setPhone,
    code,
    setCode,
    codeWait,
    setCodeWait,
    loginOpen,
    setLoginOpen,
    serverConfig,
    notice,
    setNotice,
    error,
    setError,
    busy: busy || login.restoring || previewStarting,
    assets,
    setAssets,
    mediaCatalog,
    setMediaCatalog,
    transcript,
    setTranscript,
    paramsText,
    setParamsText,
    subtitles,
    setSubtitles,
    profile,
    setProfile,
    previewUrl,
    setPreviewUrl,
    activeTask,
    setActiveTask,
    render,
    output,
    exportFingerprint,
    models,
    setModels,
    jobs,
    setJobs,
    query,
    setQuery,
    paramsInput,
    textInput,
    assetInput,
    fingerprint,
    run,
    refresh,
    parsedParams,
    compose,
    choose,
    importParams,
    startPreview,
    startExport,
    cancelExport,
    exportMovie,
    exportReceipt,
    resumeExport,
    transcribeMain,
    analyzeSpeech,
    canTranscribe,
    speech: speech?.result,
    speechError: speech?.error,
    speechProgress,
    cancelTranscription,
    downloadParams,
    signIn,
    sendCode,
    progress,
    transcribing,
  };
}
export type AppController = ReturnType<typeof useAppController>;
