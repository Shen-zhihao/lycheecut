// 管理当前账号的剪辑工程，保存与打开均携带本次工作区标识。
import { readTimeline, readTimelineBook, resolveSequences, type TimelineBook } from '@/domain/timelineBook';
import { readMediaCatalog, type MediaCatalog } from '@/domain/mediaCatalog';
import { isProjectAsset, readRelinkReport } from '@/components/EditorProjectBar/lib/relinkAssets';
import { bindTimelineAssets, timelineLimits } from '@/domain/timeline';
import type { MultitrackTimeline } from '@/domain/multitrack';
import { readOriginals } from '@/domain/editReview';
import { restoredSpeech, type SourceSpeech } from '@/domain/timelineSpeech';
import type { Editing } from '../../../packages/renderer/runtime/editing';
import { normalizeEditing } from '../../../packages/renderer/runtime/editing.js';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { readSavedMovie, type SavedMovie, type OperationReceipts } from '@/domain/editReceipts';
import { invoke, type LocalAsset } from '@/native';
import type { SmartEditSource } from '@/smartEditResult';
import { defaultTemplate, type TemplateSelection } from '@/templates';
import type { TemplateDraft } from '@/domain/templateDrafts';

export interface EditorSnapshot {
  editing?: Editing;
  templateChosen?: boolean;
  templateDrafts?: Record<string, TemplateDraft>;
  timelineActive?: boolean;
  timeline?: MultitrackTimeline;
  timelineBook?: TimelineBook;
  template?: TemplateSelection;
  assets: Record<string, LocalAsset>;
  mediaCatalog?: MediaCatalog;
  transcript: string;
  paramsText: string;
  subtitles: boolean;
  profile: 'light' | 'balanced' | 'fast';
  aiSource?: SmartEditSource;
}
export interface EditorProjectSummary {
  id: string;
  name: string;
  revision: string;
  updated_at: number;
}
export interface EditorProjectList {
  items: EditorProjectSummary[];
  unavailable_roots: number;
  unreadable_files: number;
}
type SavedProject = { id: string; revision: string; updated_at: number; speech_incomplete: boolean };
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function projectRecord(
  value: unknown
): value is Record<string, unknown> & Pick<SavedProject, 'id' | 'revision' | 'updated_at'> {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    !!value.id.trim() &&
    typeof value.revision === 'string' &&
    !!value.revision.trim() &&
    typeof value.updated_at === 'number' &&
    Number.isSafeInteger(value.updated_at) &&
    value.updated_at >= 0 &&
    value.updated_at <= 8640000000000000
  );
}
function savedProject(value: unknown): value is SavedProject {
  return projectRecord(value) && typeof value.speech_incomplete === 'boolean';
}
function readProjectList(value: unknown): EditorProjectList {
  const invalid = Error('无法读取完整的工程列表，请刷新后重试。');
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    typeof value.unavailable_roots !== 'number' ||
    !Number.isSafeInteger(value.unavailable_roots) ||
    value.unavailable_roots < 0 ||
    typeof value.unreadable_files !== 'number' ||
    !Number.isSafeInteger(value.unreadable_files) ||
    value.unreadable_files < 0
  )
    throw invalid;
  const items = value.items.map((item: unknown) => {
    if (!projectRecord(item) || typeof item.name !== 'string' || !item.name.trim()) throw invalid;
    return { id: item.id, revision: item.revision, updated_at: item.updated_at, name: item.name };
  });
  return { items, unavailable_roots: value.unavailable_roots, unreadable_files: value.unreadable_files };
}
type McpSaveScope = { sessionId: string; snapshotId: string };
export type EditorProjectCloudSync = (value: {
  id: string;
  name: string;
  revision: string;
  localUpdatedAt: number;
}) => Promise<void>;
function draftOf(snapshot: EditorSnapshot, name: string) {
  const catalog = snapshot.mediaCatalog;
  return {
    media_catalog:
      catalog && (catalog.bins.length || catalog.collections.length || Object.keys(catalog.entries).length)
        ? catalog
        : undefined,
    editing: normalizeEditing(snapshot.editing),
    template_chosen: snapshot.templateChosen ?? true,
    template_states: snapshot.templateDrafts ?? {},
    timeline: snapshot.timeline ?? null,
    timeline_book:
      snapshot.timelineBook &&
      (snapshot.timelineBook.tabs.length > 1 || snapshot.timelineBook.tabs[0]?.name !== '主剪辑')
        ? snapshot.timelineBook
        : undefined,
    timeline_active: snapshot.timelineActive ?? Boolean(snapshot.timeline),
    template_id: snapshot.template?.id || 'pip-lineart',
    template_hash: snapshot.template?.hash || '',
    template_manifest: snapshot.template?.manifest ?? null,
    name,
    assets: Object.fromEntries(
      Object.entries(snapshot.assets).map(([slot, file]) => [
        slot,
        {
          asset_id: file.asset_id,
          name: file.name,
          kind: file.kind,
          duration: file.duration ?? null,
          has_audio: file.has_audio ?? null,
        },
      ])
    ),
    transcript: snapshot.transcript,
    params_text: snapshot.paramsText,
    subtitles: snapshot.subtitles,
    profile: snapshot.profile,
    ai_source: snapshot.aiSource ?? null,
  };
}
// Paths and availability are runtime state, not changes to the editable project.
const fingerprint = (snapshot: EditorSnapshot, name: string) => JSON.stringify(draftOf(snapshot, name));
export function useEditorProject(
  workspaceId: string,
  snapshot: EditorSnapshot,
  apply: (value: EditorSnapshot) => void,
  receipts: OperationReceipts,
  cloudSync?: EditorProjectCloudSync
) {
  const [name, setName] = useState('未命名工程');
  const [id, setId] = useState<string | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [baseline, setBaseline] = useState(() => fingerprint(snapshot, '未命名工程'));
  const [generation, setGeneration] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const writing = useRef<{ draft: string; speech: number; task: Promise<SavedProject> } | undefined>(
    undefined
  );
  const version = useRef({ workspaceId, generation, id, revision });
  useLayoutEffect(() => {
    version.current = { workspaceId, generation, id, revision };
    writing.current = undefined;
    setSaving(false);
    setSaveError('');
    return () => {
      writing.current = undefined;
    };
  }, [workspaceId, generation]);
  const [speechSources, setSpeechSources] = useState<Map<string, SourceSpeech>>();
  const [previousMovie, setPreviousMovie] = useState<{
    revision: string;
    evidence: SavedMovie;
    checked: boolean;
  }>();
  const [accepted, setAccepted] = useState<{ generation: number; candidateId: string; draft: string }>();
  const speechRevision = useRef(0);
  const indexWrites = useRef(new Set<Promise<void>>());
  const [speechChanged, setSpeechChanged] = useState(false);
  const [speechIncomplete, setSpeechIncomplete] = useState(false);
  function rememberSpeech(sources?: Map<string, SourceSpeech>, incomplete = false) {
    speechRevision.current++;
    setSpeechSources(sources);
    setSpeechChanged(Boolean(sources));
    setSpeechIncomplete(incomplete);
  }
  // 模板切换不改变工程代次。打开、新建或导入时才分配新的草稿身份。
  const receiptProject = id ?? 'draft-' + generation;
  const current = fingerprint(snapshot, name);
  const latestDraft = useRef(current);
  useLayoutEffect(() => {
    latestDraft.current = current;
  }, [current]);
  useLayoutEffect(() => {
    if (!saving && !speechChanged && current === baseline) setSaveError('');
  }, [saving, speechChanged, current, baseline]);
  function confirmCandidate(
    candidateId: string,
    plan: Pick<EditorSnapshot, 'timeline' | 'editing' | 'subtitles'>
  ) {
    setAccepted({
      generation,
      candidateId,
      draft: fingerprint(
        { ...snapshot, timeline: plan.timeline, editing: plan.editing, subtitles: plan.subtitles },
        name
      ),
    });
  }
  const confirmedId =
    accepted?.generation === generation && accepted.draft === current ? accepted.candidateId : undefined;
  async function persist(title: string, mcpScope?: McpSaveScope, saveCopy = false, independent = false) {
    if (!title.trim()) throw Error('请输入工程名称。');
    const target = version.current;
    if (target.generation !== generation || target.workspaceId !== workspaceId)
      throw Error('工程已切换，请重新核对。');
    if (Object.values(snapshot.assets).some((file) => !file.asset_id))
      throw Error('请重新导入素材，将副本存入工作目录后再保存工程。');
    const speech =
      speechSources &&
      Object.fromEntries([...speechSources].filter(([digest]) => /^[a-f0-9]{64}$/.test(digest)));
    const saved = await invoke<unknown>('save_editor_project', {
      workspaceId,
      id: independent ? null : target.id,
      revision: independent ? null : target.revision,
      draft: draftOf(snapshot, title),
      speech,
      mcpScope,
      saveCopy,
    });
    if (
      !savedProject(saved) ||
      (independent ? saved.id === target.id : !saveCopy && target.id && saved.id !== target.id)
    )
      throw Error('无法确认工程保存结果，请在工程列表中核对。');
    return saved;
  }
  function syncCloud(saved: SavedProject, title: string) {
    if (!cloudSync) return;
    const write = cloudSync({
      id: saved.id,
      name: title,
      revision: saved.revision,
      localUpdatedAt: saved.updated_at,
    });
    indexWrites.current.add(write);
    void write.finally(() => indexWrites.current.delete(write));
  }
  async function save(onSaved?: (saved: SavedProject) => void, mcpScope?: McpSaveScope, independent = false) {
    const savingSpeech = speechRevision.current;
    const previous = writing.current;
    if (previous) {
      if (mcpScope || onSaved || independent) throw Error('正在保存工程，请完成后再操作。');
      if (previous.draft === current && previous.speech === savingSpeech) return previous.task;
      await previous.task;
      if (writing.current) throw Error('工程内容已变化，请等待自动保存完成。');
    }
    if (
      latestDraft.current !== current ||
      version.current.generation !== generation ||
      version.current.workspaceId !== workspaceId
    )
      throw Error('工程已切换，请重新核对。');
    setSaving(true);
    setSaveError('');
    const task = persist(name, mcpScope, false, independent);
    writing.current = { draft: current, speech: savingSpeech, task };
    try {
      const saved = await task;
      if (writing.current?.task !== task) throw Error('工程已切换，请重新核对。');
      version.current = { workspaceId, generation, id: saved.id, revision: saved.revision };
      if (speechRevision.current === savingSpeech) {
        setSpeechIncomplete(saved.speech_incomplete);
        if (!saved.speech_incomplete) setSpeechChanged(false);
        else if (speechChanged) setSaveError('工程已保存，实录缓存不完整。');
      }
      if (!id)
        for (const entry of receipts.values()) {
          if (entry?.workspace === workspaceId && entry.project === receiptProject) entry.project = saved.id;
        }
      setId(saved.id);
      setRevision(saved.revision);
      if (independent) {
        setPreviousMovie(undefined);
        setAccepted(undefined);
        setGeneration((value) => value + 1);
      }
      setBaseline(current);
      syncCloud(saved, name);
      onSaved?.(saved);
      return saved;
    } catch (reason) {
      if (writing.current?.task === task)
        setSaveError('自动保存失败，当前修改仍在。请检查工作目录或工程版本。');
      throw reason;
    } finally {
      if (writing.current?.task === task) {
        writing.current = undefined;
        setSaving(false);
      }
    }
  }
  async function flush() {
    if (!name.trim()) throw Error('请输入工程名称。');
    const speech = speechRevision.current;
    const saved = await save();
    if (latestDraft.current !== current || speech !== speechRevision.current)
      throw Error('保存期间工程已变化，请等待最新修改保存完成。');
    if (speechChanged && saved.speech_incomplete) throw Error('实录缓存未完整保存，请核对工作目录后重试。');
  }
  async function open(
    projectId: string,
    beforeApply?: () => void | Promise<void>,
    expectedRevision?: string
  ) {
    const target = version.current;
    const speech = speechRevision.current;
    function checkCurrent() {
      if (
        version.current !== target ||
        target.workspaceId !== workspaceId ||
        target.generation !== generation ||
        latestDraft.current !== current ||
        speechRevision.current !== speech ||
        writing.current
      )
        throw Error('当前工程或未保存的修改已变化，请重新选择。');
    }
    checkCurrent();
    const result = await invoke<{
      id: string;
      revision: string;
      assets: Record<string, LocalAsset>;
      missing_slots: string[];
      draft: ReturnType<typeof draftOf>;
      saved_movie?: unknown;
      speech?: unknown;
      speech_incomplete?: boolean;
    }>('open_editor_project', { workspaceId, id: projectId });
    checkCurrent();
    if (
      !result ||
      result.id !== projectId ||
      typeof result.revision !== 'string' ||
      !result.revision ||
      (expectedRevision !== undefined && result.revision !== expectedRevision)
    ) {
      throw Error('工程版本已变化，请重新选择。');
    }
    if (
      !result.draft ||
      typeof result.draft.name !== 'string' ||
      !result.draft.name.trim() ||
      typeof result.draft.transcript !== 'string' ||
      typeof result.draft.params_text !== 'string' ||
      typeof result.draft.subtitles !== 'boolean' ||
      !['light', 'balanced', 'fast'].includes(result.draft.profile) ||
      !Array.isArray(result.missing_slots) ||
      !record(result.assets)
    )
      throw Error('工程存档不完整，请选择其他版本。');
    const missing = new Set(result.missing_slots);
    const files = Object.entries(result.assets);
    if (
      files.length > timelineLimits.assets ||
      missing.size !== result.missing_slots.length ||
      result.missing_slots.some((slot) => typeof slot !== 'string' || !Object.hasOwn(result.assets, slot)) ||
      files.some(([slot, file]) => !isProjectAsset(file) || Boolean(file.missing) !== missing.has(slot))
    )
      throw Error('工程的素材列表不完整或超出限制，请选择其他版本。');
    const next: EditorSnapshot = {
      editing: normalizeEditing(result.draft.editing ?? undefined),
      timelineActive: result.draft.timeline_active ?? Boolean(result.draft.timeline),
      timeline: result.draft.timeline == null ? undefined : readTimeline(result.draft.timeline),
      timelineBook: readTimelineBook(result.draft.timeline_book),
      template: result.draft.template_manifest
        ? {
            id: result.draft.template_id,
            hash: result.draft.template_hash || undefined,
            manifest: result.draft.template_manifest,
          }
        : snapshot.template
          ? defaultTemplate()
          : undefined,
      assets: result.assets,
      mediaCatalog: readMediaCatalog(
        result.draft.media_catalog,
        files.map(([, file]) => file.asset_id)
      ),
      transcript: result.draft.transcript,
      paramsText: result.draft.params_text,
      subtitles: result.draft.subtitles,
      profile: result.draft.profile,
      aiSource: result.draft.ai_source ?? undefined,
    };
    next.templateChosen = result.draft.template_chosen ?? true;
    next.templateDrafts = result.draft.template_states ?? {};
    if (next.timeline) {
      next.timeline.originals = readOriginals(next.timeline.originals);
      Object.assign(next, bindTimelineAssets(next.timeline, result.assets));
    }
    for (const tab of next.timelineBook?.tabs ?? []) {
      if (!tab.draft) continue;
      const { timeline, assets } = bindTimelineAssets(tab.draft.timeline, next.assets);
      tab.draft.timeline = { ...timeline, originals: readOriginals(tab.draft.timeline.originals) };
      next.assets = assets;
    }
    if (next.timeline && next.timelineBook) {
      const active = {
        timeline: next.timeline,
        editing: next.timelineActive
          ? normalizeEditing(next.editing)
          : normalizeEditing(next.timeline.inactiveMode?.editing ?? next.editing),
        subtitles: next.subtitles,
      };
      for (const tab of next.timelineBook.tabs) {
        if ((tab.draft ?? active).timeline.nested?.length)
          resolveSequences(next.timelineBook, active, tab.id);
      }
    }
    const restored = restoredSpeech(result.speech, result.assets);
    // 所有可能拒绝存档的解析均先于切换和外部请求的最终确认。
    const restoredDraft = fingerprint(next, result.draft.name);
    const evidence = readSavedMovie(result.saved_movie);
    if (beforeApply) {
      await beforeApply();
      checkCurrent();
    }
    apply(next);
    const sources = restored.sources.size ? restored.sources : undefined;
    rememberSpeech(sources, restored.incomplete || result.speech_incomplete);
    setSpeechChanged(false);
    setAccepted(undefined);
    setPreviousMovie(
      evidence && !result.missing_slots.length
        ? { revision: result.revision, evidence, checked: false }
        : undefined
    );
    setId(result.id);
    setRevision(result.revision);
    setName(result.draft.name);
    setBaseline(restoredDraft);
    setGeneration((value) => value + 1);
    return result.missing_slots;
  }
  function reset(next: EditorSnapshot) {
    rememberSpeech();
    setAccepted(undefined);
    setPreviousMovie(undefined);
    setId(null);
    setRevision(null);
    setName('未命名工程');
    setBaseline(fingerprint(next, '未命名工程'));
    setGeneration((value) => value + 1);
  }
  function importResult(next: EditorSnapshot, title: string) {
    apply(next);
    rememberSpeech();
    setAccepted(undefined);
    setPreviousMovie(undefined);
    setId(null);
    setRevision(null);
    setName(title.trim().slice(0, 120) || '智能剪辑方案');
    setBaseline('');
    setGeneration((value) => value + 1);
  }
  const list = useCallback(
    () => invoke<unknown>('list_editor_projects', { workspaceId }).then(readProjectList),
    [workspaceId]
  );
  const listBackups = useCallback(
    () => invoke<unknown>('list_editor_project_backups', { workspaceId }).then(readProjectList),
    [workspaceId]
  );
  async function restoreBackup(item: EditorProjectSummary) {
    if (
      version.current.workspaceId !== workspaceId ||
      version.current.generation !== generation ||
      writing.current
    )
      throw Error('工程已切换或正在保存，请重新选择备份。');
    const saved = await invoke<unknown>('restore_editor_project_backup', {
      workspaceId,
      id: item.id,
      revision: item.revision,
    });
    if (!savedProject(saved) || saved.id === item.id || saved.id === id)
      throw Error('无法确认恢复副本，请刷新工程列表核对。');
    return saved;
  }
  async function relinkAssets(update: (assets: Record<string, LocalAsset>) => void) {
    const target = version.current;
    if (
      !id ||
      !revision ||
      target.workspaceId !== workspaceId ||
      target.generation !== generation ||
      target.id !== id ||
      target.revision !== revision ||
      writing.current ||
      current !== baseline ||
      latestDraft.current !== current ||
      speechChanged
    )
      throw Error('请先保存当前工程，再找回离线素材。');
    let result: unknown;
    try {
      result = await invoke<unknown>('relink_editor_project_assets', { workspaceId, id, revision });
    } catch {
      throw Error('未能完成素材重连，请核对工程版本、文件夹和工作磁盘空间。');
    }
    if (result === null) return;
    if (target !== version.current || writing.current || latestDraft.current !== current)
      throw Error('工程已变化，未应用重连结果。');
    const report = readRelinkReport(result, snapshot.assets, snapshot.aiSource);
    if (report.found) {
      update(report.assets);
      // 相同摘要只改变运行时路径。沿用自动保存流程，写回旧工程解除离线标记后的版本。
      setBaseline('');
    }
    return report;
  }
  async function remove(item: EditorProjectSummary) {
    if (id === item.id && (revision !== item.revision || current !== baseline || speechChanged)) {
      throw Error('当前工程已更改，请先保存修改并刷新列表。');
    }
    const deleted = await invoke<unknown>('delete_editor_project', {
      workspaceId,
      id: item.id,
      revision: item.revision,
    });
    if (deleted !== item.id) throw Error('删除结果待核对，请刷新工程列表。');
    // 本机立即完成。删除后的索引更新排在已发出的保存请求之后，避免旧写入恢复已删除的记录。
    return { indexReady: Promise.allSettled(indexWrites.current) };
  }
  async function importLegacy() {
    const saved = await invoke<{ id: string } | null>('import_legacy_editor_project', { workspaceId });
    return saved ? open(saved.id) : null;
  }
  const savedMovie =
    previousMovie && revision === previousMovie.revision && current === baseline && !speechChanged
      ? previousMovie
      : undefined;
  async function recheckMovie() {
    if (!savedMovie || !id || !revision) throw Error('请先打开导出时保存的工程版本。');
    const pending = { ...savedMovie, checked: false };
    setPreviousMovie(pending);
    const result = readSavedMovie(
      await invoke<unknown>('recheck_saved_movie', { scope: { workspaceId, id, revision } })
    );
    const expected = pending.evidence;
    if (
      !result ||
      result.frames !== expected.frames ||
      result.audioSamples !== expected.audioSamples ||
      result.subtitles !== expected.subtitles
    ) {
      throw Error('成片已变化、已移除或记录不完整，请检查原文件。');
    }
    setPreviousMovie((old) => (old === pending ? { ...pending, checked: true } : old));
  }
  return {
    savedMovie,
    recheckMovie,
    confirmCandidate,
    confirmedId,
    speechSources,
    rememberSpeech,
    speechIncomplete,
    workspaceId,
    receiptProject,
    list,
    listBackups,
    restoreBackup,
    relinkAssets,
    remove,
    importLegacy,
    revision,
    draftFingerprint: current,
    draftFingerprintFor: (
      change: Partial<Pick<EditorSnapshot, 'timeline' | 'editing' | 'assets' | 'subtitles'>>
    ) => fingerprint({ ...snapshot, ...change }, name),
    name,
    setName,
    id,
    saving,
    saveError,
    keepDraftCopy: () => save(undefined, undefined, true),
    flush,
    dirty: current !== baseline || speechChanged || saving,
    generation,
    save,
    saveCopy: async (title: string, scope?: McpSaveScope) => {
      const saved = await persist(title, scope, true);
      syncCloud(saved, title);
      return saved;
    },
    open,
    reset,
    importResult,
  };
}
