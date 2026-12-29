// 右键要求绑定点击时的片段，普通助手仍使用原选区和工程候选。
import { speechWindow, subtitleReview } from '@/domain/multitrack';
import { timelineContextLimits, type TimelineChange, type TimelineProposal } from '@/domain/timelineEditing';
import { readSpeech, type SourceSpeech } from '@/domain/timelineSpeech';
import type { runScopedMedia } from '@/lib/scopedMedia';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { CursorHint } from '@/pages/smartEdit/lib/editCursors';
import {
  automaticCutProblem,
  captureTimeline,
  partitionClipCaptions,
  timelineContextMedia,
  type EditScope,
  type EditSnapshot,
  type TimelinePlan,
} from '@/pages/smartEdit/lib/editProposal';
import { clipProblem, trackAudible } from '@/pages/smartEdit/lib/timelineInteraction';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import {
  parseProposal,
  planSelectedChanges,
} from '@/pages/smartEdit/components/LocalEditAssistant/lib/editCandidate';
import { selectedTranscript, planTranscript } from './transcription.ts';

export type LocalEditIntent = {
  id: string;
  kind: 'polish' | 'transcribe' | 'broll' | 'audio' | 'prompt';
  clipIds: string[];
};

export const intentOptions = {
  polish: { title: 'AI 精剪', prompt: '只精剪这段，剪掉重复和多余的整句，精简字幕，保留原意。' },
  transcribe: { title: '识别选段字幕', prompt: '识别所选片段的声音，生成本段字幕，保留段外字幕。' },
  broll: { title: '自动匹配空镜', prompt: '根据这段的台词，从工程里的图片和视频中匹配空镜，保留原声。' },
  audio: { title: '优化声音', prompt: '只优化这段声音的音量，适当降低电平，给出具体的分贝值。' },
  prompt: { title: '对这段提要求', prompt: '请只针对选中片段提出剪辑建议。' },
};

export type AssistantDraft = { text: string; intent?: LocalEditIntent; previous?: AssistantDraft };

export function openIntent(draft: AssistantDraft, intent: LocalEditIntent): AssistantDraft {
  if (draft.intent?.id === intent.id) return draft;
  const untouched = draft.intent && draft.text === intentOptions[draft.intent.kind].prompt;
  const previous = untouched || !draft.text.trim() ? draft.previous : draft;
  return { intent, text: intentOptions[intent.kind].prompt, previous };
}

// 字幕右键没有片段意图，保留编辑过的片段要求，但绝不把它自动改投到当前字幕。
export function captionDraft(draft: AssistantDraft): AssistantDraft {
  if (!draft.intent) return draft;
  if (draft.text.trim() && draft.text !== intentOptions[draft.intent.kind].prompt)
    return { text: '', previous: draft };
  return draft.previous ? captionDraft(draft.previous) : { text: '' };
}

type Source = Pick<EditorController, 'timeline' | 'assets' | 'editing' | 'editorRevision' | 'subtitles'>;
export type AssistantSnapshot = EditSnapshot & {
  intent?: LocalEditIntent;
  actions?: TimelineChange['type'][];
  transcript?: ReturnType<typeof selectedTranscript>;
};

type AssistantProposal =
  | TimelineProposal
  | {
      kind: 'transcribe';
      contextId: string;
      changes: [{ type: 'transcribe'; captions: SourceSpeech['captions']; replaced: number }];
    };

export type Candidate = {
  proposal: AssistantProposal;
  snapshot: AssistantSnapshot;
  selectionKey: string;
  excluded: number[];
  plan?: TimelinePlan;
  tracks: string[];
  hint?: CursorHint;
};

export function inspectIntent(app: Source, selection: EditScope, intent: LocalEditIntent) {
  if (intent.clipIds.length !== 1) return '这项操作一次只支持一个片段，请取消多选后重试。';
  const { timeline } = app;
  const clip = timeline?.clips.find((entry) => entry.id === intent.clipIds[0]);
  if (!timeline || !clip || selection.kind !== 'clip' || selection.id !== clip.id)
    return '选区已变化，请重新右键选择片段。';
  const track = timeline.tracks.find((entry) => entry.id === clip.track);
  const asset = app.assets[clip.asset];
  if (!track || clip.disabled) return '请先启用所选片段。';
  const input = timelineContextMedia(timeline, app.assets);
  if (typeof input === 'string') return input;
  if (!availableMedia(asset) || (asset.kind !== 'image' && !Number.isFinite(asset.duration)))
    return '所选素材离线或不可用，请先重新关联。';
  const problem = clipProblem(timeline, clip, clip, asset);
  if (problem) return problem;
  const primary = timeline.tracks.find((item) => item.kind === 'video');
  const onMain = primary === track && asset.kind === 'video';
  const audible =
    !clip.audioMuted &&
    !clip.audioDetached &&
    asset.kind !== 'image' &&
    asset.has_audio !== false &&
    trackAudible(timeline, track);
  if (intent.kind === 'transcribe' && clip.stem === 'background') return '请在分离的人声片段上识别字幕。';
  const needsPicture = intent.kind === 'polish' || intent.kind === 'broll';
  if (needsPicture && (!onMain || track.hidden)) return '请选择可见主轨上的视频片段。';
  if ((intent.kind === 'audio' || intent.kind === 'transcribe') && !audible)
    return '该段没有可试听的声音，请检查原声分离、静音和独奏状态。';
  const effects = clip.effects;
  const canAdjustVolume = audible && (effects?.disabled || !effects?.keyframes?.volume?.length);
  if (intent.kind === 'audio' && !canAdjustVolume) return '片段音量由关键帧控制，请先调整音量关键帧。';
  const cutProblem = automaticCutProblem(timeline, clip);
  if (intent.kind === 'polish' && cutProblem) return cutProblem;
  const changedTime =
    effects &&
    !effects.disabled &&
    (effects.reverse ||
      effects.freeze !== undefined ||
      effects.speedRamp !== undefined ||
      (effects.ramp && effects.ramp !== 'normal'));
  if ((needsPicture || intent.kind === 'transcribe') && changedTime)
    return '局部变速、倒放或定格后无法核对台词，请先恢复原速。';
  const lane = timeline.clips
    .filter(
      (item) =>
        item.track === clip.track &&
        !item.disabled &&
        (intent.kind !== 'transcribe' || (!item.audioMuted && !item.audioDetached))
    )
    .sort((left, right) => left.start - right.start);
  const window = speechWindow(clip, lane.indexOf(clip), lane);
  const partition =
    intent.kind === 'transcribe'
      ? partitionClipCaptions(app.editing.captions, window, timeline.fps)
      : undefined;
  if (typeof partition === 'string') return partition;
  if (partition && subtitleReview(timeline, app.assets, partition.outside))
    return '段外字幕时码待核对，请先在文稿中核对时间。';
  return {
    clip,
    track,
    asset,
    window,
    canAdjustVolume,
    canCut: !cutProblem && !clip.audioDetached && !window.fadeIn && !window.fadeOut,
    canUseCaptions: onMain && !track.hidden && !changedTime,
    outside: partition?.outside ?? [],
  };
}

export function captureIntent(
  app: Source,
  id: string,
  frame: number,
  selection: EditScope,
  intent?: LocalEditIntent,
  speech?: SourceSpeech
): AssistantSnapshot {
  if (!intent) return captureTimeline(app, id, frame, selection);
  const target = inspectIntent(app, selection, intent);
  if (typeof target === 'string') throw Error(target);
  const { kind } = intent;
  const transcript =
    kind === 'transcribe' ? selectedTranscript(app, target.window, target.outside, speech) : undefined;
  const captions =
    transcript?.captions ?? (kind === 'audio' || !target.canUseCaptions ? [] : app.editing.captions);
  const source = {
    ...app,
    timeline: transcript?.timeline ?? app.timeline,
    editing: { ...app.editing, captions },
  };
  // 本地识别出的临时字幕按编号独立捕获，避免把音轨误认为主视频轨。
  const scope: EditScope = transcript
    ? { kind: 'captions', ids: captions.map((line) => line.id) }
    : selection;
  const snapshot = captureTimeline(
    source,
    id,
    frame,
    scope,
    transcript ? 2000 : timelineContextLimits.captions,
    target.window,
    kind === 'broll' ? { id: 'broll', version: 1, options: { maxCount: 3 } } : undefined
  );
  const { context } = snapshot;
  const selected = context.clips.find((clip) => snapshot.clips.get(clip.id) === target.clip.id);
  if (!selected) throw Error('选区已变化，请重新选择片段。');
  context.clips = [{ ...selected, selected: true, volumeDb: target.clip.volume_db }];
  snapshot.clips = new Map([[selected.id, target.clip.id]]);
  const overlays = context.captions.length > 0 && (kind === 'broll' || kind === 'prompt');
  context.assets = context.assets.filter(
    (asset) =>
      asset.id === selected.assetId ||
      (overlays && asset.kind !== 'audio' && availableMedia(app.assets[snapshot.slots.get(asset.id) ?? '']))
  );
  const actions: TimelineChange['type'][] = [];
  if (target.canAdjustVolume && (kind === 'audio' || kind === 'prompt')) actions.push('volume');
  if (
    kind === 'prompt' &&
    target.track.kind === 'video' &&
    !target.track.hidden &&
    target.asset.kind !== 'audio' &&
    !target.clip.effects?.disabled
  ) {
    actions.push('grade', 'title', 'keyframe');
    if (target.window.fadeIn) actions.push('transition');
  }
  if (context.captions.length) {
    if (transcript) actions.push('caption');
    if (kind === 'polish' || kind === 'prompt') {
      if (target.canCut) actions.push('cut');
      actions.push('caption');
    }
    if (overlays && context.assets.length > 1) actions.push('overlay');
  } else if (kind === 'polish' || kind === 'broll') {
    throw Error('选段没有完整台词，请先识别选段字幕。');
  }
  if (kind === 'broll' && !actions.length) throw Error('请先导入可作为空镜的其他图片或视频。');
  if (!actions.length) throw Error('选段没有可调整的画面、声音或完整台词。');
  return { ...snapshot, scope: selection, intent, actions, transcript, isolatedClip: true };
}

export function resolveProposal(snapshot: AssistantSnapshot, proposal?: TimelineProposal): AssistantProposal {
  if (proposal && proposal.contextId !== snapshot.context.id)
    throw Error('工程快照已过期，请重新发送剪辑要求。');
  if (!snapshot.intent && proposal) return proposal;
  const selected = snapshot.context.clips[0];
  const corrections = new Map<string, string>();
  for (const change of proposal?.changes ?? []) {
    if (!snapshot.actions?.includes(change.type)) throw Error('建议包含本次要求之外的操作，请重试。');
    if ('clipId' in change) {
      if (change.clipId !== selected.id) throw Error('片段修改超出本轮选区，请重试。');
      if (change.type === 'volume' && change.volumeDb === selected.volumeDb)
        throw Error('建议音量与当前相同，请调整要求后重试。');
    } else {
      const id = snapshot.captions.get(change.captionId);
      if (!id) throw Error('建议引用了选区外的台词，请重试。');
      if (snapshot.transcript && change.type === 'caption') corrections.set(id, change.text);
      if (
        change.type === 'overlay' &&
        (change.assetId === selected.assetId ||
          !snapshot.context.assets.some((asset) => asset.id === change.assetId))
      )
        throw Error('空镜需要其他可用的图片或视频，请重试。');
    }
  }
  if (snapshot.transcript) {
    const { captions, replaced } = snapshot.transcript;
    const lines = captions.map((line) => ({ ...line, text: corrections.get(line.id) ?? line.text }));
    return {
      kind: 'transcribe',
      contextId: snapshot.context.id,
      changes: [{ type: 'transcribe', captions: lines, replaced }],
    };
  }
  if (!proposal) throw Error('没有可执行的剪辑建议，请调整要求后重试。');
  return proposal;
}

export function planAssistantChanges(
  app: Source,
  snapshot: AssistantSnapshot,
  proposal: AssistantProposal,
  excluded: number[]
) {
  if (app.timeline?.fps !== snapshot.context.fps) throw Error('工程帧率已变化，请重新生成方案。');
  if (snapshot.intent) {
    const target = inspectIntent(app, snapshot.scope, snapshot.intent);
    if (typeof target === 'string') throw Error(target);
  }
  if (proposal.kind === 'transcribe') {
    if (
      !snapshot.transcript ||
      snapshot.revision !== app.editorRevision ||
      proposal.contextId !== snapshot.context.id
    )
      throw Error('工程或选区已变化，请重新识别。');
    if (excluded.includes(0)) return { plan: undefined, tracks: [] };
    return {
      plan: planTranscript(app, snapshot.transcript, proposal.changes[0].captions),
      tracks: ['字幕'],
      hint: { transcript: true, transcriptIds: proposal.changes[0].captions.map((caption) => caption.id) },
    };
  }
  return planSelectedChanges(app, snapshot, proposal, excluded);
}

export function localRecognition(draft: AssistantDraft) {
  return draft.intent?.kind === 'transcribe' && draft.text.trim() === intentOptions.transcribe.prompt;
}

const actionFormats = {
  cut: '{"type":"cut","captionId":"…"}',
  caption: '{"type":"caption","captionId":"…","text":"…"}',
  volume: '{"type":"volume","clipId":"…","volumeDb":-3}',
  overlay: '{"type":"overlay","captionId":"…","assetId":"…"}',
  grade: '{"type":"grade","clipId":"…","look":"cinema","intensity":70}',
  title: '{"type":"title","clipId":"…","text":"…","preset":"title"}',
  transition: '{"type":"transition","clipId":"…","style":"dissolve","frames":12}',
  keyframe: '{"type":"keyframe","clipId":"…","channel":"scale","frame":0,"value":100}',
} satisfies Record<TimelineChange['type'], string>;

type RequestOptions = {
  app: Source & Pick<EditorController, 'editorProject' | 'closePreview' | 'withLocalFiles'>;
  id: string;
  playheadFrame: number;
  selection: EditScope;
  draft: AssistantDraft;
  referencedAssets: string[];
  current: () => boolean;
  transcribeAsset: (
    job: Extract<Parameters<typeof runScopedMedia>[0], { kind: 'transcribe' }>
  ) => Promise<unknown>;
  complete: (messages: { role: 'system' | 'user'; content: string }[]) => Promise<unknown>;
};

// 只有显式发送会进入这里。每个异步阶段结束都先核对本轮请求，过期实录不能继续发给模型。
export async function requestEdit({
  app,
  id,
  playheadFrame,
  selection,
  draft,
  referencedAssets,
  current,
  transcribeAsset,
  complete,
}: RequestOptions) {
  const { intent } = draft;
  let speech: SourceSpeech | undefined;
  if (intent?.kind === 'transcribe') {
    const target = inspectIntent(app, selection, intent);
    if (typeof target === 'string') throw Error(target);
    const { kind, path, asset_id, sha256 } = target.asset;
    speech = app.editorProject.speechSources?.get(sha256 || asset_id);
    if (!speech) {
      const result = await app.withLocalFiles(async () => {
        await app.closePreview(true);
        if (!current()) return;
        return transcribeAsset({
          kind: 'transcribe',
          workspaceId: app.editorProject.workspaceId,
          asset: { kind, path, asset_id },
        });
      });
      if (!current()) return;
      speech = readSpeech(result);
    }
  }
  const snapshot = captureIntent(app, id, playheadFrame, selection, intent, speech);
  let reply: TimelineProposal | undefined;
  if (!localRecognition(draft)) {
    // 本地整段识别可以生成 2000 句，附加模型校对仍受普通助手的单轮上限约束。
    if (snapshot.context.captions.length > timelineContextLimits.captions)
      throw Error('一次最多处理 100 句，请缩短选段。');
    const referenced = snapshot.context.assets
      .filter((asset) => referencedAssets.includes(snapshot.slots.get(asset.id) ?? ''))
      .map((asset) => asset.id);
    const actions: TimelineChange['type'][] =
      snapshot.actions ??
      (selection.kind === 'captions'
        ? ['cut', 'caption', 'overlay']
        : ['cut', 'caption', 'volume', 'overlay', 'grade', 'title', 'transition', 'keyframe']);
    const formats = actions.map((type) => actionFormats[type]);
    const result = await complete([
      {
        role: 'system',
        content: [
          '你是桌面剪辑软件中的剪辑规划器。只能依据提供的临时编号修改，不得猜测路径、账号或素材内容。',
          '只返回一个 JSON 对象，不要 Markdown，不要解释。格式为 {"kind":"timeline","contextId":"原样复制","changes":[...]}。',
          'changes 可组合最多 20 项，仅可包含以下结构，不能增加字段：' +
            formats.join('、') +
            '。没有合适修改时返回空数组。',
          '只用本轮编号。有选中片段时，clipId 只能用该片段的临时编号。不要重复修改同一目标。',
          actions.includes('volume') && '音量是 -60 至 12 的整数分贝。',
          actions.includes('overlay') && '空镜须选择其他图片或视频。',
          actions.includes('grade') &&
            '视觉动作只用于画面片段。调色 look 仅限 neutral、cinema、warm、cool、mono，intensity 为 0 至 100 的整数。',
          actions.includes('title') &&
            '图文从片头开始，最长 3 秒。text 为 1 至 60 个字符，不能全是空白或包含换行、控制字符。preset 仅限 title（标题）、price（价格牌）、badge（角标）。',
          actions.includes('transition') &&
            '转场指定同轨相邻的后一段，style 仅限 dissolve（叠化）、black（过黑）、wipe（擦除），frames 为 1 至 60 的整数。选段内只能调整已有重叠，不能扩展选区。',
          actions.includes('keyframe') &&
            '关键帧可组合不同通道或不同帧。frame 按原片段从 0 起算，整数且小于 durationFrames。channel 与 value 范围为 x、y 各 -100 至 100，scale 10 至 300，rotation -360 至 360，opacity 0 至 100。',
          referenced.length ? '用户明确引用素材编号：' + referenced.join(', ') : '用户没有额外引用素材。',
          '时间线上下文：' + JSON.stringify(snapshot.context),
        ]
          .filter(Boolean)
          .join('\n'),
      },
      { role: 'user', content: draft.text.trim() },
    ]);
    if (!current()) return;
    if (result && typeof result === 'object' && 'content' in result && typeof result.content === 'string')
      reply = parseProposal(result.content);
    if (!reply) throw Error('没有可执行的剪辑建议，请调整要求后重试。');
  }
  const proposal = resolveProposal(snapshot, reply);
  return { proposal, snapshot, ...planAssistantChanges(app, snapshot, proposal, []) };
}
