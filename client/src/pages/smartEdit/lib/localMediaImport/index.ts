// 解析本机导入回执，并按内容摘要和工程容量规划只入库的素材。
import type { LocalAsset } from "@/native";
import type { EditorController } from "@/pages/smartEdit/lib/editorController";
import { appendImportedMedia, libraryAssets } from "@/lib/editorMedia";
import { emptyTimeline } from "@/domain/timeline";

export type Kind = LocalAsset["kind"];
export type Lifetime = "once" | "session" | "permanent";
export type Candidate = {
  candidateId: string;
  name: string;
  relativePath?: string;
  kind: Kind;
  sizeBytes?: number;
  sha256: string;
  duration: number | null;
  hasAudio: boolean | null;
};
type Failure = { candidateId: string; name: string; message: string };
type Assets = EditorController["assets"];
type Project = EditorController["editorProject"];
export type ImportSummary = {
  added: number;
  duplicates: number;
  skipped: number;
  failed: number;
  appended?: number;
};
export const capacityMessage =
  "当前工程没有足够的素材位置。请新建工程，或打开其他工程再导入。";
export const kindLabels = { video: "视频", image: "图片", audio: "音频" };
export const allKinds: Kind[] = ["video", "image", "audio"];
const malformed = "无法核对本批素材，请查看工程后重新选择。";

export function isCurrentDraft(project: Project, app: EditorController) {
  const current = app.editorProject;
  return (
    app.page === "edit" &&
    app.timelineActive &&
    project.workspaceId === current.workspaceId &&
    project.id === current.id &&
    project.revision === current.revision &&
    project.generation === current.generation &&
    project.draftFingerprint === current.draftFingerprint
  );
}

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
export function readId(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
  )
    throw Error(malformed);
  return value;
}
function failure(value: unknown): Failure {
  if (
    !record(value) ||
    typeof value.name !== "string" ||
    typeof value.message !== "string"
  )
    throw Error(malformed);
  return {
    candidateId: readId(value.candidateId),
    name: value.name,
    message: value.message,
  };
}
function candidate(value: unknown): Candidate {
  if (!record(value)) throw Error(malformed);
  const { name, kind, sizeBytes, sha256, duration, hasAudio } = value;
  if (
    typeof name !== "string" ||
    (kind !== "image" && kind !== "video" && kind !== "audio") ||
    !(
      sizeBytes === undefined ||
      (typeof sizeBytes === "number" &&
        Number.isSafeInteger(sizeBytes) &&
        sizeBytes >= 0)
    ) ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !(
      duration === null ||
      (typeof duration === "number" && duration > 0 && duration <= 600)
    ) ||
    !(hasAudio === null || typeof hasAudio === "boolean") ||
    (duration === null) !== (kind === "image") ||
    (hasAudio === null) !== (kind === "image")
  )
    throw Error(malformed);
  const relativePath: unknown = value.relativePath;
  return {
    candidateId: readId(value.candidateId),
    name,
    ...(typeof relativePath === 'string' ? { relativePath } : {}),
    kind,
    ...(sizeBytes === undefined ? {} : { sizeBytes }),
    sha256,
    duration,
    hasAudio,
  };
}
export function readPreparation(value: unknown) {
  if (
    !record(value) ||
    !Array.isArray(value.candidates) ||
    !Array.isArray(value.failures) ||
    !count(value.total) ||
    value.total > 100 ||
    !count(value.inspected) ||
    !count(value.ignored)
  )
    throw Error(malformed);
  const candidates = value.candidates.map(candidate);
  const failures = value.failures.map(failure);
  const rows = [...candidates, ...failures];
  if (
    rows.length !== value.total ||
    new Set(rows.map((item) => item.candidateId)).size !== rows.length
  )
    throw Error(malformed);
  return {
    batchId: readId(value.batchId),
    candidates,
    failures,
    total: value.total,
  };
}

export function readCommit(value: unknown, selected: Candidate[]) {
  if (
    !record(value) ||
    !Array.isArray(value.files) ||
    !Array.isArray(value.failures)
  )
    throw Error(malformed);
  const remaining = new Map(selected.map((item) => [item.candidateId, item]));
  const files = value.files.map((row: unknown) => {
    if (!record(row) || !record(row.asset)) throw Error(malformed);
    const candidateId = readId(row.candidateId);
    const item = remaining.get(candidateId);
    const asset = row.asset;
    if (
      !item ||
      asset.kind !== item.kind ||
      asset.sha256 !== item.sha256 ||
      typeof asset.asset_id !== "string" ||
      !asset.asset_id.startsWith(item.sha256 + ".") ||
      !/^[a-f0-9]{64}\.[a-z0-9]{2,5}$/.test(asset.asset_id) ||
      !asset.path ||
      typeof asset.path !== "string" ||
      asset.missing !== false ||
      (asset.duration ?? null) !== item.duration ||
      (asset.has_audio ?? null) !== item.hasAudio
    )
      throw Error(malformed);
    remaining.delete(candidateId);
    const file: LocalAsset = {
      name: item.name,
      path: asset.path,
      asset_id: asset.asset_id,
      sha256: item.sha256,
      kind: item.kind,
      missing: false,
      duration: item.duration ?? undefined,
      has_audio: item.hasAudio ?? undefined,
    };
    return { candidateId, asset: file };
  });
  const failures = value.failures.map(failure);
  for (const item of failures)
    if (!remaining.delete(item.candidateId)) throw Error(malformed);
  if (remaining.size) throw Error(malformed);
  return { files, failures };
}

export function planLibraryImport(assets: Assets, candidates: Candidate[]) {
  const missing = new Set<string>(),
    seen = new Set<string>();
  for (const asset of Object.values(assets)) {
    const digest = asset.sha256 || asset.asset_id?.split(".")[0];
    if (!digest) continue;
    seen.add(digest);
    if (asset.missing || !asset.path) missing.add(digest);
  }
  const available = Math.min(
    100 - libraryAssets(assets).length,
    256 - Object.keys(assets).length,
  );
  const add: Candidate[] = [];
  let duplicates = 0,
    reconnect = 0,
    overflow = 0;
  for (const item of candidates) {
    if (missing.has(item.sha256)) reconnect++;
    else if (seen.has(item.sha256)) duplicates++;
    else {
      seen.add(item.sha256);
      if (add.length >= available) overflow++;
      else add.push(item);
    }
  }
  return { add, duplicates, reconnect, overflow };
}

export function libraryImportResult(
  timeline: EditorController["timeline"],
  assets: Assets,
  plan: ReturnType<typeof planLibraryImport>,
  committed: ReturnType<typeof readCommit>,
  preparationFailures: Failure[],
  autoAppend = false,
) {
  const files = new Map(
    committed.files.map((item) => [item.candidateId, item.asset]),
  );
  const aliases: { name: string; alias: string }[] = [];
  const added = plan.add.flatMap((item) => {
    const asset = files.get(item.candidateId);
    if (!asset) return [];
    return [{ ...asset, name: item.name }];
  });
  const imported = added.length
    ? appendImportedMedia(
      timeline ?? emptyTimeline(),
      assets,
      added,
      autoAppend,
    )
    : undefined;
  const next = imported?.assets ?? assets;
  const failures = [...preparationFailures, ...committed.failures];
  const appendFailures = imported?.failures.length ?? 0;
  const summary: ImportSummary = {
    added: added.length,
    duplicates: plan.duplicates,
    skipped: plan.reconnect + plan.overflow,
    failed: failures.length + appendFailures,
    ...(autoAppend ? { appended: imported?.appended ?? 0 } : {}),
  };
  let message =
    "新增 " +
    summary.added +
    " 个，重复 " +
    summary.duplicates +
    " 个，跳过 " +
    summary.skipped +
    " 个，失败 " +
    summary.failed +
    " 个。";
  if (!added.length && !summary.failed && !summary.skipped)
    message = plan.duplicates
      ? "全部重复。" + message
      : "所选范围内没有匹配的素材。";
  if (plan.reconnect)
    message += "有 " + plan.reconnect + " 个缺失引用，请手动重新关联。";
  if (plan.overflow) message += capacityMessage;
  if (appendFailures)
    message +=
      "有 " + appendFailures + " 个素材已入库但未能自动上轨，请在电脑上核对。";
  if (added.length && !autoAppend) message += "时间线未改动。";
  return {
    timeline: autoAppend ? (imported?.timeline ?? timeline) : timeline,
    assets: next,
    summary,
    message,
    aliases,
    failures,
  };
}

export type LocalMediaRequest = {
  text?: string;
  remote?: boolean;
  deviceId?: string;
  sessionId: string;
  snapshotId: string;
  operationId: string;
  kinds: Kind[];
  sourceAlias?: string;
  autoAppend?: boolean;
  signal: AbortSignal;
  running: () => void;
  progress?: (label: string) => void;
  beforeStart: () => void;
  revoke: () => void;
  apply: (assets: Assets, install: () => void) => Promise<void>;
};
export type RequestLocalMedia = (
  request: LocalMediaRequest,
) => Promise<ImportSummary | null>;
