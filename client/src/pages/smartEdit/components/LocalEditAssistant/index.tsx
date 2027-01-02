// 本机大模型剪辑助手。上下文只包含临时编号和可公开的时间线信息，结果必须先预览再应用。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useConfirm } from '@/components/Confirm';
import { Button, Icon, Input, Textarea } from '@/components/ui';
import { safeMessage } from '@/api';
import { invoke, isDesktop } from '@/native';
import { runScopedMedia } from '@/lib/scopedMedia';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { CursorHint } from '@/pages/smartEdit/lib/editCursors';
import type { EditScope, TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { frameTime } from '@/hooks/useEditorPlayback';
import { findLlmProviderPreset, llmProviderPresets, type LlmProviderPreset } from '@/data/llmProviders';
import {
  appendConversationTurn,
  clearConversation,
  readConversation,
  serializeConversation,
  type EditConversationTurn,
} from '@/domain/editConversation';
import {
  readProvider,
  readProviders,
  readModels,
  costText,
  usageRow,
  type ProviderSummary,
} from '@/domain/modelConnection';
import EditorSettings, { type SettingsView } from '@/pages/smartEdit/components/EditorSettings';
import WorkflowCards from '@/pages/smartEdit/components/WorkflowCards';
import ToolConnectorPanel from '@/pages/smartEdit/components/ToolConnectorPanel';
import { useCandidatePreview } from '@/pages/smartEdit/hooks/useCandidatePreview';
import {
  changeLabel,
  conversationStorageKey,
  conversationSummary,
} from '@/pages/smartEdit/components/LocalEditAssistant/lib/editCandidate';
import {
  captionDraft,
  inspectIntent,
  intentOptions,
  localRecognition,
  openIntent,
  planAssistantChanges,
  requestEdit,
  type AssistantDraft,
  type Candidate,
  type LocalEditIntent,
} from '@/pages/smartEdit/components/LocalEditAssistant/lib/clipIntent';
import StoryAssistant from '@/pages/smartEdit/components/LocalEditAssistant/components/StoryAssistant';
import './style.css';

export type { LocalEditIntent };

// 切换时间线会重新挂载助手，父级仍可保留上次的右键事件。
const consumedIntents = new WeakSet<LocalEditIntent>();

type ProviderDraft = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  providerType: string;
  presetId: string;
  apiKey: string;
  enabled: boolean;
};

const suggestedPrompts = [
  '删掉开头的寒暄，保留核心内容',
  '把第二句字幕改得更简洁',
  '把主视频音量降低到 -3 dB',
  '给重点句加入合适的空镜',
  '首段调成 60% 暖调，加标题「周末日记」',
  '第二段与前段叠化 12 帧，逐渐放大到 115%',
];

function providerDraftFromPreset(
  preset: LlmProviderPreset,
  model = preset.models[0]?.id ?? ''
): ProviderDraft {
  return {
    id: `${preset.id}-${
      model
        .replaceAll(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase() || 'model'
    }`,
    name: `${preset.label} · ${preset.models.find((item) => item.id === model)?.label ?? model}`,
    baseUrl: preset.baseUrl,
    model,
    providerType: preset.kind,
    presetId: preset.id,
    apiKey: '',
    enabled: true,
  };
}

const emptyProvider = providerDraftFromPreset(llmProviderPresets[0]);

function turnStatusLabel(status: EditConversationTurn['status']) {
  return {
    sending: '处理中',
    ready: '已回复',
    failed: '失败，可重试',
    candidate: '候选待确认',
    applied: '已应用',
  }[status];
}

function providerSummaryToDraft(provider: ProviderSummary): ProviderDraft {
  const preset =
    findLlmProviderPreset(provider.preset_id ?? undefined) ??
    findLlmProviderPreset(provider.id.split('-')[0]);
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.base_url,
    model: provider.model,
    providerType: provider.provider_type,
    presetId: preset?.id ?? 'custom',
    apiKey: '',
    enabled: provider.enabled,
  };
}

export default function LocalEditAssistant({
  app,
  onPending,
  active,
  previewed,
  previewReady,
  selection,
  intent,
  playheadFrame,
  timelineId,
  locked,
  previewing,
  preview,
  applied,
  referencedAssets = [],
  onClearReferences,
  seek,
  openSource,
}: {
  app: EditorController;
  onPending: (pending: boolean) => void;
  active: boolean;
  previewed?: TimelinePlan;
  previewReady: boolean;
  selection: EditScope;
  intent?: LocalEditIntent;
  playheadFrame: number;
  timelineId?: string;
  locked: boolean;
  previewing: boolean;
  preview: (plan?: TimelinePlan) => void;
  applied: (plan: TimelinePlan, hint?: CursorHint) => void;
  referencedAssets?: string[];
  onClearReferences?: () => void;
  seek: (frame: number) => void;
  openSource: (
    selection: import('@/pages/smartEdit/components/MediaLibrary/lib/sourceRange').SourceSelection
  ) => void;
}) {
  const confirm = useConfirm();
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [providerId, setProviderId] = useState('');
  const [providerDraft, setProviderDraft] = useState<ProviderDraft>(emptyProvider);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [storyOpen, setStoryOpen] = useState<'form' | 'vertical' | false>(false);
  const [storyBusy, setStoryBusy] = useState(false);
  const [quickView, setQuickView] = useState<SettingsView>();
  const [lastUsage, setLastUsage] = useState('');
  const discovery = useRef(0);
  const [saving, setSaving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [composer, setComposer] = useState<AssistantDraft>({ text: '' });
  const { text: draft, intent: bound } = composer;
  const lastIntent = useRef<string | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const [turns, setTurns] = useState<EditConversationTurn[]>([]);
  const [conversationLoadedKey, setConversationLoadedKey] = useState('');
  const request = useRef<string | undefined>(undefined);
  const transcription = useRef<AbortController | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [discoveringModels, setDiscoveringModels] = useState(false);
  const selectedPreset = findLlmProviderPreset(providerDraft.presetId) ?? llmProviderPresets[0];
  const conversationKey = conversationStorageKey(app.editorProject.id, timelineId);
  const target = bound && inspectIntent(app, selection, bound);
  const unavailable = typeof target === 'string' ? target : '';
  const localOnly = localRecognition(composer);
  const transcribe = bound?.kind === 'transcribe';
  const recognizing = transcribe && pending && app.localFilesBusy;
  const selectionKey = JSON.stringify([conversationKey, selection, referencedAssets, bound?.id, unavailable]);
  const { project, candidate, showCandidate, ownsPreview, ready, applying, apply, discard, error, setError } =
    useCandidatePreview<Candidate>({
      app,
      busy: locked || !!unavailable,
      selectionKey,
      preview,
      previewed,
      previewReady,
    });
  const otherPreview = (previewing || Boolean(previewed)) && !ownsPreview;
  const canSelect = !locked && !otherPreview && !applying && !pending;
  const canSend =
    !locked &&
    !pending &&
    !previewing &&
    !previewed &&
    !(bound ? candidate : candidate?.plan) &&
    !unavailable;
  const retry = turns.at(-1)?.status === 'failed' && turns.at(-1)?.question === draft.trim();
  const selectedCount = candidate ? candidate.proposal.changes.length - candidate.excluded.length : 0;
  const activeTurn = candidate?.proposal.contextId;
  const scopeTime = (frame: number) => frameTime(Math.round(app.timeMap.toOutput(frame / 30) * 30), 30);
  const sendLabel = localOnly
    ? retry
      ? '重试识别'
      : '本地识别'
    : transcribe
      ? retry
        ? '重试识别并发送'
        : '识别并发送'
      : retry
        ? '重试发送'
        : '发送剪辑要求';
  const assistant = useRef<HTMLElement>(null);
  useEffect(() => {
    if (active && (activeTurn || settingsOpen || toolsOpen || error || bound)) {
      const body = assistant.current?.parentElement;
      if (body) body.scrollTop = 0;
    }
  }, [active, activeTurn, settingsOpen, toolsOpen, error, bound]);
  const displayedTurns = useMemo(
    () => turns.map((turn) => conversationSummary(turn, activeTurn)),
    [turns, activeTurn]
  );
  // 有本次调用结果时保留用量入口，即使当前没有候选，避免错误响应把统计信息折叠掉。
  const compactConfigured =
    Boolean(providerId) && !settingsOpen && !toolsOpen && !candidate && !quickView && !lastUsage;

  useEffect(() => {
    if (!isDesktop) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void invoke<unknown>('list_llm_providers')
        .then(readProviders)
        .then((items) => {
          if (current !== revision) return;
          discovery.current++;
          setDiscoveredModels([]);
          setDiscoveringModels(false);
          setProviders(items);
          const selected = items.find((item) => item.enabled);
          if (selected) {
            setProviderId(selected.id);
            setProviderDraft(providerSummaryToDraft(selected));
          } else {
            setProviderId('');
            setProviderDraft(emptyProvider);
          }
        })
        .catch((reason) => {
          if (current === revision) setError(safeMessage(reason));
        });
    };
    refresh();
    window.addEventListener('lycheecut-model-saved', refresh);
    return () => {
      revision++;
      discovery.current++;
      window.removeEventListener('lycheecut-model-saved', refresh);
    };
  }, []);

  useLayoutEffect(() => {
    if (conversationLoadedKey && conversationLoadedKey !== conversationStorageKey(null, timelineId))
      setComposer({ text: '' });
    setError('');
    try {
      setTurns(readConversation(localStorage.getItem(conversationKey), conversationKey).turns);
      setConversationLoadedKey(conversationKey);
    } catch {
      setTurns([]);
      setConversationLoadedKey('');
      setError('暂时无法读取这条时间线的对话记录，本次剪辑仍可继续。');
    }
  }, [conversationKey]);

  useLayoutEffect(() => {
    if (!active) return;
    if (selection.kind === 'captions' && (!intent || consumedIntents.has(intent))) {
      if (bound) setError('');
      setComposer(captionDraft);
      return;
    }
    if (!intent || lastIntent.current === intent.id || consumedIntents.has(intent)) return;
    lastIntent.current = intent.id;
    consumedIntents.add(intent);
    if (previewed || previewing || applying) {
      setError('请先处理预览中的候选，再选择片段。');
      return;
    }
    setStoryOpen(false);
    setComposer((current) => openIntent(current, intent));
    setToolsOpen(false);
    setSettingsOpen(false);
    setError('');
  }, [intent, active, selection.kind, previewed, previewing, applying]);

  useLayoutEffect(() => {
    if (bound && active) input.current?.focus({ preventScroll: true });
  }, [bound, active]);

  useEffect(() => {
    if (conversationLoadedKey !== conversationKey) return;
    try {
      localStorage.setItem(conversationKey, serializeConversation({ key: conversationKey, turns }));
    } catch {
      setError('对话记录未能保存，本次剪辑仍可继续。');
    }
  }, [conversationKey, conversationLoadedKey, turns]);

  useEffect(() => {
    const value = Boolean(pending || candidate || draft.trim() || composer.previous || storyBusy);
    onPending(value);
    return () => onPending(false);
  }, [candidate, draft, composer.previous, onPending, pending, storyBusy]);

  // 换工程、选区或预览时取消本轮媒体任务。已发出的模型请求只能丢弃回执。
  useLayoutEffect(() => {
    setPending(false);
    return () => {
      request.current = undefined;
      transcription.current?.abort();
      transcription.current = undefined;
    };
  }, [project, selectionKey, previewed, previewing]);

  function setDraft(text: string) {
    setComposer((current) => ({ ...current, text }));
  }

  function leaveIntent() {
    setComposer((current) => current.previous ?? { text: '' });
    setError('');
  }

  async function reloadProviders() {
    const items = readProviders(await invoke<unknown>('list_llm_providers'));
    setProviders(items);
    const selected =
      items.find((item) => item.id === providerId && item.enabled) ?? items.find((item) => item.enabled);
    if (selected) {
      setProviderId(selected.id);
      setProviderDraft(providerSummaryToDraft(selected));
    } else {
      setProviderId('');
      setProviderDraft(emptyProvider);
    }
    discovery.current++;
    setDiscoveredModels([]);
    setDiscoveringModels(false);
  }

  async function saveProvider(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || discoveringModels) return;
    setSaving(true);
    setError('');
    try {
      const saved = readProvider(
        await invoke<unknown>('save_llm_provider', {
          input: {
            id: providerDraft.id,
            name: providerDraft.name,
            base_url: providerDraft.baseUrl,
            model: providerDraft.model,
            provider_type: providerDraft.providerType,
            preset_id: providerDraft.presetId,
            api_key: providerDraft.apiKey.trim() || null,
            enabled: providerDraft.enabled,
          },
        })
      );
      setProviders((old) => [...old.filter((item) => item.id !== saved.id), saved]);
      setProviderId(saved.enabled ? saved.id : '');
      setProviderDraft(providerSummaryToDraft(saved));
      setAdvancedOpen(false);
      setSettingsOpen(false);
      setError('');
    } catch (reason) {
      setError(safeMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  async function removeProvider() {
    if (!providerId || !(await confirm('删除当前模型配置？已保存的密钥也会一并删除。'))) return;
    try {
      await invoke('delete_llm_provider', { providerId });
      await reloadProviders();
      setError('');
    } catch (reason) {
      setError(safeMessage(reason));
    }
  }

  async function clearConversationHistory() {
    if (!turns.length || request.current || applying) return;
    const id = crypto.randomUUID();
    request.current = id;
    const accepted = await confirm('清空当前时间线的 AI 对话记录和待确认方案？已应用的剪辑会保留。');
    if (request.current !== id) return;
    request.current = undefined;
    if (!accepted) return;
    setTurns(clearConversation({ key: conversationKey, turns }).turns);
    discard();
    if (bound && candidate) leaveIntent();
    setError('');
  }

  async function send() {
    const question = draft.trim();
    if (!question || !canSend || request.current) return;
    if (!localOnly && !providerId) {
      setQuickView('models');
      return;
    }
    const id = crypto.randomUUID();
    request.current = id;
    setPending(true);
    setLastUsage('');
    setError('');
    try {
      const result = await requestEdit({
        app,
        id,
        playheadFrame,
        selection,
        draft: composer,
        referencedAssets,
        current: () => request.current === id,
        transcribeAsset: (job) => {
          const controller = new AbortController();
          transcription.current = controller;
          return runScopedMedia(job, controller.signal, () => {});
        },
        complete: async (messages) => {
          const selected = providers.find((row) => row.id === providerId && row.enabled);
          if (!selected) throw Error('请选择已启用的模型。');
          const reply = await invoke<unknown>('complete_llm_edit', {
            input: { provider_id: providerId, expected_model: selected.model, messages },
          }).finally(() => window.dispatchEvent(new Event('lycheecut-usage-updated')));
          if (request.current === id && reply && typeof reply === 'object') {
            if ('usageSaved' in reply && !reply.usageSaved) {
              setLastUsage('调用记录未保存，请检查存储空间。');
            } else if ('usage' in reply && usageRow(reply.usage)) {
              const usage = reply.usage;
              setLastUsage(
                '本次 · ' +
                  (usage.total === null ? '用量未知' : usage.total.toLocaleString() + ' Token') +
                  ' · ' +
                  costText(usage)
              );
            }
          }
          return reply;
        },
      });
      if (!result || request.current !== id) return;
      showCandidate({ ...result, selectionKey, excluded: [] });
      const { proposal } = result;
      const createdAt = Date.now();
      setTurns(
        (old) =>
          appendConversationTurn(
            { key: conversationKey, turns: old },
            {
              id,
              question,
              createdAt,
              reply:
                proposal.kind === 'transcribe'
                  ? `生成了 ${proposal.changes[0].captions.length} 句选段字幕，等待确认。`
                  : `提出了 ${proposal.changes.length} 项剪辑建议。`,
              status: 'candidate',
            }
          ).turns
      );
      if (!bound)
        setComposer((current) => (current.text.trim() === question ? { ...current, text: '' } : current));
    } catch (reason) {
      if (request.current !== id) return;
      const message = safeMessage(reason);
      setTurns(
        (old) =>
          appendConversationTurn(
            { key: conversationKey, turns: old },
            {
              id,
              question,
              reply: '未生成候选，请检查选区和剪辑要求后重试。',
              status: 'failed',
              createdAt: Date.now(),
            }
          ).turns
      );
      setError(message);
    } finally {
      if (request.current === id) {
        request.current = undefined;
        transcription.current = undefined;
        setPending(false);
      }
    }
  }

  function toggleChange(index: number) {
    if (!candidate || !canSelect) return;
    const excluded = candidate.excluded.includes(index)
      ? candidate.excluded.filter((item) => item !== index)
      : [...candidate.excluded, index];
    setError('');
    try {
      const selected = planAssistantChanges(app, candidate.snapshot, candidate.proposal, excluded);
      showCandidate({ ...candidate, excluded, ...selected });
    } catch (reason) {
      showCandidate({ ...candidate, excluded, plan: undefined, tracks: [] });
      setError(safeMessage(reason));
    }
  }

  function applySelected() {
    if (!candidate || pending || unavailable) return;
    const action =
      candidate.proposal.kind === 'transcribe'
        ? `用识别出的 ${candidate.proposal.changes[0].captions.length} 句更新选段字幕？段外字幕保留，可撤销。`
        : `应用选中的 ${selectedCount} 项剪辑修改？原素材保持不变，可撤销。`;
    void apply(action, (plan) => {
      app.setTimeline(plan.timeline);
      app.setEditing(plan.editing);
      app.setSubtitles(plan.subtitles);
      if (candidate.hint) applied(plan, candidate.hint);
      else applied(plan);
      if (bound) leaveIntent();
      const appliedAt = Date.now();
      setTurns((old) =>
        old.map((turn) =>
          turn.id === candidate.proposal.contextId
            ? { ...turn, status: 'applied', reply: `已应用 ${selectedCount} 项剪辑修改。`, appliedAt }
            : turn
        )
      );
      app.setNotice(
        candidate.proposal.kind === 'transcribe'
          ? '已更新选段字幕，可使用撤销恢复。'
          : '已应用大模型剪辑方案，可使用撤销恢复。'
      );
    });
  }

  function selectProvider(id: string) {
    discovery.current++;
    setDiscoveringModels(false);
    setLastUsage('');
    const selected = providers.find((item) => item.id === id);
    setProviderId(id);
    setDiscoveredModels([]);
    setProviderDraft(selected ? providerSummaryToDraft(selected) : emptyProvider);
  }

  function selectPreset(preset: LlmProviderPreset) {
    discovery.current++;
    setDiscoveringModels(false);
    setProviderDraft(providerDraftFromPreset(preset));
    setProviderId('');
    setDiscoveredModels([]);
    setAdvancedOpen(false);
    setError('');
  }

  function selectModel(model: string) {
    setProviderDraft((old) => ({
      ...old,
      model,
      ...(old.id.startsWith('quick-') ? { name: (selectedPreset.label + ' · ' + model).slice(0, 100) } : {}),
    }));
  }

  async function discoverModels() {
    if (discoveringModels || saving) return;
    const draft = providerDraft;
    const ticket = ++discovery.current;
    setDiscoveringModels(true);
    setError('');
    try {
      const models = readModels(
        await invoke<unknown>('list_llm_models', {
          providerId: draft.id,
          baseUrl: draft.baseUrl,
          apiKey: draft.apiKey.trim() || undefined,
        })
      );
      if (ticket !== discovery.current) return;
      setDiscoveredModels(models);
      if (!models.includes(draft.model)) selectModel(models[0]);
    } catch (reason) {
      if (ticket === discovery.current) setError(safeMessage(reason));
    } finally {
      if (ticket === discovery.current) setDiscoveringModels(false);
    }
  }

  if (storyOpen)
    return (
      <section
        ref={assistant}
        className="local-edit-assistant"
        hidden={!active}
        data-shortcuts="true"
        data-candidate={!!previewed}
        aria-label="智能成片助手"
      >
        <StoryAssistant
          app={app}
          onPending={setStoryBusy}
          openSource={openSource}
          active={active}
          initialText={storyOpen === 'vertical' ? '重构为 9:16 竖屏版' : draft}
          vertical={storyOpen === 'vertical'}
          selection={selection}
          head={playheadFrame}
          references={referencedAssets}
          provider={providers.find((item) => item.id === providerId && item.enabled)}
          previewed={previewed}
          previewReady={previewReady}
          preview={preview}
          locked={locked}
          seek={seek}
          close={() => setStoryOpen(false)}
          commit={(plan, usedRequest) => {
            app.setTimeline(plan.timeline);
            app.setEditing(plan.editing);
            app.setSubtitles(plan.subtitles);
            applied(plan);
            // 仅消费本次生成候选时真正使用的普通草稿，放弃预览和快捷入口保留原文。
            if (storyOpen === 'form' && usedRequest?.trim())
              setComposer((current) =>
                !current.intent && !current.previous && current.text === usedRequest ? { text: '' } : current
              );
            setStoryOpen(false);
            app.setNotice('已应用成片方案，可一步撤销。');
          }}
        />
      </section>
    );
  return (
    <section
      ref={assistant}
      className="local-edit-assistant"
      hidden={!active}
      data-candidate={!!candidate}
      data-settings={settingsOpen}
      data-shortcuts={toolsOpen}
      aria-label="大模型剪辑助手"
    >
      <div className={`local-edit-assistant-toolbar${compactConfigured ? ' is-compact' : ''}`}>
        {compactConfigured ? (
          <label className="local-edit-model-compact">
            <span className="sr-only">模型</span>
            <select
              className="local-edit-model-summary"
              aria-label="模型"
              title={providerDraft.name}
              value={providerId}
              onChange={(event) => selectProvider(event.target.value)}
              disabled={pending || saving || discoveringModels}
            >
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name.includes(provider.model)
                    ? provider.name
                    : provider.name + ' · ' + provider.model}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            <span>模型</span>
            <select
              value={providerId}
              onChange={(event) => selectProvider(event.target.value)}
              disabled={pending || saving || discoveringModels}
            >
              <option value="">未配置</option>
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name.includes(provider.model)
                    ? provider.name
                    : provider.name + ' · ' + provider.model}
                  {!provider.enabled ? '（已停用）' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="local-edit-toolbar-actions">
          {!compactConfigured && referencedAssets.length > 0 && (
            <button type="button" className="local-edit-reference-count" onClick={onClearReferences}>
              已引用 {referencedAssets.length} 项 · 清除
            </button>
          )}
          {!compactConfigured && turns.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              label="清空对话"
              disabled={pending || applying}
              onClick={() => void clearConversationHistory()}
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            label={compactConfigured ? '设置' : '模型配置'}
            disabled={pending || saving}
            onClick={() => {
              if (settingsOpen) {
                discovery.current++;
                setDiscoveredModels([]);
                setDiscoveringModels(false);
                setProviderDraft((old) => ({ ...old, apiKey: '' }));
              }
              setSettingsOpen(!settingsOpen);
            }}
          />
        </div>
      </div>
      {quickView && <EditorSettings initial={quickView} onClose={() => setQuickView(undefined)} />}
      {!compactConfigured && (
        <div className="assistant-usage-bar">
          {providerId && (
            <Button
              size="sm"
              variant="ghost"
              label="切换模型"
              disabled={pending || saving}
              onClick={() => setQuickView('models')}
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            label={lastUsage || '调用统计'}
            title="查看调用统计"
            onClick={() => setQuickView('usage')}
          />
        </div>
      )}
      {!providerId && !settingsOpen && (
        <Button
          label="用 API Key 连接模型"
          variant="secondary"
          size="sm"
          onClick={() => setQuickView('models')}
          disabled={pending}
        />
      )}
      {settingsOpen && (
        <form className="local-edit-provider-form" onSubmit={(event) => void saveProvider(event)}>
          <div className="local-edit-provider-heading">
            <div>
              <strong>选择 AI 供应商</strong>
              <span>常规模式只需选择选项</span>
            </div>
            <Button
              size="sm"
              variant="ghost"
              label="收起"
              disabled={saving}
              onClick={() => {
                discovery.current++;
                setDiscoveringModels(false);
                setDiscoveredModels([]);
                setProviderDraft((old) => ({ ...old, apiKey: '' }));
                setSettingsOpen(false);
              }}
            />
          </div>
          <div className="local-edit-provider-grid" role="list" aria-label="AI 供应商">
            {llmProviderPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`local-edit-provider-card${selectedPreset.id === preset.id ? ' is-selected' : ''}`}
                disabled={saving}
                onClick={() => selectPreset(preset)}
                role="listitem"
                aria-pressed={selectedPreset.id === preset.id}
              >
                <span className="local-edit-provider-card-mark">
                  {preset.kind === 'local' ? '本机' : '云端'}
                </span>
                <strong>{preset.shortLabel}</strong>
                <small>{preset.description}</small>
              </button>
            ))}
          </div>
          <div className="local-edit-provider-fields">
            <label>
              模型
              <div className="local-edit-model-select-row">
                <select
                  disabled={discoveringModels || saving}
                  value={providerDraft.model}
                  onChange={(event) => selectModel(event.target.value)}
                >
                  {[
                    ...new Set([
                      providerDraft.model,
                      ...(discoveredModels.length
                        ? discoveredModels
                        : selectedPreset.models.map((item) => item.id)),
                    ]),
                  ].map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
                {(providerId || providerDraft.apiKey.trim()) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    label={discoveringModels ? '读取中' : '刷新'}
                    loading={discoveringModels}
                    onClick={() => void discoverModels()}
                  />
                )}
              </div>
            </label>
            <label>
              API 密钥
              {selectedPreset.requiresApiKey ? (
                <Input
                  type="password"
                  value={providerDraft.apiKey}
                  placeholder={
                    providers.some((item) => item.id === providerDraft.id && item.has_api_key)
                      ? '已保存，留空保持不变'
                      : '输入 API 密钥'
                  }
                  disabled={saving || discoveringModels}
                  onChange={(event) => {
                    setDiscoveredModels([]);
                    setProviderDraft((old) => ({ ...old, apiKey: event.target.value }));
                  }}
                />
              ) : (
                <span className="local-edit-provider-no-key">本机服务不需要密钥</span>
              )}
            </label>
          </div>
          <details
            className="local-edit-provider-advanced"
            open={advancedOpen}
            onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
          >
            <summary>高级设置</summary>
            <div className="local-edit-provider-fields">
              <label>
                配置名称
                <Input
                  value={providerDraft.name}
                  onChange={(event) => setProviderDraft((old) => ({ ...old, name: event.target.value }))}
                  required
                />
              </label>
              <label>
                接口地址
                <Input
                  type="url"
                  value={providerDraft.baseUrl}
                  placeholder={selectedPreset.baseUrl || 'https://example.com/v1'}
                  disabled={saving || discoveringModels}
                  onChange={(event) => {
                    setDiscoveredModels([]);
                    setProviderDraft((old) => ({ ...old, baseUrl: event.target.value, apiKey: '' }));
                  }}
                  required
                />
              </label>
              <label>
                模型标识
                <Input
                  value={providerDraft.model}
                  onChange={(event) => setProviderDraft((old) => ({ ...old, model: event.target.value }))}
                  required
                />
              </label>
            </div>
          </details>
          <label className="local-edit-provider-enabled">
            <Input
              type="checkbox"
              checked={providerDraft.enabled}
              onChange={(event) => setProviderDraft((old) => ({ ...old, enabled: event.target.checked }))}
            />
            启用此配置
          </label>
          <p className="helper local-edit-provider-security">
            密钥保存在应用配置目录，实际请求由原生层代理。Ollama 和 LM Studio 默认走本机接口。
          </p>
          <ToolConnectorPanel providers={providers} mcpActivity={app.mcpActivity} />
          <div className="local-edit-provider-actions">
            <Button
              size="sm"
              variant="primary"
              label="保存当前模型"
              type="submit"
              disabled={discoveringModels || saving}
              loading={saving}
            />
            <Button
              size="sm"
              variant="ghost"
              label="新建配置"
              disabled={saving}
              onClick={() => {
                discovery.current++;
                setDiscoveredModels([]);
                setDiscoveringModels(false);
                setProviderDraft(emptyProvider);
                setProviderId('');
                setAdvancedOpen(false);
              }}
            />
            <Button
              size="sm"
              variant="destructive"
              label="删除当前配置"
              disabled={!providerId || saving || discoveringModels}
              onClick={() => void removeProvider()}
            />
          </div>
        </form>
      )}
      <div className="assistant-shortcuts" hidden={!toolsOpen || !!candidate || settingsOpen}>
        {!turns.length && !candidate && (
          <div className="local-edit-empty">
            <div className="local-edit-empty-mark" aria-hidden="true">
              <Icon name="spark" size={16} />
            </div>
            <div>
              <strong>用一句话描述你想怎么剪</strong>
              <p>模型只会生成候选方案，预览确认后才会修改时间线。</p>
            </div>
            <div className="local-edit-prompt-chips" aria-label="剪辑要求示例">
              {suggestedPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    setDraft(prompt);
                    setToolsOpen(false);
                  }}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}
        <WorkflowCards
          context={{
            hasVideo: Boolean(app.timeline?.clips.length),
            hasCaptions: app.editing.captions.length > 0,
            selectedClip: selection.kind === 'clip',
            selectedCaption: selection.kind === 'captions',
          }}
          // 卡片会把引用拼进可发送的正文。只描述选择，临时编号由发送时的快照提供。
          refs={{
            clipIds: selection.kind === 'clip' ? ['见本轮选中片段'] : [],
            captionIds: selection.kind === 'captions' ? ['见本轮选中字幕'] : [],
            assetIds: referencedAssets.length ? ['见本轮引用素材'] : [],
          }}
          onPrompt={(prompt, workflowId) => {
            if (!canSend) return;
            if (workflowId === 'vertical-short' && !bound && !candidate) {
              setStoryOpen('vertical');
              setToolsOpen(false);
              return;
            }
            setDraft(prompt);
            setToolsOpen(false);
          }}
        />
      </div>
      <div className="local-edit-assistant-turns" role="log" aria-label="剪辑对话">
        {displayedTurns.map((turn) => (
          <article key={turn.id}>
            <div className="local-edit-turn-meta">
              <strong>你</strong>
              <span className={`local-edit-turn-status ${turn.status}`}>{turnStatusLabel(turn.status)}</span>
            </div>
            <p>{turn.question}</p>
            <div className="local-edit-turn-meta">
              <strong>助手</strong>
              <span>{new Date(turn.createdAt).toLocaleTimeString()}</span>
            </div>
            <p>{turn.reply}</p>
          </article>
        ))}
      </div>
      {candidate && (
        <div className="local-edit-candidate">
          <strong role="status">
            已选 {selectedCount} / {candidate.proposal.changes.length} 项 ·{' '}
            {otherPreview
              ? '正在预览其他方案'
              : !selectedCount
                ? '请勾选修改'
                : !candidate.plan
                  ? '请调整勾选项'
                  : ready
                    ? '预览已就绪'
                    : '等待预览就绪'}
          </strong>
          {candidate.plan && (
            <small className="local-edit-candidate-summary">
              预计时长 {app.sourceDuration.toFixed(2)} 秒 → {candidate.plan.sourceDuration.toFixed(2)} 秒
              {candidate.tracks.length > 0 && ` · 影响 ${candidate.tracks.join('、')}`}
              {bound &&
                !candidate.plan.subtitles &&
                candidate.tracks.includes('字幕') &&
                ' · 保留原有的字幕隐藏设置'}
              {bound &&
                candidate.proposal.changes.some(
                  (change, index) => change.type === 'cut' && !candidate.excluded.includes(index)
                ) &&
                ' · 只在本段内收拢，后续片段不移动，段尾可能留空'}
            </small>
          )}
          <div className="local-edit-candidate-changes">
            {candidate.proposal.changes.map((change, index) => (
              <label key={`${change.type}-${index}`}>
                <Input
                  type="checkbox"
                  checked={!candidate.excluded.includes(index)}
                  disabled={!canSelect}
                  onChange={() => toggleChange(index)}
                />
                {change.type === 'transcribe' ? (
                  <span className="local-edit-transcript">
                    <strong>
                      选段字幕 {change.replaced} 句 → {change.captions.length} 句 · 段外保留
                    </strong>
                    {change.captions.map((line) => (
                      <span key={line.id}>
                        <small>{scopeTime(line.start * 30)}</small> {line.text}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span>{changeLabel(change, candidate.snapshot, app.timeline)}</span>
                )}
              </label>
            ))}
          </div>
          <div className="local-edit-provider-actions">
            <Button
              size="sm"
              variant="ghost"
              label="放弃方案"
              disabled={applying}
              onClick={() => {
                discard();
                if (bound) leaveIntent();
                else setError('');
              }}
            />
            <Button
              size="sm"
              variant="primary"
              label="应用选中"
              disabled={!ready || pending || applying}
              onClick={applySelected}
            />
          </div>
        </div>
      )}
      {(unavailable || error) && (
        <p className="notice err" role="alert">
          {unavailable || error}
        </p>
      )}
      {transcribe && !unavailable && !candidate && !settingsOpen && (
        <div className="local-edit-recognition" role="status">
          {recognizing ? (
            <>
              正在本地识别…
              <Button
                size="sm"
                variant="ghost"
                label="取消识别"
                onClick={() => {
                  request.current = undefined;
                  transcription.current?.abort();
                  transcription.current = undefined;
                  setPending(false);
                  setError('已取消识别，原字幕已保留。');
                }}
              />
            </>
          ) : localOnly ? (
            '本地分析所选素材，仅提取选段字幕。'
          ) : (
            '将把选段识别文字发送给当前模型校对，可能产生费用。'
          )}
        </div>
      )}
      <div className="local-edit-composer">
        <Textarea
          ref={input}
          value={draft}
          rows={2}
          aria-label="剪辑要求"
          placeholder="想怎么剪？比如，删掉开场的寒暄"
          disabled={!canSend}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="local-edit-composer-footer">
          <div className="local-edit-context-chips" aria-label="AI 当前上下文">
            {bound ? (
              <div className="local-edit-intent" aria-live="polite">
                <strong>
                  {intentOptions[bound.kind].title} · 已选 {bound.clipIds.length} 段
                </strong>
                {target && typeof target !== 'string' && (
                  <>
                    <span title={target.asset.name}>
                      {target.track.name} · {target.asset.name}
                    </span>
                    <small>
                      {scopeTime(transcribe ? target.window.start : target.clip.start)} –{' '}
                      {scopeTime(transcribe ? target.window.end : target.clip.start + target.clip.duration)}
                    </small>
                  </>
                )}
              </div>
            ) : (
              <span className="local-edit-context-chip">
                @{' '}
                {selection.kind === 'all'
                  ? '当前工程'
                  : selection.kind === 'clip'
                    ? '当前片段'
                    : `选中 ${selection.ids.length} 句`}
              </span>
            )}
            {referencedAssets.map((asset) => (
              <span className="local-edit-context-chip" key={asset}>
                @ 素材 {asset}
              </span>
            ))}
          </div>
          <div className="assistant-prompt-toggle">
            {!bound && !candidate && (
              <Button
                size="sm"
                variant="secondary"
                label="智能成片"
                disabled={!canSend}
                onClick={() => {
                  setToolsOpen(false);
                  setStoryOpen('form');
                }}
              />
            )}
            {bound || composer.previous ? (
              <Button
                size="sm"
                variant="ghost"
                label={composer.previous ? '返回草稿' : '退出选段'}
                disabled={pending || applying || !!candidate}
                onClick={leaveIntent}
              />
            ) : (
              <Button
                size="sm"
                variant="ghost"
                label={toolsOpen ? '收起快捷要求' : '快捷要求'}
                aria-expanded={toolsOpen}
                disabled={!canSend}
                onClick={() => setToolsOpen(!toolsOpen)}
              />
            )}
          </div>
        </div>
        <Button
          variant="primary"
          icon={<Icon name="send" size={15} />}
          label={pending ? (recognizing ? '正在识别…' : '正在请求…') : sendLabel}
          loading={pending}
          disabled={!draft.trim() || !canSend}
          onClick={() => void send()}
        />
      </div>
      <p className="helper">模型只生成候选方案。应用前会先检查工程版本和预览状态，原素材不会被改写。</p>
    </section>
  );
}
