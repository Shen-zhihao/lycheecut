// 两个本机入口共用一份选择、批准和入库状态。离开工程后旧请求不得更新草稿。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke, isDesktop } from "@/native";
import {
  remoteLocalMediaDeviceId,
  type PreparedRemoteLocalMedia,
  type RemoteLocalMediaCatalog,
} from "@/lib/remoteLocalMedia";
import type { EditorController } from "@/pages/smartEdit/lib/editorController";
import type { useMultitrackHistory } from "./useMultitrackHistory";
import {
  allKinds,
  count,
  isCurrentDraft,
  libraryImportResult,
  planLibraryImport,
  readCommit,
  readId,
  readPreparation,
  record,
  type Kind,
  type Lifetime,
  type ImportSummary,
  type LocalMediaRequest,
} from "@/pages/smartEdit/lib/localMediaImport";

type Project = EditorController["editorProject"];
type Selection = {
  contextId: string;
  selectionId: string;
  locations: string[];
  kinds: Kind[];
  directory: boolean;
  recursive: boolean;
  project: Project;
};
type Grant = Selection & {
  grantId: string;
  lifetime: Lifetime;
  expires: number;
  remaining: number;
  bytes: number;
};
type External = {
  request: LocalMediaRequest;
  project: Project;
  finish: (summary: ImportSummary | null, error?: unknown) => void;
};
type Progress = { label: string; completed: number; total: number };
const stages = new Map([
  ["scanning", "扫描所选范围"],
  ["copying", "复制素材"],
  ["checking", "校验媒体"],
  ["prepared", "核对工程素材库"],
  ["committing", "加入素材库"],
]);
const expired = "来源或工程已变化，请重新选择并确认。";
const cancelled = "本批已停止，时间线未改动。";
const maxBytes = 20 * 1024 ** 3;
function isLifetime(value: unknown): value is Lifetime {
  return value === "once" || value === "session" || value === "permanent";
}
function feedback(error: unknown) {
  const message = error instanceof Error ? error.message : error;
  if (typeof message === "string") {
    if (/空间不足|写满/.test(message))
      return "工作磁盘空间不足，请释放空间并核对本批素材。";
    if (/克隆|安全发布/.test(message))
      return "工作磁盘不支持安全发布，请更换工作目录。";
    if (/额度|数量超过|目录项超过/.test(message))
      return "本批超过可用额度或目录项上限，请缩小范围后重新选择。";
    if (/正在处理|仍有一批/.test(message))
      return "本机文件正在处理，请稍后再试。";
    if (/失效|变化|切换|已停止|工作区|其他窗口/.test(message)) return expired;
    if (/网络位置|链接/.test(message)) return "请选择本机的普通文件或文件夹。";
  }
  return "未能完成导入，请检查文件权限、磁盘连接和当前工程。";
}

export function useLocalMediaImport(
  app: EditorController,
  history: ReturnType<typeof useMultitrackHistory>,
  blocked: string,
  autoAppend = false,
) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const closingRef = useRef(false);
  const [kinds, setKinds] = useState<Kind[]>(["video"]);
  const [recursive, setRecursive] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [localGrant, setLocalGrant] = useState<Grant>();
  const [externalGrant, setExternalGrant] = useState<Grant>();
  const [remoteAlias, setRemoteAlias] = useState("");
  const [remoteAuthorizedDeviceId, setRemoteAuthorizedDeviceId] = useState("");
  const [externalSession, setExternalSession] = useState<string>();
  const [externalView, setExternalView] = useState(false);
  const [peer, setPeer] = useState<number>();
  const [expanded, setExpanded] = useState<Kind[]>([]);
  const pending = useRef<External | undefined>(undefined);
  const grant = externalView
    ? expanded.length && pending.current && !selection
      ? undefined
      : externalGrant
    : localGrant;
  const setGrant = externalView ? setExternalGrant : setLocalGrant;
  const blockedByOther =
    blocked ||
    (!externalView && app.mcpActivity && app.mcpActivity !== "connected"
      ? "外部工具正在处理当前工程。"
      : "");
  const [progress, setProgress] = useState<Progress>();
  const [result, setResult] =
    useState<ReturnType<typeof libraryImportResult>>();
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(Date.now);
  const current = useRef({ app, history, blocked });
  const context = useRef<string | undefined>(undefined);
  const operation = useRef<{
    id: string;
    stopped: boolean;
    revoked?: boolean;
    grantId?: string;
  } | null>(null);
  const { workspaceId, id, generation, revision } = app.editorProject;
  const active = app.page === "edit" && app.timelineActive;
  const draft = useRef("");
  useLayoutEffect(() => {
    openRef.current = open;
  }, [open]);
  useLayoutEffect(() => {
    current.current = { app, history, blocked };
  });
  useLayoutEffect(() => {
    draft.current = crypto.randomUUID();
    setOpen(false);
    setSelection(undefined);
    setLocalGrant(undefined);
    setExternalGrant(undefined);
    setRemoteAlias("");
    setRemoteAuthorizedDeviceId("");
    setExternalView(false);
    setExternalSession(undefined);
    setMessage("");
    setProgress(undefined);
    setResult(undefined);
    return () => {
      draft.current = "";
      pending.current?.finish(null, Error(expired));
      if (operation.current) operation.current.stopped = true;
      operation.current = null;
      const contextId = context.current;
      context.current = undefined;
      if (contextId)
        void invoke("clear_local_media_context", { contextId }).catch(() => {
          current.current.app.setError(
            "未能释放上一工程的读取许可，请退出应用后重开。",
          );
        });
    };
  }, [
    active,
    workspaceId,
    generation,
    id,
    revision,
    app.token,
    app.apiBase,
    app.storage?.config?.active_root,
  ]);

  useEffect(() => {
    if (!localGrant && !externalGrant) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (localGrant && time >= localGrant.expires) setLocalGrant(undefined);
      if (externalGrant && time >= externalGrant.expires)
        setExternalGrant(undefined);
      if (grant && time >= grant.expires)
        setMessage("本次授权已到期，请重新选择。");
    }, 1000);
    return () => window.clearInterval(timer);
  }, [grant, localGrant, externalGrant]);

  useEffect(() => {
    if (!isDesktop || !active) return;
    const listener = window.__TAURI__?.event.listen<unknown>(
      "local-media-progress",
      ({ payload }) => {
        if (
          !record(payload) ||
          !operation.current ||
          payload.operationId !== operation.current.id ||
          operation.current.stopped ||
          typeof payload.stage !== "string" ||
          !count(payload.completed) ||
          !count(payload.total) ||
          payload.completed > payload.total
        )
          return;
        const label = stages.get(payload.stage);
        if (label) {
          setProgress({
            label,
            completed: payload.completed,
            total: payload.total,
          });
          pending.current?.request.progress?.(
            label +
              (payload.total ? ` · ${payload.completed}/${payload.total}` : ""),
          );
        }
      },
    );
    return () => {
      void listener
        ?.then((stop) => stop())
        .catch(() => current.current.app.setError("导入进度监听未正常结束。"));
    };
  }, [active]);

  async function bind(project: Project) {
    const draftId = draft.current;
    const contextId = readId(
      await invoke<unknown>("bind_local_media_context", {
        workspaceId: project.workspaceId,
        draftId,
        generation: project.generation,
        projectId: project.id,
        revision: project.revision,
      }),
    );
    if (
      draft.current !== draftId ||
      !isCurrentDraft(project, current.current.app)
    ) {
      await invoke("clear_local_media_context", { contextId });
      throw Error(expired);
    }
    context.current = contextId;
    return contextId;
  }

  function clearSelection() {
    if (selection) {
      const { contextId, selectionId } = selection;
      void invoke("cancel_local_media_selection", {
        contextId,
        selectionId,
      }).catch(() => setMessage(expired));
    }
    setSelection(undefined);
  }

  async function select(directory: boolean) {
    const external = pending.current;
    if (
      operation.current ||
      !active ||
      blockedByOther ||
      !kinds.length ||
      (externalView && !external)
    )
      return;
    const project = external?.project ?? app.editorProject;
    const mcpScope = external &&
      !external.request.remote && {
        sessionId: external.request.sessionId,
        snapshotId: external.request.snapshotId,
      };
    const run = { id: crypto.randomUUID(), stopped: false };
    operation.current = run;
    setProgress({ label: "等待选择", completed: 0, total: 0 });
    setMessage("");
    setResult(undefined);
    try {
      await app.withLocalFiles(async () => {
        if (!isCurrentDraft(project, current.current.app)) throw Error(expired);
        const contextId = await bind(project);
        if (run.stopped || external?.request.signal.aborted) return;
        const scope = {
          kinds: external?.request.kinds ?? kinds,
          recursive: directory && recursive,
          maxFiles: 100,
          maxBytes,
        };
        const value = await invoke<unknown>("select_local_media", {
          contextId,
          directory,
          scope,
          mcpScope,
        });
        if (value === null) {
          external?.finish(null);
          if (!run.stopped) setMessage("已取消选择，没有读取素材。");
          return;
        }
        if (
          !record(value) ||
          !Array.isArray(value.locations) ||
          !value.locations.length ||
          !value.locations.every((path: unknown) => typeof path === "string") ||
          JSON.stringify(value.kinds) !== JSON.stringify(scope.kinds) ||
          value.recursive !== scope.recursive ||
          value.maxFiles !== scope.maxFiles ||
          value.maxBytes !== maxBytes
        )
          throw Error(expired);
        const selectionId = readId(value.selectionId);
        if (
          run.stopped ||
          external?.request.signal.aborted ||
          !isCurrentDraft(project, current.current.app)
        ) {
          await invoke("cancel_local_media_selection", {
            contextId,
            selectionId,
          });
          throw Error(expired);
        }
        setGrant(undefined);
        setExpanded([]);
        setSelection({
          contextId,
          selectionId,
          locations: value.locations,
          project,
          directory,
          kinds: scope.kinds,
          recursive: scope.recursive,
        });
        setRemoteAuthorizedDeviceId("");
      });
    } catch (error) {
      external?.finish(null, error);
      if (operation.current === run) setMessage(feedback(error));
    } finally {
      if (operation.current === run) {
        operation.current = null;
        setProgress(undefined);
      }
    }
  }

  async function scan(
    source: Selection | Grant,
    lifetime: Lifetime,
    retryIds?: string[],
    external = pending.current,
  ) {
    if (
      operation.current ||
      !active ||
      blocked ||
      (externalView && !external)
    ) {
      external?.finish(null, Error("本机文件正在处理。"));
      return;
    }
    const request = external?.request;
    const grantLifetime = "grantId" in source ? source.lifetime : lifetime;
    const mcpScope = request &&
      !request.remote && {
        sessionId: request.sessionId,
        snapshotId: request.snapshotId,
      };
    const project =
      external?.project ??
      ("grantId" in source ? app.editorProject : source.project);
    const assignGrant = external ? setExternalGrant : setLocalGrant;
    const run = {
      id: request?.operationId ?? crypto.randomUUID(),
      stopped: false,
      revoked: false,
      grantId: "grantId" in source ? source.grantId : undefined,
    };
    operation.current = run;
    const { contextId } = source;
    const ensure = () => {
      if (
        run.stopped ||
        request?.signal.aborted ||
        operation.current !== run ||
        context.current !== contextId ||
        !isCurrentDraft(project, current.current.app)
      )
        throw Error(expired);
    };
    setProgress({
      label: run.grantId ? "扫描所选范围" : "等待系统确认",
      completed: 0,
      total: 0,
    });
    setMessage("");
    setSelection(undefined);
    const status = async (grantId: string) => {
      const data = await invoke<unknown>("local_media_grant_status", {
        contextId,
        grantId,
        mcpScope,
      });
      if (
        !record(data) ||
        data.grantId !== grantId ||
        !count(data.remainingMs) ||
        !count(data.remainingFiles) ||
        !count(data.remainingBytes) ||
        !isLifetime(data.lifetime) ||
        data.lifetime !== grantLifetime
      )
        throw Error(expired);
      return {
        ...source,
        grantId,
        lifetime: data.lifetime,
        expires:
          data.lifetime === "permanent"
            ? Infinity
            : Math.min(
                "expires" in source ? source.expires : Infinity,
                Date.now() + data.remainingMs,
              ),
        remaining: data.remainingFiles,
        bytes: data.remainingBytes,
      };
    };
    let settled = false;
    let submitted = false;
    let summary: ImportSummary | null = null;
    let problem: unknown;
    try {
      await app.withLocalFiles(async () => {
        ensure();
        if (!run.grantId) {
          const approved = await invoke<unknown>("approve_local_media", {
            contextId,
            selectionId: source.selectionId,
            operationId: run.id,
            lifetime,
            mcpScope,
          });
          ensure();
          if (approved === null) {
            setMessage("已拒绝授权，没有读取素材。");
            return;
          }
          run.grantId = readId(approved);
        }
        const grantId = run.grantId;
        request?.running();
        if (grantLifetime !== "once" && !("grantId" in source)) {
          assignGrant({
            ...source,
            grantId,
            lifetime: grantLifetime,
            remaining: 0,
            bytes: 0,
            expires: grantLifetime === "permanent" ? Infinity : Infinity,
          });
        }
        const approved = await status(grantId);
        ensure();
        if (grantLifetime !== "once") {
          setNow(Date.now());
          assignGrant(approved);
        }
        setProgress({ label: "扫描所选范围", completed: 0, total: 0 });
        const prepared = readPreparation(
          await invoke<unknown>("prepare_local_media", {
            contextId,
            grantId,
            operationId: run.id,
            kinds: request?.kinds ?? source.kinds,
            retryIds,
            mcpScope,
          }),
        );
        ensure();
        if (request && grantLifetime !== "once") {
          const updated = await status(grantId);
          ensure();
          assignGrant(updated);
        }
        const plan = planLibraryImport(
          current.current.app.assets,
          prepared.candidates,
        );
        if (plan.add.length && request) {
          request.beforeStart();
          submitted = true;
        }
        const committed = readCommit(
          await invoke<unknown>("commit_local_media", {
            contextId,
            batchId: prepared.batchId,
            candidateIds: plan.add.map((item) => item.candidateId),
          }),
          plan.add,
        );
        settled = true;
        ensure();
        setProgress({ label: "核对剩余额度", completed: 0, total: 0 });
        const latest = current.current.app;
        const outcome = libraryImportResult(
          latest.timeline,
          latest.assets,
          plan,
          committed,
          prepared.failures,
          request ? request.autoAppend === true : autoAppend,
        );
        if (outcome.assets !== latest.assets) {
          const install = () => {
            ensure();
            current.current.history.applyImport(
              outcome.assets,
              outcome.timeline,
            );
          };
          if (request) await request.apply(outcome.assets, install);
          else install();
        }
        if (
          run.stopped ||
          run.revoked ||
          operation.current !== run ||
          request?.signal.aborted
        )
          throw Error(expired);
        summary = outcome.summary;
        setResult(outcome);
      });
    } catch (error) {
      if (submitted || !run.stopped) problem = error;
      if (operation.current === run) {
        if (!run.stopped && feedback(error) === expired && run.grantId) {
          try {
            await invoke("revoke_local_media_grant", {
              contextId,
              grantId: run.grantId,
            });
            run.revoked = true;
            if (operation.current === run) assignGrant(undefined);
          } catch {
            if (operation.current === run)
              setMessage("未能核对授权状态，请撤销授权。");
          }
        }
        if (operation.current === run)
          setMessage(
            submitted
              ? "本次入库结果待核对，请先查看当前工程，勿重复提交。"
              : run.stopped
                ? cancelled
                : feedback(error),
          );
      }
    } finally {
      if (!settled && !run.stopped && !run.revoked && run.grantId) {
        try {
          await invoke("stop_local_media_batch", {
            contextId,
            grantId: run.grantId,
          });
        } catch {
          if (operation.current === run) setMessage(expired);
        }
      }
      if (
        (!request || !submitted) &&
        grantLifetime !== "once" &&
        operation.current === run &&
        !run.revoked &&
        run.grantId
      ) {
        try {
          const updated = await status(run.grantId);
          if (operation.current === run && !run.revoked) assignGrant(updated);
        } catch {
          if (operation.current === run && !run.revoked)
            setMessage("暂时无法核对剩余额度，请撤销后重新选择。");
        }
      }
      if (operation.current === run) {
        operation.current = null;
        setProgress(undefined);
      }
      external?.finish(summary, problem);
    }
  }

  function disconnect(sessionId: string) {
    const external = pending.current;
    if (external?.request.sessionId === sessionId) {
      const run = operation.current;
      if (run) {
        run.stopped = true;
        if (run.grantId)
          void invoke("stop_local_media_batch", {
            contextId: context.current,
            grantId: run.grantId,
          }).catch(() =>
            current.current.app.setError("共享已结束，请在本机核对操作结果。"),
          );
      }
      external.finish(null, Error(expired));
      setSelection(undefined);
      setMessage("MCP 连接已结束。如操作已开始入库，请核对当前工程。");
    }
    if (
      externalSession === sessionId ||
      external?.request.sessionId === sessionId
    ) {
      setExternalGrant(undefined);
      setExternalSession(undefined);
      if (externalView || external?.request.sessionId === sessionId) {
        setExternalView(false);
        setOpen(false);
      }
    }
  }

  function request(
    incoming: LocalMediaRequest,
    pid?: number,
  ): Promise<ImportSummary | null> {
    if (
      incoming.signal.aborted ||
      pending.current ||
      operation.current ||
      !active ||
      blocked ||
      (open && !externalView)
    ) {
      return Promise.reject(Error("本机操作不可用。"));
    }
    const remote =
      incoming.sourceAlias === remoteAlias &&
      incoming.deviceId === remoteAuthorizedDeviceId &&
      localGrant &&
      localGrant.expires > Date.now()
        ? localGrant
        : undefined;
    if (incoming.sourceAlias && !remote)
      return Promise.reject(
        Error("电脑尚未授权这个远程素材目录，或授权已到期。"),
      );
    const saved =
      remote ||
      (externalSession === incoming.sessionId &&
      externalGrant &&
      externalGrant.expires > Date.now()
        ? externalGrant
        : undefined);
    const extra = saved
      ? incoming.kinds.filter((kind) => !saved.kinds.includes(kind))
      : [];
    setExternalView(true);
    setExternalSession(incoming.sessionId);
    setPeer(pid);
    setExpanded(extra);
    setOpen(true);
    setResult(undefined);
    setMessage("");
    setKinds(incoming.kinds);
    setRecursive(false);
    setSelection(undefined);
    if (!saved || !remote) setExternalGrant(undefined);
    return new Promise((resolve, reject) => {
      const abort = () => disconnect(incoming.sessionId);
      const external: External = {
        request: incoming,
        project: app.editorProject,
        finish(summary, error) {
          if (pending.current !== external) return;
          pending.current = undefined;
          incoming.signal.removeEventListener("abort", abort);
          if (error) reject(error);
          else resolve(summary);
        },
      };
      pending.current = external;
      incoming.signal.addEventListener("abort", abort, { once: true });
      if (saved && !extra.length)
        void scan(saved, "session", undefined, external);
    });
  }

  function openDialog(external = false) {
    if (closingRef.current) return false;
    openRef.current = true;
    setExternalView(external);
    setOpen(true);
    return true;
  }

  function closeDialog() {
    if (!openRef.current) return;
    openRef.current = false;
    closingRef.current = true;
    if (operation.current || progress) stop(false);
    clearSelection();
    pending.current?.finish(null);
    setOpen(false);
    if (externalView) {
      setExternalView(false);
      setResult(undefined);
      setMessage("");
      setKinds(["video"]);
    }
    window.setTimeout(() => {
      closingRef.current = false;
    }, 0);
  }

  async function prepareRemote(
    incoming: LocalMediaRequest,
  ): Promise<PreparedRemoteLocalMedia> {
    if (
      incoming.signal.aborted ||
      operation.current ||
      !active ||
      blocked ||
      (open && !externalView)
    ) {
      throw Error("本机操作不可用。");
    }
    const remote =
      incoming.sourceAlias === remoteAlias &&
      incoming.deviceId === remoteAuthorizedDeviceId &&
      localGrant &&
      localGrant.expires > Date.now()
        ? localGrant
        : undefined;
    if (!remote) throw Error("电脑尚未授权这个远程素材目录，或授权已到期。");
    const project = app.editorProject;
    const run = {
      id: incoming.operationId,
      stopped: false,
      revoked: false,
      grantId: remote.grantId,
    };
    operation.current = run;
    setProgress({ label: "扫描所选范围", completed: 0, total: 0 });
    setMessage("");
    setResult(undefined);
    let preparation: ReturnType<typeof readPreparation> | undefined;
    const ensure = () => {
      if (
        run.stopped ||
        incoming.signal.aborted ||
        operation.current !== run ||
        !isCurrentDraft(project, current.current.app)
      )
        throw Error(expired);
    };
    try {
      await app.withLocalFiles(async () => {
        ensure();
        preparation = readPreparation(
          await invoke<unknown>("prepare_local_media", {
            contextId: remote.contextId,
            grantId: remote.grantId,
            operationId: run.id,
            kinds: incoming.kinds,
          }),
        );
        ensure();
      });
      const prepared = preparation;
      if (!prepared) throw Error(expired);
      const catalog: RemoteLocalMediaCatalog = {
        requestId: incoming.snapshotId,
        items: prepared.candidates.map((candidate) => ({
          candidateId: candidate.candidateId,
          name: candidate.name,
          relativePath: candidate.relativePath ?? candidate.name,
          kind: candidate.kind,
          sizeBytes: candidate.sizeBytes ?? 0,
          duration: candidate.duration,
          hasAudio: candidate.hasAudio,
        })),
      };
      let finished = false;
      const cancel = async () => {
        if (finished) return;
        run.stopped = true;
        try {
          await invoke("stop_local_media_batch", {
            contextId: remote.contextId,
            grantId: remote.grantId,
          });
        } finally {
          finished = true;
          if (operation.current === run) {
            operation.current = null;
            setProgress(undefined);
          }
        }
      };
      const commit = async (
        candidateIds: string[],
      ): Promise<ImportSummary | null> => {
        if (finished) throw Error(expired);
        ensure();
        const unique = [...new Set(candidateIds)];
        const selected = prepared.candidates.filter((candidate) =>
          unique.includes(candidate.candidateId),
        );
        if (selected.length !== unique.length)
          throw Error("模型返回了不属于本次目录扫描的文件。");
        const plan = planLibraryImport(current.current.app.assets, selected);
        if (!plan.add.length) {
          await cancel();
          return {
            added: 0,
            duplicates: plan.duplicates,
            skipped: plan.reconnect + plan.overflow,
            failed: prepared.failures.length,
          };
        }
        incoming.beforeStart();
        const committed = await app.withLocalFiles(async () =>
          readCommit(
            await invoke<unknown>("commit_local_media", {
              contextId: remote.contextId,
              batchId: prepared.batchId,
              candidateIds: plan.add.map((item) => item.candidateId),
            }),
            plan.add,
          ),
        );
        ensure();
        const outcome = libraryImportResult(
          current.current.app.timeline,
          current.current.app.assets,
          plan,
          committed,
          prepared.failures,
          incoming.autoAppend === true,
        );
        if (outcome.assets !== current.current.app.assets) {
          const install = () => {
            ensure();
            current.current.history.applyImport(
              outcome.assets,
              outcome.timeline,
            );
          };
          await incoming.apply(outcome.assets, install);
        }
        finished = true;
        if (operation.current === run) {
          operation.current = null;
          setProgress(undefined);
        }
        return outcome.summary;
      };
      incoming.signal.addEventListener(
        "abort",
        () => {
          void cancel();
        },
        { once: true },
      );
      return { catalog, commit, cancel };
    } catch (error) {
      try {
        await invoke("stop_local_media_batch", {
          contextId: remote.contextId,
          grantId: remote.grantId,
        });
      } catch {
        /* 保留原始失败。 */
      }
      if (operation.current === run) {
        operation.current = null;
        setProgress(undefined);
      }
      throw error;
    }
  }

  async function authorizeRemote() {
    const deviceId = remoteLocalMediaDeviceId();
    if (
      !selection ||
      operation.current ||
      !active ||
      blocked ||
      !remoteAlias.trim() ||
      !deviceId
    ) {
      if (!deviceId && selection)
        setMessage("请先配对手机，再授权远程素材目录。");
      return;
    }
    const run = { id: crypto.randomUUID(), stopped: false };
    operation.current = run;
    setProgress({ label: "等待授权确认", completed: 0, total: 0 });
    setMessage("");
    try {
      await app.withLocalFiles(async () => {
        if (!isCurrentDraft(selection.project, current.current.app))
          throw Error(expired);
        const approved = await invoke<unknown>("approve_local_media", {
          contextId: selection.contextId,
          selectionId: selection.selectionId,
          operationId: run.id,
          lifetime: "permanent",
        });
        if (run.stopped || approved === null) return;
        const grantId = readId(approved);
        const value = await invoke<unknown>("local_media_grant_status", {
          contextId: selection.contextId,
          grantId,
        });
        if (
          !record(value) ||
          value.grantId !== grantId ||
          !count(value.remainingMs) ||
          !count(value.remainingFiles) ||
          !count(value.remainingBytes) ||
          value.lifetime !== "permanent"
        )
          throw Error(expired);
        setLocalGrant({
          ...selection,
          grantId,
          lifetime: "permanent",
          expires: Infinity,
          remaining: value.remainingFiles,
          bytes: value.remainingBytes,
        });
        setRemoteAuthorizedDeviceId(deviceId);
        setSelection(undefined);
        setMessage(
          "已永久授权远程目录「" +
            remoteAlias.trim() +
            "」，直到手动撤销或工程、账号权限发生变化。",
        );
      });
    } catch (error) {
      if (operation.current === run) setMessage(feedback(error));
    } finally {
      if (operation.current === run) {
        operation.current = null;
        setProgress(undefined);
      }
    }
  }

  function stop(revoke: boolean) {
    const binding = draft.current;
    const run = operation.current;
    const grantId = run?.grantId ?? grant?.grantId;
    if (!grantId) return;
    if (run) {
      run.stopped = true;
      run.revoked = revoke;
    }
    const previous = grant;
    if (revoke && run) pending.current?.request.revoke();
    void invoke(
      revoke ? "revoke_local_media_grant" : "stop_local_media_batch",
      { contextId: context.current, grantId },
    )
      .then(() => {
        if (draft.current === binding && revoke) {
          setGrant((value) => (value === previous ? undefined : value));
          setRemoteAuthorizedDeviceId("");
        }
        if (draft.current === binding)
          setMessage(
            revoke ? "已撤销授权。已导入的素材仍在工程中。" : cancelled,
          );
      })
      .catch(() => {
        if (draft.current === binding)
          setMessage("未能核对授权状态，请重新打开工程。");
      });
  }
  return {
    open,
    request,
    disconnect,
    externalView,
    peer,
    expanded,
    waiting: Boolean(pending.current),
    externalGrant,
    localGrant,
    show() {
      openDialog();
    },
    showExternal() {
      openDialog(true);
    },
    close: closeDialog,
    kinds,
    toggle(kind: Kind) {
      setKinds((old) =>
        allKinds.filter((entry) =>
          entry === kind ? !old.includes(entry) : old.includes(entry),
        ),
      );
    },
    recursive,
    setRecursive,
    selection,
    clearSelection,
    select,
    grant,
    progress,
    result,
    message,
    blocked: progress ? "" : blockedByOther,
    remaining:
      grant && Number.isFinite(grant.expires)
        ? Math.max(0, Math.ceil((grant.expires - now) / 1000))
        : 0,
    approve(lifetime: Lifetime) {
      if (selection) void scan(selection, lifetime);
    },
    authorizeRemote,
    prepareRemote,
    remoteAlias,
    setRemoteAlias,
    remoteReady: Boolean(
      remoteAlias.trim() &&
      remoteAuthorizedDeviceId &&
      localGrant &&
      localGrant.expires > Date.now(),
    ),
    rescan() {
      if (grant) void scan(grant, "session");
    },
    retry() {
      if (grant && result?.failures.length)
        void scan(
          grant,
          "session",
          result.failures.map((item) => item.candidateId),
        );
    },
    stop,
    canStop: Boolean(
      operation.current?.grantId && progress?.label !== "核对剩余额度",
    ),
    canUndo: history.canUndoImport && !!result?.summary.added,
    autoAppend,
    undo() {
      history.undoImport();
      setResult(undefined);
      setMessage("已撤销本批，原文件和托管副本均保留。");
    },
  };
}

export type LocalMediaController = ReturnType<typeof useLocalMediaImport>;
