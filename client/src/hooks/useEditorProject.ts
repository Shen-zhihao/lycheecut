// 管理当前账号的剪辑工程，保存与打开均携带本次工作区标识。
import { readTimeline, readTimelineBook, type TimelineBook } from '@/domain/timelineBook';
import { bindTimelineAssets } from '@/domain/timeline';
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
type McpSaveScope = { sessionId: string; snapshotId: string };
export type EditorProjectCloudSync = (value: {
  id: string;
  name: string;
  revision: string;
  localUpdatedAt: number;
}) => Promise<void>;
function draftOf(snapshot: EditorSnapshot, name: string) {
  return {
    editing: normalizeEditing(snapshot.editing),
    template_chosen: snapshot.templateChosen ?? true,
    template_states: snapshot.templateDrafts ?? {},
    timeline: snapshot.timeline ?? null,
    timeline_book:
      snapshot.timelineBook && snapshot.timelineBook.tabs.length > 1 ? snapshot.timelineBook : undefined,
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
    const saved = await invoke<SavedProject>('save_editor_project', {
      workspaceId,
      id: independent ? null : target.id,
      revision: independent ? null : target.revision,
      draft: draftOf(snapshot, title),
      speech,
      mcpScope,
      saveCopy,
    });
    if (
      !saved ||
      typeof saved.id !== 'string' ||
      !saved.id ||
      (independent ? saved.id === target.id : !saveCopy && target.id && saved.id !== target.id) ||
      typeof saved.revision !== 'string' ||
      !saved.revision ||
      typeof saved.speech_incomplete !== 'boolean' ||
      !Number.isSafeInteger(saved.updated_at)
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
    if (result.id !== projectId || (expectedRevision !== undefined && result.revision !== expectedRevision)) {
      throw Error('工程版本已变化，请重新选择。');
    }
    const next: EditorSnapshot = {
      editing: result.draft.editing ?? undefined,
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
    const restored = restoredSpeech(result.speech, result.assets);
    if (beforeApply) await beforeApply();
    apply(next);
    const sources = restored.sources.size ? restored.sources : undefined;
    rememberSpeech(sources, restored.incomplete || result.speech_incomplete);
    setSpeechChanged(false);
    setAccepted(undefined);
    const evidence = readSavedMovie(result.saved_movie);
    setPreviousMovie(
      evidence && !result.missing_slots.length
        ? { revision: result.revision, evidence, checked: false }
        : undefined
    );
    setId(result.id);
    setRevision(result.revision);
    setName(result.draft.name);
    setBaseline(fingerprint(next, result.draft.name));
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
    () => invoke<EditorProjectList>('list_editor_projects', { workspaceId }),
    [workspaceId]
  );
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
