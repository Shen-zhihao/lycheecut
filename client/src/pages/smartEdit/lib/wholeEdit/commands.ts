// MCP 只读工具直接由原生端回答。整片工具走授权连接的临时操作表，模型不接触本机路径或确认凭据。
import { reviewLines } from '@/domain/editReview';
import { parseQuality, type QualityReport } from '@/domain/exportQuality';
import type { McpActivity } from '@/domain/editorControl';
import { pruneEditReceipts, type EditReceipt, type OperationReceipts } from '@/domain/editReceipts';
import type { EditorController, ProjectActionRequest } from '@/pages/smartEdit/lib/editorController';
import { appendImportedMedia, libraryAssets } from '@/lib/editorMedia';
import {
  allKinds,
  type ImportSummary,
  type Kind,
  type RequestLocalMedia,
} from '@/pages/smartEdit/lib/localMediaImport';
import type { WholeEditor } from '@/pages/smartEdit/hooks/useWholeEdit';
import type { TimelineSpeech } from '@/domain/timelineSpeech';
import { semanticWordItem, semanticWords } from '@/domain/semanticEdit';
import { captionCleanupFindings } from '@/domain/semanticCleanup';
import type { WholeResult } from './index';
import { publicScene } from '@/domain/visualIntelligence';
import { prepareVisualTask, visualTasks, type VisualTask, type VisualState } from './vision.ts';
import {
  captionSettings,
  captionStyleProposal,
  scriptProposal,
  splitProposal,
  transcriptProposal,
  type SharedClip,
} from './script';
import { alignedSegments, chooseGaps } from '../../../../../../packages/renderer/runtime/wholeEdit.js';

type Job = {
  operationId: string;
  jobId: string;
  name: string;
  status: 'running' | 'cancelling' | 'awaiting_confirmation' | 'succeeded' | 'failed' | 'cancelled';
  reason?:
    | 'export_unconfirmed'
    | 'apply_unconfirmed'
    | 'import_failed'
    | 'import_unconfirmed'
    | 'save_unconfirmed'
    | 'project_action_unconfirmed'
    | 'verification_failed'
    | 'transcription_failed'
    | 'analysis_failed'
    | 'preview_failed';
  summary?: ImportSummary;
  fullDecode?: boolean;
  quality?: QualityReport;
  audioSamples?: number;
  subtitles?: boolean;
  candidateId?: string;
  transcriptId?: string;
  outputId?: string;
  frames?: number;
  preserved?: number;
};
type Context = {
  app: EditorController;
  editor: WholeEditor;
  busy: boolean;
  confirm: (message: string, ownerDocument?: Document, signal?: AbortSignal) => Promise<boolean>;
};
type Update = {
  begin: (saving: boolean) => Promise<void>;
  expect: (
    change: Partial<Pick<EditorController, 'timeline' | 'editing' | 'assets' | 'subtitles'>>,
    saved?: { id: string; revision: string }
  ) => void;
  finish: () => void;
  finishAndWait: () => Promise<void>;
  abort?: () => void;
};
const invalid = { code: 'invalid_input' };
const stale = { code: 'snapshot_stale' };
const denied = { code: 'permission_denied' };
const notReady = { code: 'not_ready' };
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}
function frames(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 34 && value <= 3000
    ? Math.ceil((value * 30) / 1000)
    : 0;
}
function allowed(args: Record<string, unknown>, ...keys: string[]) {
  return Object.keys(args).every((key) => key === 'snapshotId' || keys.includes(key));
}

export function createOperationReceiptSession(
  authorized: () => boolean,
  access: { receipts: OperationReceipts; workspace: string; project: string }
) {
  let closed = false;
  const call = (request: unknown) => {
    if (closed || !authorized()) return denied;
    if (!record(request) || request.name !== 'get_operation_receipt' || !record(request.arguments))
      return denied;
    const args = request.arguments;
    if (Object.keys(args).length !== 1 || !validId(args.operationId)) return invalid;
    const operationId = args.operationId.toLowerCase();
    const entry = access.receipts.get(operationId);
    if (
      !entry ||
      entry.expires <= Date.now() ||
      entry.workspace !== access.workspace ||
      entry.project !== access.project
    )
      return stale;
    return { operationId, name: entry.name, historical: true, status: entry.status };
  };
  return {
    call,
    close: () => {
      closed = true;
    },
  };
}

export function createEditingSession(
  snapshotId: string,
  context: () => Context,
  authorized: () => boolean,
  access: {
    receipts: OperationReceipts;
    sessionId: string;
    caller: string;
    workspace: string;
    project: string;
    script: boolean;
    clips: SharedClip[];
    direct?: boolean;
    agentName?: string;
    check: () => Promise<void>;
    onActivity?: (activity: McpActivity) => void;
    update?: Update;
    requestProject?: ProjectActionRequest;
    requestLocalMedia?: RequestLocalMedia;
  }
) {
  const { receipts, caller, workspace } = access;
  const direct = access.direct === true;
  let { project, clips } = access;
  function recent(operationId: string) {
    const entry = receipts.get(operationId);
    if (
      !entry ||
      entry.expires <= Date.now() ||
      entry.workspace !== workspace ||
      entry.project !== project ||
      entry.caller !== caller
    )
      return;
    return { historical: true, operationId, name: entry.name, status: entry.status };
  }
  const jobs = new Map<string, { job: Job; input: string }>();
  const pauses = new Map<number, string>();
  let running: Job | undefined;
  let visual: VisualState = {};
  let visualAbort: AbortController | undefined;
  let selectingOutput = false;
  let selectingMedia = false;
  let transcript: { id: string; value: TimelineSpeech } | undefined;
  let candidateId: string | undefined;
  let outputId: string | undefined;
  let closed = false;
  let cancelImport: (() => void) | undefined;
  let cancelPendingWrite: (() => void) | undefined;
  const live = () => !closed && authorized();
  function cancel() {
    if (!running) return;
    if (visualTasks.includes(running.name)) visualAbort?.abort();
    else if (running.name === 'transcribe_media') context().app.cancelTranscription();
    else if (['auto_edit', 'preview_edits'].includes(running.name)) context().editor.cancel();
    else return;
    running.status = 'cancelling';
  }
  function call(request: unknown) {
    if (!live() || !record(request) || !record(request.arguments) || typeof request.name !== 'string')
      return denied;
    const { app, editor, busy, confirm } = context();
    const args = { ...request.arguments },
      name = request.name;
    // 仅规范化契约中的 UUID。字幕正文、检索词和台词编号不参与转换。
    for (const key of [
      'snapshotId',
      'operationId',
      'jobId',
      'transcriptId',
      'candidateId',
      'outputId',
      'clipId',
      'indexJobId',
    ]) {
      if (!(key in args)) continue;
      const value = args[key];
      if (!validId(value)) return invalid;
      args[key] = value.toLowerCase();
    }
    for (const [list, key] of [
      ['changes', 'clipId'],
      ['changes', 'transcriptId'],
      ['operations', 'pauseId'],
    ]) {
      const items = args[list];
      if (!Array.isArray(items)) continue;
      const normalized = [];
      for (const item of items) {
        if (!record(item)) return invalid;
        if (!(key in item)) {
          normalized.push(item);
          continue;
        }
        const value = item[key];
        if (!validId(value)) return invalid;
        normalized.push({ ...item, [key]: value.toLowerCase() });
      }
      args[list] = normalized;
    }
    if (name === 'analyze_scenes' && 'assetIds' in args) {
      if (!Array.isArray(args.assetIds) || !args.assetIds.every(validId)) return invalid;
      args.assetIds = args.assetIds.map((id) => id.toLowerCase());
    }
    if (!args.snapshotId) return invalid;
    if (args.snapshotId !== snapshotId) return stale;
    const offset = args.offset === undefined ? 0 : args.offset,
      limit = args.limit === undefined ? (name === 'read_script' ? 5 : 20) : args.limit;
    if (
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      return invalid;
    const page = (rows: unknown[], count = limit) => ({
      status: 'succeeded',
      items: rows.slice(offset, offset + count),
      total: rows.length,
      nextOffset: offset + count < rows.length ? offset + count : null,
    });
    if (name === 'read_scene_results') {
      if (!allowed(args, 'jobId', 'limit', 'offset') || typeof args.jobId !== 'string') return invalid;
      const rows =
        visual.index?.jobId === args.jobId
          ? visual.index.rows
          : visual.matches?.jobId === args.jobId
            ? visual.matches.rows
            : undefined;
      if (!rows) return stale;
      const { items, total, nextOffset } = page(rows);
      return {
        jobId: args.jobId,
        items: rows.slice(offset, offset + items.length).map(publicScene),
        total,
        nextOffset,
      };
    }
    if (name === 'get_operation') {
      if (!allowed(args, 'operationId') || typeof args.operationId !== 'string') return invalid;
      return jobs.get(args.operationId)?.job ?? recent(args.operationId) ?? stale;
    }
    if (name === 'get_job' || name === 'cancel_job') {
      if (!allowed(args, 'jobId') || typeof args.jobId !== 'string') return invalid;
      const found = [...jobs.values()].find((entry) => entry.job.jobId === args.jobId)?.job;
      if (!found) return stale;
      if (name === 'cancel_job') {
        if (
          found !== running ||
          !['auto_edit', 'preview_edits', 'transcribe_media', ...visualTasks].includes(found.name)
        )
          return denied;
        cancel();
      }
      if (found.name === 'request_local_media_import') return { ...found, stage: found.status };
      if (found === running && selectingOutput) return { ...found, stage: '等待桌面选择保存位置' };
      if (found === running && selectingMedia) return { ...found, stage: '等待桌面选择导入素材' };
      if (
        found === running &&
        found.name === 'request_project_action' &&
        found.status === 'awaiting_confirmation'
      )
        return { ...found, stage: '等待桌面确认或选择工程' };
      return {
        ...found,
        stage: found === running ? editor.progress || app.speechProgress || found.status : found.status,
      };
    }
    if (name === 'list_jobs') {
      if (!allowed(args, 'limit', 'offset')) return invalid;
      const rows = [...jobs.values()].map((item) => item.job);
      const encoder = new TextEncoder();
      const fits = (count: number) => {
        const data = page(rows, count);
        const result = {
          content: [{ type: 'text', text: JSON.stringify(data) }],
          structuredContent: data,
          isError: false,
        };
        // 桥接的请求 ID 最多 256 字节，控制字符转义后每字节占 6 字节，帧末还含换行。
        const frame = { jsonrpc: '2.0', id: '\x01'.repeat(256), result };
        return encoder.encode(JSON.stringify(frame)).byteLength + 1 <= 64 * 1024;
      };
      let upper = Math.min(limit, rows.length - offset);
      if (upper <= 0 || fits(upper)) return page(rows);
      let lower = 0;
      while (lower + 1 < upper) {
        const count = Math.floor((lower + upper) / 2);
        if (fits(count)) lower = count;
        else upper = count;
      }
      return lower ? page(rows, lower) : { code: 'result_too_large' };
    }
    if (name === 'list_edit_workflows') {
      if (!allowed(args)) return invalid;
      return {
        status: 'succeeded',
        snapshotId,
        items: [
          {
            id: 'cleanup-pauses',
            label: '清理停顿',
            description: '找出明显空档，先生成可试听候选。',
            requiredContext: 'hasVideo',
            actions: ['preview_edits', 'request_apply_edits'],
          },
          {
            id: 'filler-cleanup',
            label: '口头禅清理',
            description: '识别重复口头禅，逐项列出候选。',
            requiredContext: 'hasCaptions',
            actions: ['read_script', 'preview_transcript_edits', 'request_apply_edits'],
          },
          {
            id: 'caption-proofread',
            label: '字幕校对',
            description: '修正错字和标点，不移动音画。',
            requiredContext: 'hasCaptions',
            actions: ['read_script', 'preview_transcript_edits', 'request_apply_edits'],
          },
          {
            id: 'short-version',
            label: '剪成短版',
            description: '根据重点生成一版短时长候选。',
            requiredContext: 'hasCaptions',
            actions: ['read_script', 'preview_edits', 'request_apply_edits'],
          },
          {
            id: 'vertical-short',
            label: '平台竖屏版',
            description: '创建适合竖屏发布的候选版本。',
            requiredContext: 'hasVideo',
            actions: ['get_edit_context', 'preview_timeline', 'request_export'],
          },
        ],
      };
    }
    if (name === 'get_project_status') {
      if (!allowed(args)) return invalid;
      const { id, dirty } = app.editorProject;
      return {
        timelineEmpty: !app.timeline?.clips.length && !app.timeline?.graphics?.length,
        saveState: dirty ? 'modified' : id ? 'saved' : 'unsaved',
        activeJobId: running?.jobId ?? null,
      };
    }
    const speech = transcript?.value ?? app.speech;
    const captions = app.editing.captions.length
      ? alignedSegments(app.editing.captions, speech, app.timeline)
      : transcript?.value.captions;
    if (name === 'read_word_timings') {
      if (!allowed(args, 'transcriptId', 'limit', 'offset') || !args.transcriptId) return invalid;
      if (!transcript || args.transcriptId !== transcript.id) return stale;
      const wordCaptions = captions ?? transcript.value.captions;
      return page(
        semanticWords(transcript.value, wordCaptions).map((word) => semanticWordItem(word, access.script))
      );
    }
    if (name === 'inspect_item') {
      if (!allowed(args, 'clipId') || typeof args.clipId !== 'string') return invalid;
      const index = clips.findIndex((item) => item.clipId === args.clipId);
      const range = clips[index];
      const clip = app.timeline && [...app.timeline.clips].sort((a, b) => a.start - b.start)[index];
      if (
        !range ||
        !clip ||
        range.startFrame !== clip.start ||
        range.endFrame !== clip.start + clip.duration ||
        range.sourceStartFrame !== clip.in
      )
        return stale;
      return {
        status: 'succeeded',
        clipId: range.clipId,
        assetId: range.assetId,
        startFrame: clip.start,
        endFrame: range.endFrame,
        sourceStartFrame: clip.in,
        sourceEndFrame: clip.in + clip.duration,
        volumeDb: clip.volume_db,
        fadeIn: clip.fade_in,
        fadeOut: clip.fade_out,
      };
    }
    if (name === 'find_transcript') {
      if (!access.script) return denied;
      if (
        !allowed(args, 'query', 'limit', 'offset') ||
        typeof args.query !== 'string' ||
        !args.query.trim() ||
        Array.from(args.query).length > 120
      )
        return invalid;
      if (app.captionProblem) return notReady;
      const query = args.query.trim().normalize('NFKC').toLowerCase();
      return page(
        (captions ?? []).flatMap((item, index) =>
          item.text.normalize('NFKC').toLowerCase().includes(query)
            ? [
                {
                  captionId: 's' + (index + 1),
                  startFrame: Math.round(item.start * 30),
                  endFrame: Math.round(item.end * 30),
                },
              ]
            : []
        )
      );
    }
    if (name === 'read_script') {
      if (!access.script) return denied;
      if (!allowed(args, 'limit', 'offset') || limit > 5) return invalid;
      if (app.captionProblem) return notReady;
      return page(
        (captions ?? []).map((item, index) => ({
          captionId: 's' + (index + 1),
          text: item.text,
          startFrame: Math.round(item.start * 30),
          endFrame: Math.round(item.end * 30),
        }))
      );
    }
    if (name === 'inspect_caption_settings') {
      if (!allowed(args)) return invalid;
      return captionSettings(app);
    }
    if (name === 'review_video') {
      if (!allowed(args, 'limit', 'offset')) return invalid;
      const rows: { kind: string; startFrame: number; endFrame?: number }[] = [];
      for (const clip of app.timeline?.clips ?? []) {
        if (clip.duration < 30) rows.push({ kind: 'short_clip', startFrame: clip.start });
        if (app.assets[clip.asset]?.missing) rows.push({ kind: 'missing_asset', startFrame: clip.start });
      }
      if (!(captions ?? app.editing.captions).length) rows.push({ kind: 'no_captions', startFrame: 0 });
      captions?.forEach((caption, index) => {
        const startFrame = Math.floor(caption.start * 30);
        const prior = captions[index - 1];
        if (prior?.text.trim() === caption.text.trim()) rows.push({ kind: 'possible_repeat', startFrame });
        if (prior?.end > caption.start) rows.push({ kind: 'overlap', startFrame });
        if (/^(嗯+|呃+|啊+|那个|就是)[，。！？… ]*$/u.test(caption.text.trim()))
          rows.push({ kind: 'possible_filler', startFrame });
      });
      if (captions) rows.push(...captionCleanupFindings(captions));
      const checks = [
        'short_clip',
        'missing_asset',
        'no_captions',
        'possible_repeat',
        'overlap',
        'possible_filler',
        'possible_retake',
        'possible_tangent',
      ];
      const speechChecks = ['no_speech', 'unavailable', 'missing_caption'];
      const contentChecks = ['number_difference', 'wording_difference'];
      const { compared, lines, segments } = reviewLines(
        app.timeline,
        app.assets,
        app.editing.captions,
        speech,
        Boolean(app.captionProblem)
      );
      if (speech && !app.captionProblem) {
        for (const span of speech.unverified) rows.push({ kind: span.reason, startFrame: span.start });
        for (const { kind, startFrame, endFrame } of lines) {
          if (kind)
            rows.push(kind === 'alignment_unchecked' ? { kind, startFrame, endFrame } : { kind, startFrame });
        }
        checks.push(...speechChecks);
        if (compared) checks.push(...contentChecks);
      }
      const originals = ['script_number_difference', 'script_wording_difference'];
      if (segments.some((item) => item.kind !== 'script_unchecked')) checks.push(...originals);
      else contentChecks.push(...originals);
      for (const { kind, startFrame, endFrame } of segments) {
        if (kind) rows.push(endFrame > startFrame ? { kind, startFrame, endFrame } : { kind, startFrame });
      }
      return {
        ...page(rows.sort((a, b) => a.startFrame - b.startFrame)),
        checks,
        compared,
        unchecked: [...speechChecks, ...contentChecks].filter((kind) => !checks.includes(kind)),
      };
    }
    if (name === 'get_candidate_summary') {
      if (!allowed(args, 'candidateId') || !args.candidateId) return invalid;
      const report = editor.result;
      if (
        !report ||
        candidateId !== report.id ||
        args.candidateId !== report.id ||
        report.expires <= Date.now()
      )
        return stale;
      const tracks: string[] = [];
      const before = app.timeline;
      const plan = report.plan;
      if (before && plan) {
        // 与无界面回执保持一致，只报告变化的轨道序号，避免传出自定义名称。
        const seen = new Set<string>();
        const resized = before.width !== plan.timeline.width || before.height !== plan.timeline.height;
        for (const source of [plan.timeline, before]) {
          const counters = { video: 0, audio: 0 };
          for (const track of source.tracks) {
            const ordinal = ++counters[track.kind];
            if (seen.has(track.id)) continue;
            seen.add(track.id);
            const original = before.clips.filter((clip) => clip.track === track.id);
            const proposed = plan.timeline.clips.filter((clip) => clip.track === track.id);
            if (
              (resized && track.kind === 'video' && proposed.length > 0) ||
              JSON.stringify(before.tracks.find((item) => item.id === track.id)) !==
                JSON.stringify(plan.timeline.tracks.find((item) => item.id === track.id)) ||
              JSON.stringify(original) !== JSON.stringify(proposed)
            )
              tracks.push((track.kind === 'video' ? 'V' : 'A') + ordinal);
          }
        }
        if (JSON.stringify(before.master) !== JSON.stringify(plan.timeline.master)) tracks.push('主输出');
        if (JSON.stringify(before.graphics) !== JSON.stringify(plan.timeline.graphics)) tracks.push('图文');
        if (
          app.subtitles !== plan.subtitles ||
          JSON.stringify(app.editing.captions) !== JSON.stringify(plan.editing.captions) ||
          JSON.stringify(app.editing.caption_tracks) !== JSON.stringify(plan.editing.caption_tracks) ||
          JSON.stringify(app.editing.caption_style) !== JSON.stringify(plan.editing.caption_style)
        )
          tracks.push('字幕');
      }
      const changeCount =
        report.semanticProposals?.length ?? report.changes?.length ?? report.rows?.length ?? 0;
      return {
        candidateId: report.id,
        status: editor.ready ? 'requires_human_review' : 'previewing',
        frames: report.frames,
        sourceFrames: report.sourceFrames,
        changeCount,
        visualFindings: report.visual?.length ?? 0,
        affectedTracks: tracks,
        ...(access.script && report.shots?.length ? { shots: report.shots } : {}),
        expiresAt: new Date(report.expires).toISOString(),
      };
    }
    if (name === 'review_edit' || name === 'detect_scene_cuts') {
      if (!allowed(args, 'candidateId', 'limit', 'offset') || !args.candidateId) return invalid;
      const report = editor.result;
      if (
        !report ||
        candidateId !== report.id ||
        args.candidateId !== report.id ||
        report.expires <= Date.now()
      )
        return stale;
      if (report.semanticProposals) {
        if (name === 'detect_scene_cuts') return notReady;
        const currentCuts = report.semanticCuts ?? [];
        return {
          ...page(currentCuts.map((cut) => ({ kind: 'cut', frame: cut.start }))),
          candidateId: report.id,
          review: 'requires_human_review',
          canRequestApply: editor.ready,
          frames: report.frames,
          sourceFrames: report.sourceFrames,
        };
      }
      if (report.changes) {
        if (name === 'detect_scene_cuts') return notReady;
        return {
          ...page(
            report.changes.map(({ kind, frame }) => ({
              kind,
              frame:
                report.shots && report.plan
                  ? Math.min(report.frames - 1, Math.round(report.plan.timeMap.toOutput(frame / 30) * 30))
                  : frame,
            }))
          ),
          candidateId: report.id,
          review: 'requires_human_review',
          canRequestApply: editor.ready,
          frames: report.frames,
          sourceFrames: report.sourceFrames,
        };
      }
      if (name === 'detect_scene_cuts')
        return {
          ...page(report.visual),
          candidateId: report.id,
          frames: report.frames,
          limitReached: report.visualTruncated === true,
        };
      return {
        ...page(report.rows),
        skipped: report.skipped,
        aligned: report.aligned,
        visualFindings: report.visual.length,
        candidateId: report.id,
        frames: report.frames,
        sourceFrames: report.sourceFrames,
        music: report.music,
        canRequestApply: editor.ready,
        expiresAt: new Date(report.expires).toISOString(),
      };
    }
    if (name === 'detect_pauses') {
      if (
        !allowed(args, 'keepMs', 'limit', 'offset') ||
        !frames(args.keepMs === undefined ? 400 : args.keepMs)
      )
        return invalid;
      if (!captions || app.captionProblem) return notReady;
      return page(
        chooseGaps(captions, frames(args.keepMs ?? 400), speech, 2000).chosen.map((row) => {
          if (!pauses.has(row.index)) pauses.set(row.index, crypto.randomUUID());
          return { pauseId: pauses.get(row.index), startFrame: row.leftEnd, endFrame: row.rightStart };
        })
      );
    }
    if (typeof args.operationId !== 'string') return invalid;
    let importKinds: Kind[] | undefined;
    if (name === 'request_local_media_import') {
      if (
        !allowed(args, 'operationId', 'kinds') ||
        !Array.isArray(args.kinds) ||
        !args.kinds.length ||
        args.kinds.length > 3 ||
        !args.kinds.every(
          (kind: unknown): kind is Kind => kind === 'audio' || kind === 'image' || kind === 'video'
        ) ||
        new Set(args.kinds).size !== args.kinds.length
      )
        return invalid;
      const requested = args.kinds;
      importKinds = allKinds.filter((kind) => requested.includes(kind));
      args.kinds = importKinds;
    }
    const previous = jobs.get(args.operationId);
    const input = JSON.stringify([name, args], (_key, value: unknown) =>
      record(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]])
          )
        : value
    );
    if (previous) return previous.input === input ? previous.job : invalid;
    const retained = pruneEditReceipts(receipts);
    if (receipts.has(args.operationId))
      return recent(args.operationId) ? { code: 'operation_unconfirmed' } : stale;
    if (running || busy || jobs.size >= 100) return { code: 'media_busy' };
    let proposal: WholeResult | undefined;
    let vision: VisualTask | undefined;
    let indices: number[] | undefined;
    const keep = frames(args.keepMs === undefined ? 400 : args.keepMs);
    if (visualTasks.includes(name)) {
      const task = prepareVisualTask(name, args, app, clips, access.script, visual, editor.measure, speech);
      if (typeof task !== 'function') return task;
      vision = task;
    } else if (name === 'preview_splits') {
      if (
        !allowed(args, 'operationId', 'clipId', 'frames') ||
        typeof args.clipId !== 'string' ||
        !Array.isArray(args.frames) ||
        !args.frames.length ||
        args.frames.length > 20 ||
        !args.frames.every(Number.isSafeInteger) ||
        new Set(args.frames).size !== args.frames.length
      )
        return invalid;
      const result = splitProposal(app, clips, args.clipId, args.frames);
      if ('code' in result) return result;
      proposal = result;
    } else if (name === 'preview_caption_style') {
      if (!allowed(args, 'operationId', 'visible', 'style')) return invalid;
      const result = captionStyleProposal(app, args);
      if ('code' in result) return result;
      proposal = result;
    } else if (name === 'preview_transcript_edits') {
      if (!allowed(args, 'operationId', 'transcriptId', 'style') || !args.transcriptId) return invalid;
      if (!transcript) return notReady;
      if (args.transcriptId !== transcript.id) return stale;
      const result = transcriptProposal(app, transcript.value, args.style);
      if ('code' in result) return result;
      proposal = result;
    } else if (name === 'preview_timeline') {
      if (!access.script) return denied;
      if (!allowed(args, 'operationId', 'changes') || !Array.isArray(args.changes)) return invalid;
      const result = scriptProposal(app, snapshotId, clips, args.changes, speech, captions, transcript?.id);
      if ('code' in result) return result;
      proposal = result;
    } else if (name === 'preview_edits') {
      if (
        !captions ||
        !keep ||
        !allowed(args, 'operationId', 'operations', 'keepMs') ||
        !Array.isArray(args.operations) ||
        !args.operations.length ||
        args.operations.length > 100
      )
        return invalid;
      indices = [];
      for (const action of args.operations) {
        if (
          !record(action) ||
          Object.keys(action).length !== 2 ||
          action.type !== 'compress_pause' ||
          typeof action.pauseId !== 'string'
        )
          return invalid;
        const index = [...pauses.entries()].find((pair) => pair[1] === action.pauseId)?.[0];
        if (index === undefined || indices.includes(index)) return invalid;
        indices.push(index);
      }
      indices.sort((a, b) => a - b);
    } else if (name === 'auto_edit') {
      if (!allowed(args, 'operationId', 'keepMs') || !keep) return invalid;
    } else if (name === 'request_apply_edits') {
      if (!allowed(args, 'operationId', 'candidateId') || !args.candidateId) return invalid;
      if (!candidateId || args.candidateId !== candidateId || editor.result?.id !== candidateId) return stale;
      if (!editor.ready) return notReady;
    } else if (name === 'verify_export') {
      if (!allowed(args, 'operationId', 'outputId') || !args.outputId) return invalid;
      if (!outputId || args.outputId !== outputId) return stale;
    } else if (name === 'request_export' || name === 'transcribe_media') {
      if (
        !allowed(args, 'operationId', 'outputPath') ||
        (name === 'transcribe_media' && args.outputPath !== undefined)
      )
        return invalid;
      if (
        args.outputPath !== undefined &&
        (!direct || typeof args.outputPath !== 'string' || !args.outputPath.trim())
      )
        return direct ? invalid : denied;
      if (editor.active || editor.result?.plan) return notReady;
    } else if (name === 'request_local_media_import') {
      if (!access.requestLocalMedia || !access.update?.finishAndWait) return denied;
      if (
        !app.timeline ||
        editor.active ||
        editor.result?.plan ||
        app.renderMode === 'export' ||
        app.localFilesBusy
      )
        return notReady;
    } else if (name === 'request_import_media') {
      if (!allowed(args, 'operationId', 'filePaths')) return invalid;
      if (
        args.filePaths !== undefined &&
        (!direct ||
          !Array.isArray(args.filePaths) ||
          args.filePaths.length < 1 ||
          args.filePaths.length > 100 ||
          !args.filePaths.every((path) => typeof path === 'string' && path.trim()))
      )
        return direct ? invalid : denied;
      if (
        !app.timeline ||
        editor.active ||
        editor.result?.plan ||
        libraryAssets(app.assets).length >= 100 ||
        app.timeline.clips.length >= 100
      )
        return notReady;
    } else if (name === 'request_save_project') {
      if (!allowed(args, 'operationId')) return invalid;
      if (editor.active || editor.result?.plan || !app.editorProject?.name?.trim()) return notReady;
    } else if (name === 'request_project_action') {
      if (
        !allowed(args, 'operationId', 'action') ||
        (args.action !== 'create' && args.action !== 'open' && args.action !== 'save_copy')
      )
        return invalid;
      if (
        !access.requestProject ||
        editor.active ||
        editor.result?.plan ||
        (args.action !== 'save_copy' && (app.editorProject.dirty || app.editAssistantDirty))
      )
        return notReady;
    } else return invalid;
    const job: Job = {
      name,
      operationId: args.operationId,
      jobId: crypto.randomUUID(),
      status: name.startsWith('request_') && !direct ? 'awaiting_confirmation' : 'running',
    };
    let receipt: EditReceipt | undefined;
    const confirmation = new AbortController();
    let started = false;
    let confirmedFailure = false;
    const beforeStart = () => {
      confirmation.signal.throwIfAborted();
      if (!live()) throw Error('共享已结束。');
      started = true;
      cancelPendingWrite = undefined;
      access.onActivity?.('running');
    };
    if (
      name === 'request_export' ||
      name === 'request_apply_edits' ||
      name === 'request_import_media' ||
      name === 'request_local_media_import' ||
      name === 'request_save_project' ||
      name === 'request_project_action'
    ) {
      if (retained >= 500) return { code: 'media_busy' };
      receipt = { caller, workspace, project, name, status: 'needs_reconciliation', expires: Infinity };
      receipts.set(job.operationId, receipt);
      const pending = receipt;
      cancelPendingWrite = () => {
        job.status = 'cancelled';
        pending.status = 'cancelled';
        pending.expires = Date.now() + 1800000;
        confirmation.abort();
      };
    }
    if (name === 'request_local_media_import') {
      cancelImport = () => {
        if (receipt) {
          receipt.expires = Date.now() + 1800000;
          receipt.status = started ? 'needs_reconciliation' : 'cancelled';
        }
        confirmation.abort();
      };
    }
    jobs.set(job.operationId, { job, input });
    running = job;
    const initialSnapshot = snapshotId;
    if (vision) visualAbort = confirmation;
    async function execute() {
      const update = access.update;
      let updating = false;
      let began = false;
      async function beginUpdate(saving: boolean) {
        if (!update) return;
        await update.begin(saving);
        began = true;
        updating = true;
      }
      try {
        if (!live()) {
          job.status = 'cancelled';
          return;
        }
        access.onActivity?.(job.status === 'awaiting_confirmation' ? 'confirming' : 'running');
        if (vision) {
          await access.check();
          confirmation.signal.throwIfAborted();
          const result = await vision(confirmation.signal);
          await access.check();
          if (
            !live() ||
            confirmation.signal.aborted ||
            initialSnapshot !== snapshotId ||
            app.editorRevision !== context().app.editorRevision
          ) {
            job.status = 'cancelled';
            return;
          }
          if ('index' in result) {
            visual = { index: { jobId: job.jobId, rows: result.index } };
            job.status = 'succeeded';
            return;
          }
          if ('matches' in result) {
            visual.matches = { jobId: job.jobId, rows: result.matches };
            job.status = 'succeeded';
            return;
          }
          proposal = result.candidate;
        }
        if (name === 'transcribe_media') {
          const speech = await app.analyzeSpeech();
          if (!speech || !live() || job.status === 'cancelling') {
            job.status = 'cancelled';
            return;
          }
          transcript = { id: crypto.randomUUID(), value: speech };
          pauses.clear();
          job.transcriptId = transcript.id;
        } else if (name === 'request_apply_edits') {
          if (
            !candidateId ||
            !(await editor.apply(
              candidateId,
              live,
              access.check,
              confirmation.signal,
              update
                ? async (plan) => {
                    await beginUpdate(false);
                    beforeStart();
                    update.expect({
                      timeline: plan.timeline,
                      editing: plan.editing,
                      subtitles: plan.subtitles,
                    });
                  }
                : beforeStart,
              direct,
              access.agentName ?? 'MCP'
            ))
          ) {
            job.status = 'cancelled';
            return;
          }
        } else if (name === 'verify_export') {
          const verification = outputId && (await app.exportReceipt(outputId));
          if (!verification || !live()) {
            job.status = 'failed';
            job.reason = 'verification_failed';
            return;
          }
          const { quality: raw, ...verified } = verification;
          Object.assign(job, verified);
          const full = parseQuality(raw, verified.frames);
          if (full?.fps === 30 && full.offset === 0 && verified.fullDecode === true) {
            const issues = full.issues.filter(
              (issue) => access.script || (!issue.kind.startsWith('caption_') && issue.kind !== 'cut_speech')
            );
            const checks = full.checks.filter(
              (check) => access.script || (check !== 'captions' && check !== 'cuts')
            );
            const removed = checks.length !== full.checks.length || issues.length !== full.issues.length;
            const groups = new Map<string, number>();
            for (const issue of issues)
              groups.set(
                issue.kind,
                Math.min(25, (groups.get(issue.kind) ?? 0) + (issue.severity === 'warning' ? 8 : 3))
              );
            job.quality = {
              ...full,
              checks,
              issues: issues.slice(0, 8),
              score: removed
                ? Math.max(0, 100 - [...groups.values()].reduce((sum, n) => sum + n, 0))
                : full.score,
              truncated: full.truncated || issues.length > 8,
            };
          }
        } else if (name === 'request_export') {
          if (
            (!direct &&
              !(await confirm(
                '外部客户端请求导出当前工程。确认后请在本机选择新的 MP4 保存位置。',
                undefined,
                confirmation.signal
              ))) ||
            !live()
          ) {
            job.status = 'cancelled';
            return;
          }
          selectingOutput = true;
          access.onActivity?.('selecting');
          const exported = await app.exportMovie(
            live,
            access.check,
            () => {
              beforeStart();
              selectingOutput = false;
              job.status = 'running';
            },
            typeof args.outputPath === 'string' ? args.outputPath : undefined,
            direct && typeof args.outputPath === 'string'
              ? {
                  mcpExport: {
                    sessionId: access.sessionId,
                    snapshotId: initialSnapshot,
                    operationId: job.operationId,
                    jobId: job.jobId,
                  },
                }
              : undefined
          );
          if (!exported) {
            job.status = 'cancelled';
            return;
          }
          outputId = exported;
          job.outputId = exported;
        } else if (name === 'request_local_media_import') {
          if (!importKinds || !update || !access.requestLocalMedia) throw Error('本地素材申请不可用。');
          let applied = false;
          let revoked = false;
          const summary = await access.requestLocalMedia({
            operationId: job.operationId,
            kinds: importKinds,
            sessionId: access.sessionId,
            snapshotId,
            signal: confirmation.signal,
            running() {
              if (!live() || confirmation.signal.aborted) throw Error('共享已结束。');
              job.status = 'running';
              access.onActivity?.('running');
            },
            beforeStart,
            revoke() {
              revoked = true;
              if (updating) update.abort?.();
            },
            async apply(assets, install) {
              if (!started || !live() || revoked || applied) throw Error('入库操作已失效。');
              await access.check();
              if (!live() || revoked) throw Error('共享已结束。');
              await beginUpdate(false);
              if (!live() || revoked) throw Error('共享已结束。');
              update.expect({ assets });
              if (!live() || revoked) throw Error('共享已结束。');
              install();
              await update.finishAndWait();
              if (!live() || revoked) throw Error('共享已结束。');
              applied = true;
              updating = false;
            },
          });
          if (!live() || confirmation.signal.aborted) return;
          if (started && revoked) throw Error('已撤销文件许可，请核对入库结果。');
          if (!summary) {
            if (started) throw Error('入库结果待核对。');
            job.status = 'cancelled';
            return;
          }
          if (applied !== summary.added > 0) throw Error('未核对本批修改。');
          if (!summary.added && (summary.failed > 0 || summary.skipped > 0)) {
            confirmedFailure = true;
            throw Error('本批素材未入库。');
          }
          const { added, duplicates, skipped, failed } = summary;
          job.summary = { added, duplicates, skipped, failed };
        } else if (name === 'request_import_media') {
          if (
            (!direct &&
              !(await confirm(
                '外部客户端请求导入本地素材。确认后请在本机选择要复制的素材文件；导入的副本会加入当前时间线，原文件保持不变。',
                undefined,
                confirmation.signal
              ))) ||
            !live()
          ) {
            job.status = 'cancelled';
            return;
          }
          selectingMedia = true;
          access.onActivity?.('selecting');
          let committed = false;
          try {
            await app.withLocalFiles(async () => {
              const files = Array.isArray(args.filePaths)
                ? await app.importLibraryMediaFiles(args.filePaths, access.sessionId, snapshotId)
                : await app.chooseLibraryMediaFiles(access.sessionId, snapshotId);
              if (!files || !files.length || !live() || confirmation.signal.aborted) return;
              const result = appendImportedMedia(app.timeline!, app.assets, files);
              if (result.accepted) {
                if (update && (result.assets !== app.assets || result.timeline !== app.timeline)) {
                  await beginUpdate(false);
                  update.expect({ assets: result.assets, timeline: result.timeline });
                }
                beforeStart();
                selectingMedia = false;
                job.status = 'running';
                const changed = result.timeline !== app.timeline;
                app.setAssets(result.assets);
                app.setTimeline(result.timeline);
                if (changed) editor.imported?.(result.timeline, access.agentName ?? 'MCP');
                if (result.failures.length)
                  app.setError(
                    `${result.summary}${result.failures[0].file}：${result.failures[0].message}${result.failures.length > 1 ? `（共 ${result.failures.length} 项异常）` : ''}`
                  );
                else app.setNotice(result.notice);
                committed = true;
              } else if (result.failures.length)
                app.setError(`${result.failures[0].file}：${result.failures[0].message}`);
            });
          } finally {
            selectingMedia = false;
          }
          if (!committed) {
            job.status = 'cancelled';
            return;
          }
        } else if (name === 'request_save_project') {
          const project = app.editorProject;
          const draft = project.draftFingerprint;
          if (
            (!direct &&
              !(await confirm(
                `外部客户端请求保存当前工程「${project.name}」。保存不会自动导出。`,
                undefined,
                confirmation.signal
              ))) ||
            !live()
          ) {
            job.status = 'cancelled';
            return;
          }
          const current = context().app;
          if (
            !live() ||
            current.editorProject.draftFingerprint !== draft ||
            current.editorProject.name !== project.name
          )
            throw Error('工程已变化，请重新确认保存。');
          if (update) await beginUpdate(true);
          beforeStart();
          job.status = 'running';
          await current.withLocalFiles(() =>
            current.editorProject.save(
              update ? (saved) => update.expect({}, saved) : undefined,
              update ? { sessionId: access.sessionId, snapshotId } : undefined
            )
          );
          current.setNotice('工程已保存，包含素材关联、文案、模板参数和导出设置。');
        } else if (name === 'request_project_action') {
          const action = args.action;
          if (action !== 'create' && action !== 'open' && action !== 'save_copy')
            throw Error('工程操作无效。');
          const completed = await access.requestProject?.(action, {
            signal: confirmation.signal,
            check: access.check,
            beforeStart: () => {
              beforeStart();
              job.status = 'running';
            },
            mcpScope: { sessionId: access.sessionId, snapshotId },
            direct,
          });
          if (!completed) {
            job.status = 'cancelled';
            return;
          }
        } else {
          candidateId = undefined;
          if (proposal) editor.propose(proposal, access.check);
          const report = proposal ?? (await editor.start(keep, indices, access.check, transcript?.value));
          if (!report || !live() || job.status === 'cancelling') {
            job.status = 'cancelled';
            return;
          }
          candidateId = report.id;
          job.candidateId = report.id;
          job.frames = report.frames;
          job.preserved = report.rows.filter((row) => row.status === 'preserved').length;
        }
        if (job.status !== 'cancelled') job.status = 'succeeded';
      } catch {
        if (confirmation.signal.aborted) {
          if (vision) job.status = 'cancelled';
          return;
        }
        if (name === 'request_local_media_import') {
          job.status = 'failed';
          job.reason = !started || confirmedFailure ? 'import_failed' : 'import_unconfirmed';
          if (receipt && job.reason === 'import_failed') receipt.status = 'cancelled';
          return;
        }
        job.status = job.status === 'cancelling' ? 'cancelled' : 'failed';
        if (job.status === 'failed')
          job.reason =
            name === 'search_assets' || name === 'analyze_scenes'
              ? 'analysis_failed'
              : name === 'request_export'
                ? 'export_unconfirmed'
                : name === 'request_apply_edits'
                  ? 'apply_unconfirmed'
                  : name === 'request_import_media'
                    ? 'import_unconfirmed'
                    : name === 'request_save_project'
                      ? 'save_unconfirmed'
                      : name === 'request_project_action'
                        ? 'project_action_unconfirmed'
                        : name === 'verify_export'
                          ? 'verification_failed'
                          : name === 'transcribe_media'
                            ? 'transcription_failed'
                            : 'preview_failed';
      } finally {
        selectingOutput = false;
        selectingMedia = false;
        cancelPendingWrite = undefined;
        if (receipt && !confirmation.signal.aborted) {
          receipt.expires = Date.now() + 1800000;
          if (job.status === 'succeeded' || job.status === 'cancelled') receipt.status = job.status;
        }
        running = undefined;
        visualAbort = undefined;
        cancelImport = undefined;
        if (began && updating) {
          if (name === 'request_local_media_import') update?.abort?.();
          else update?.finish();
        }
        if (live()) access.onActivity?.('connected');
      }
    }
    void execute();
    return { ...job };
  }
  return {
    call,
    ownsCandidate(id?: string) {
      return !!id && candidateId === id && live();
    },
    refresh(nextId: string, nextClips: SharedClip[], nextProject: string) {
      visualAbort?.abort();
      visual = {};
      snapshotId = nextId;
      clips = nextClips;
      project = nextProject;
      pauses.clear();
      transcript = candidateId = outputId = undefined;
    },
    close: () => {
      if (closed) return;
      closed = true;
      cancelImport?.();
      cancelPendingWrite?.();
      cancelPendingWrite = undefined;
      cancel();
      if (candidateId && context().editor.result?.id === candidateId) context().editor.discard();
      jobs.clear();
      visual = {};
      transcript = undefined;
    },
  };
}
