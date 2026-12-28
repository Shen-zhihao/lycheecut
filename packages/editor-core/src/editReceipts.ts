// 仅保留当前桌面工作区申请写入的最小核对信息，不携带候选、文件引用和工程正文。
export type EditReceipt = {
  workspace: string;
  project: string;
  caller: string;
  expires: number;
  name: 'request_export' | 'request_apply_edits' | 'request_import_media' | 'request_local_media_import' | 'request_save_project' | 'request_project_action';
  status: 'needs_reconciliation' | 'succeeded' | 'cancelled';
};
// 过期后只保留用过的 UUID。去重随工作区会话结束，不能通过旧编号再次写入。
export type OperationReceipts = Map<string, EditReceipt | null>;
export function pruneEditReceipts(receipts: OperationReceipts) {
  const now = Date.now();
  let retained = 0;
  for (const [id, entry] of receipts) {
    if (!entry) continue;
    if (entry.expires <= now) receipts.set(id, null);
    else retained++;
  }
  return retained;
}

// 只在桌面内比对版本。对外回执不暴露工程指纹、路径、内容摘要或用户信息。
export type ExportScope = { workspaceId: string; id: string | null; revision: string | null; generation: number; draft: string };
export type MovieTarget = { path: string; frames: number; subtitles: boolean };
export function sameExport(left: ExportScope, right: ExportScope) {
  return left.workspaceId === right.workspaceId && left.generation === right.generation && left.id === right.id &&
    left.revision === right.revision && left.draft === right.draft;
}
export function movieEvidence(target: MovieTarget, event: unknown) {
  if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'result' ||
    !('output' in event) || event.output !== target.path || !('subtitle_pass' in event) || event.subtitle_pass !== target.subtitles ||
    !('verifiedFrames' in event) || event.verifiedFrames !== target.frames ||
    !('verifiedSha256' in event) || typeof event.verifiedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(event.verifiedSha256) ||
    !('audioSamples' in event) || typeof event.audioSamples !== 'number' || !Number.isSafeInteger(event.audioSamples) ||
    event.audioSamples <= 0 || Math.abs(event.audioSamples - target.frames * 1600) > 1920) return;
  return { ...target, expected: event.verifiedSha256, audioSamples: event.audioSamples };
}

export interface SavedMovie {
  frames: number;
  audioSamples: number;
  subtitles: boolean;
}
export function readSavedMovie(value: unknown): SavedMovie | undefined {
  if (!value || typeof value !== 'object' || !('frames' in value) || typeof value.frames !== 'number' || !Number.isSafeInteger(value.frames) || value.frames <= 0 ||
    !('audioSamples' in value) || typeof value.audioSamples !== 'number' || !Number.isSafeInteger(value.audioSamples) || value.audioSamples <= 0 ||
    Math.abs(value.frames * 1600 - value.audioSamples) > 1920 || !('subtitles' in value) || typeof value.subtitles !== 'boolean') return;
  return { frames: value.frames, audioSamples: value.audioSamples, subtitles: value.subtitles };
}
