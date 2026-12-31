// 独立剪辑工作区只依赖本接口。登录和外部连接属于可选适配层。
import type { AnalysisActivity } from '@/smartEditApply';
import type { SmartEditDraft } from '@/smartEditDraft';
import type { TemplateDraft } from '@/domain/templateDrafts';
import type { TemplateSelection } from '@/templates';
import type { Job, Model, PublicConfig, User } from '@/api';
import type { ComposeTask, LocalAsset, RenderEvent } from '@/native';
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { StorageConfig } from '@/hooks/useStorage';
import type { OperationReceipts } from '@/domain/editReceipts';
import type { QualityReport } from '@/domain/exportQuality';
import type { PreviewSettings } from '@/lib/previewPolicy';
import type { McpActivity } from '@/domain/editorControl';
import type { SmartEditSource } from '@/smartEditResult';
import type { useEditorProject } from '@/hooks/useEditorProject';
import type { Editing } from '../../../../../../packages/renderer/runtime/editing.js';
import type { Timeline } from '@/domain/timeline';
import type { ChangeEvent, RefObject } from 'react';

type Project = ReturnType<typeof useEditorProject>;
export type ProjectAction = 'create' | 'open' | 'save_copy';
export type ProjectActionRequest = (
  action: ProjectAction,
  options: {
    signal: AbortSignal;
    check: () => Promise<void>;
    beforeStart: () => void;
    mcpScope: { sessionId: string; snapshotId: string };
    direct?: boolean;
  }
) => Promise<boolean>;
export type EditorPage = 'edit';
export type EditorViewParams = Record<string, unknown>;
export type McpExport = {
  sessionId: string;
  snapshotId: string;
  operationId: string;
  jobId: string;
};

export interface EditorController {
  // 工程与时间线
  timelineBook: import('@/domain/timelineBook').TimelineBook;
  setTimelineBook: (book: import('@/domain/timelineBook').TimelineBook) => void;
  timeline?: MultitrackTimeline;
  setTimeline: (
    value:
      | MultitrackTimeline
      | undefined
      | ((current: MultitrackTimeline | undefined) => MultitrackTimeline | undefined)
  ) => void;
  timelineActive: boolean;
  setTimelineActive: (value: boolean, assets?: Record<string, LocalAsset>) => void;
  editing: Editing;
  setEditing: (value: Editing | ((current: Editing) => Editing)) => void;
  subtitles: boolean;
  setSubtitles: (value: boolean) => void;
  assets: Record<string, LocalAsset>;
  mediaCatalog: import('@/domain/mediaCatalog').MediaCatalog;
  setMediaCatalog: (value: import('@/domain/mediaCatalog').MediaCatalog) => void;
  setAssets: (
    value: Record<string, LocalAsset> | ((current: Record<string, LocalAsset>) => Record<string, LocalAsset>)
  ) => void;
  template: TemplateSelection;
  selectTemplate: (value: TemplateSelection) => void;
  templateChosen: boolean;
  templateDrafts: Record<string, TemplateDraft>;
  paramsText: string;
  setParamsText: (value: string) => void;
  transcript: string;
  setTranscript: (value: string) => void;
  profile: 'light' | 'balanced' | 'fast';
  setProfile: (value: 'light' | 'balanced' | 'fast') => void;
  aiSource?: SmartEditSource;
  setAiSource: (value: SmartEditSource | undefined) => void;
  aiDraftStore: Map<string, SmartEditDraft>;
  sourceDuration: number;
  identityMap: ReturnType<
    typeof import('../../../../../../packages/renderer/runtime/automation.js').createTimeMap
  >;
  timeMap: ReturnType<
    typeof import('../../../../../../packages/renderer/runtime/automation.js').createTimeMap
  >;
  viewParams: () => EditorViewParams;
  setViewParams: (value: EditorViewParams) => void;
  parsedParams: () => Record<string, unknown>;
  compose: (
    path?: string,
    preview?: { timeline: Timeline; editing: Editing; subtitles: boolean },
    rootId?: string
  ) =>
    | ComposeTask
    | {
        schema_version: 1;
        kind: 'timeline';
        timeline: import('@/domain/timelineBook').RenderTimeline;
        editing: Editing;
        subtitles: boolean;
        assets: ReturnType<typeof import('@/native').rendererAssets>;
        output: { path: string };
      };
  captionProblem: string;
  editorRevision: string;
  editorProject: Project;
  onProjectDeleted?: (id: string) => Promise<void>;
  operationReceipts: OperationReceipts;
  fingerprint: string;
  exportFingerprint: string;
  exportQuality?: {
    report: QualityReport;
    source?: { taskId: string; endFrame: number; verify: () => Promise<boolean> };
  };
  previewSettings?: PreviewSettings;
  setPreviewSettings: (value: PreviewSettings | undefined) => void;
  previewFailureKey: string;
  previewKey: string;
  previewAttempt: string;
  previewStarting: boolean;
  previewProblem: string;
  previewLoadedKey: string;
  previewUrl: string;
  setPreviewUrl: (value: string) => void;
  activeTask: string;
  setActiveTask: (value: string) => void;
  renderMode: 'preview' | 'export' | '';
  setRenderMode: (value: 'preview' | 'export' | '') => void;
  render: RenderEvent | null;
  textInput: RefObject<HTMLInputElement | null>;
  output: string;
  movieReview?: {
    outputId: string;
    checked: boolean;
    frames: number;
    subtitles: boolean;
    quality?: QualityReport;
    confirmed: boolean;
  };
  exportRecovery: ReturnType<typeof import('@/domain/exportResume').templateResume>;
  timelineExportStatus: (delivery?: import('@/domain/delivery').Delivery) => {
    canPause: boolean;
    message?: string;
    resume?: () => Promise<void>;
  };
  localFilesBusy: boolean;
  busy: boolean;
  storage: {
    config: StorageConfig | null;
    error: string;
    progress: unknown;
    changing: boolean;
    refresh: () => Promise<void>;
    change: (root: string, migrate: boolean) => Promise<unknown>;
    remove: (root: string) => Promise<void>;
  };
  withLocalFiles: <T>(action: () => Promise<T>) => Promise<T>;
  chooseLibraryMediaFiles: (sessionId: string, snapshotId: string) => Promise<LocalAsset[] | null>;
  importLibraryMediaFiles: (
    filePaths: string[],
    sessionId: string,
    snapshotId: string
  ) => Promise<LocalAsset[]>;
  closePreview: (resumeAutomatically?: boolean) => Promise<void>;
  startPreview: (
    preview?: { timeline: Timeline; editing: Editing; subtitles: boolean },
    candidateId?: string
  ) => Promise<void>;
  startExport: (delivery?: import('@/domain/delivery').Delivery) => Promise<void>;
  cancelExport: () => Promise<void>;
  exportMovie: (
    authorized?: () => boolean,
    checkSession?: () => Promise<void>,
    beforeStart?: () => void,
    outputPath?: string,
    options?: { mcpExport: McpExport }
  ) => Promise<string | undefined>;
  exportReceipt: (outputId: string) => Promise<
    | {
        outputId: string;
        frames: number;
        audioSamples: number;
        subtitles: boolean;
        fullDecode: boolean;
        quality?: QualityReport;
      }
    | undefined
  >;
  resumeExport: () => Promise<void>;
  choose: (slot: string) => Promise<void>;
  // 本地识别
  canTranscribe: boolean;
  transcribing: boolean;
  transcribeMain: () => Promise<void>;
  analyzeSpeech: (
    refresh?: boolean,
    temporary?: boolean
  ) => Promise<ReturnType<typeof import('@/domain/timelineSpeech').projectSpeech> | undefined>;
  cancelTranscription: () => void;
  speech?: ReturnType<typeof import('@/domain/timelineSpeech').projectSpeech>;
  speechError?: string;
  speechProgress: string;
  // 会话、页面和可选业务入口
  page: EditorPage;
  setPage: (value: EditorPage) => void;
  apiBase: string;
  token: string;
  user: User | null;
  serverConfig: PublicConfig | null;
  cloudError: string;
  cloudLoading: boolean;
  jobs: Job[];
  setJobs: (value: Job[] | ((current: Job[]) => Job[])) => void;
  models: Model[];
  run: (action: () => Promise<void>) => Promise<void>;
  refresh: () => Promise<void>;
  loadSmartEditResult: (
    jobId: string,
    confirm: (message: string) => Promise<boolean>,
    intoCurrent?: boolean,
    expectedRevision?: string
  ) => Promise<boolean>;
  setLoginOpen: (value: boolean) => void;
  setNotice: (value: string) => void;
  setError: (value: string) => void;
  error: string;
  setAnalysisActivity: (value: AnalysisActivity) => void;
  analysisActivity: AnalysisActivity;
  setMcpActivity: (value: McpActivity | undefined) => void;
  mcpActivity?: McpActivity;
  setEditAssistantDirty: (value: boolean) => void;
  editAssistantDirty: boolean;
  resetEditor: () => void;
  downloadParams: () => Promise<void>;
  importParams: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
}

export type SmartEditorPage = EditorController;
