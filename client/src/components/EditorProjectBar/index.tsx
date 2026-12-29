// 管理本机剪辑工程的打开、新建、保存和删除，保护未保存的修改。
import { Toolbar, Input, Textarea, Button, FormDialog, Popover, IconButton, Icon } from '@/components/ui';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { EditorController, ProjectActionRequest } from '@/pages/smartEdit/lib/editorController';
import type { EditorProjectList, EditorProjectSummary } from '@/hooks/useEditorProject';
import { isDesktop } from '@/native';
import ProjectArchive from '@/components/EditorProjectBar/components/ProjectArchive';
import { useMediaOwner } from '@/mediaTasks';
import { safeMessage } from '@/api';
import { BusyButton, SkeletonList } from '@/components/Loading';
import { useConfirm } from '@/components/Confirm';
import { blocksProjectReplacement } from '@/projectMediaPolicy';
import {
  createVersionRecord,
  readVersionIndex,
  sortVersionRecords,
  type ProjectVersionRecord,
} from '@/domain/projectVersions';
import './style.css';

export interface ProjectActions {
  open: () => Promise<void>;
  save: () => Promise<void>;
  create: () => Promise<void>;
  request: ProjectActionRequest;
}
const versionRootKey = (id: string) => `lycheecut.project-version-root:${id}`;
const versionListKey = (id: string) => `lycheecut.project-versions:${id}`;
function readVersionRoot(id: string) {
  try {
    return localStorage.getItem(versionRootKey(id)) || id;
  } catch {
    return id;
  }
}
function readProjectVersions(rootId: string): ProjectVersionRecord[] {
  try {
    return sortVersionRecords(readVersionIndex(localStorage.getItem(versionListKey(rootId))));
  } catch {
    return [];
  }
}
function writeProjectVersions(rootId: string, versions: ProjectVersionRecord[]) {
  try {
    localStorage.setItem(versionListKey(rootId), JSON.stringify(sortVersionRecords(versions)));
  } catch {
    /* 本机偏好不可写时仍可继续编辑。 */
  }
}
export default function EditorProjectBar({
  app,
  disabled = false,
  pauseSave = false,
  prepareProjectAction,
  onDialogChange,
  actionsRef,
  compact = false,
}: {
  app: EditorController;
  disabled?: boolean;
  pauseSave?: boolean;
  prepareProjectAction?: () => Promise<void>;
  onDialogChange?: (open: boolean) => void;
  actionsRef?: Ref<ProjectActions>;
  compact?: boolean;
}) {
  const project = app.editorProject;
  const offline = Object.values(app.assets).some((asset) => asset.missing);
  const trigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [loading, setLoading] = useState(false);
  const [list, setList] = useState<EditorProjectList | null>(null);
  const [backups, setBackups] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [recovery, setRecovery] = useState('');
  const [error, setError] = useState('');
  const [removal, setRemoval] = useState<EditorProjectSummary>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<ProjectVersionRecord[]>([]);
  const [versionDraftOpen, setVersionDraftOpen] = useState(false);
  const [versionTitle, setVersionTitle] = useState('');
  const [versionNote, setVersionNote] = useState('');
  const confirm = useConfirm();
  const mediaOwner = useMediaOwner();
  const locked = disabled || app.busy || app.storage.changing || deleting || restoring;
  const mediaBlocked = blocksProjectReplacement(mediaOwner, app.renderMode);
  const versionRoot = project.id ? readVersionRoot(project.id) : '';
  // 同一工程的输入、拖动和批量导入只保存操作结束时的草稿。写入中又有编辑时，
  // 等新修订回填后再处理最新内容，避免首次保存创建两个工程。
  const activityBlocked =
    app.storage.changing ||
    app.analysisActivity.active ||
    app.transcribing ||
    app.renderMode === 'export' ||
    Boolean(app.mcpActivity && app.mcpActivity !== 'connected');
  const paused = disabled || pauseSave || dialog || deleting || app.localFilesBusy || activityBlocked;
  const controls = { app, locked, mediaBlocked, mediaOwner, paused, activityBlocked, pauseSave };
  const latest = useRef(controls);
  useLayoutEffect(() => {
    latest.current = controls;
  });
  const needsSave =
    isDesktop && project.dirty && !project.saving && !project.saveError && Boolean(project.name.trim());
  useEffect(() => {
    if (!needsSave || paused) return;
    const timer = window.setTimeout(() => {
      const current = latest.current.app.editorProject;
      if (
        latest.current.paused ||
        !current.dirty ||
        current.saving ||
        current.saveError ||
        current.generation !== project.generation ||
        current.draftFingerprint !== project.draftFingerprint
      )
        return;
      void current.save().catch((reason) => {
        if (latest.current.app.editorProject.generation === current.generation)
          latest.current.app.setError(safeMessage(reason));
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [needsSave, paused, project.generation, project.draftFingerprint, project.speechSources]);
  useEffect(() => {
    setVersions(project.id ? readProjectVersions(readVersionRoot(project.id)) : []);
  }, [project.id]);
  const pick = useRef<((id?: string) => void) | undefined>(undefined);
  const session = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    if (dialog) showDialog(false);
    setArchiveOpen(false);
    setLoading(false);
    setList(null);
    setBackups(false);
    setRestoring(false);
    setRecovery('');
    setRemoval(undefined);
    return () => {
      controller.abort();
      pick.current?.();
    };
  }, [project.workspaceId, project.generation]);
  function showDialog(open: boolean) {
    setDialog(open);
    onDialogChange?.(open);
  }
  async function stopPreview() {
    await prepareProjectAction?.();
    if (mediaOwner === 'editor') await app.closePreview();
  }
  function openSaveVersion() {
    setVersionTitle(`${project.name} · 版本 ${versions.length + 1}`);
    setVersionNote('手动保存的工程版本');
    setVersionDraftOpen(true);
  }
  async function saveVersion() {
    if (!isDesktop || locked || mediaBlocked || !project.name.trim()) return;
    await app.withLocalFiles(async () => {
      if (project.dirty && !project.saveError) await project.flush();
      const root = readVersionRoot(app.editorProject.id || project.id || crypto.randomUUID());
      const index = versions.length + 1;
      const name = versionTitle.trim() || `${project.name} · 版本 ${index}`;
      const saved = await project.saveCopy(name);
      const record = createVersionRecord({
        id: saved.id,
        sourceProjectId: root,
        revision: saved.revision,
        name,
        note: versionNote,
        createdAt: saved.updated_at,
      });
      const next = [record, ...versions.filter((item) => item.id !== record.id)].slice(0, 30);
      writeProjectVersions(root, next);
      try {
        localStorage.setItem(versionRootKey(saved.id), root);
      } catch {
        /* 版本仍已保存到工程目录。 */
      }
      setVersions(next);
      setVersionDraftOpen(false);
      setVersionsOpen(true);
      app.setNotice(`已保存「${record.name}」，当前工程保持不变。`);
    });
  }
  async function openVersion(record: ProjectVersionRecord) {
    if (locked || mediaBlocked) return;
    if (!(await confirm(`打开「${record.name}」？当前工程会切换到这个版本。`))) return;
    if (!(await replace())) return;
    await stopPreview();
    const missing = await app.withLocalFiles(() => project.open(record.id, undefined, record.revision));
    app.setNotice(missing.length ? '版本已打开，部分素材需要重新关联。' : '版本已打开，可以继续编辑。');
  }
  async function deleteVersion(record: ProjectVersionRecord) {
    if (locked || mediaBlocked || record.id === project.id) return;
    if (!(await confirm(`删除保存的版本「${record.name}」？当前工程不会受到影响。`))) return;
    await app.withLocalFiles(() =>
      project.remove({
        id: record.id,
        name: record.name,
        revision: record.revision,
        updated_at: record.createdAt,
      })
    );
    const next = versions.filter((item) => item.id !== record.id);
    writeProjectVersions(versionRoot, next);
    setVersions(next);
    app.setNotice('保存的版本已删除。');
  }
  async function loadList(history = false) {
    const waiting = pick.current;
    if (history && waiting) return;
    const signal = session.current?.signal;
    const active = () => !signal?.aborted && pick.current === waiting;
    showDialog(true);
    setLoading(true);
    setError('');
    setRecovery('');
    setBackups(history);
    setList(null);
    try {
      if (!waiting && !dialog) {
        await stopPreview();
        if (!active()) return;
        if (isDesktop && project.dirty && !project.saveError && project.name.trim()) await project.flush();
      }
      if (!active()) return;
      const result = await app.withLocalFiles(history ? project.listBackups : project.list);
      if (active()) setList(result);
    } catch (e) {
      if (active()) setError(history ? '读取自动备份失败，请检查工作目录后刷新。' : safeMessage(e));
    } finally {
      if (active()) setLoading(false);
    }
  }
  async function replace() {
    const current = latest.current.app;
    if (current.editorProject.dirty) {
      if (isDesktop && !current.editorProject.saveError && current.editorProject.name.trim())
        await current.editorProject.flush();
      else if (!(await confirm('当前工程有未保存修改。切换将丢弃这些修改，确认继续？'))) return false;
    }
    return (
      !current.editAssistantDirty ||
      (await confirm('切换工程会放弃剪辑要求和本轮建议。已提交的请求仍可能完成。确认继续？'))
    );
  }
  const protectCurrent = project.dirty || app.editAssistantDirty;
  const removalBlocked =
    locked ||
    mediaBlocked ||
    app.localFilesBusy ||
    app.transcribing ||
    app.analysisActivity.active ||
    app.renderMode === 'export' ||
    app.mcpActivity === 'running';
  const relinkBlocked =
    !isDesktop ||
    removalBlocked ||
    !project.id ||
    !project.revision ||
    project.dirty ||
    paused ||
    app.editAssistantDirty ||
    !offline;
  function canContinue() {
    const current = latest.current.app.editorProject;
    return (
      !latest.current.activityBlocked &&
      !latest.current.mediaBlocked &&
      !pick.current &&
      current.workspaceId === project.workspaceId &&
      current.generation === project.generation &&
      current.id === project.id &&
      current.revision === project.revision &&
      latest.current.app.assets === app.assets &&
      current.draftFingerprint === project.draftFingerprint &&
      current.speechSources === project.speechSources &&
      !current.saving
    );
  }
  async function relinkAssets() {
    const signal = session.current?.signal;
    if (relinkBlocked || pick.current || !signal || signal.aborted) return;
    await app.run(async () => {
      await app.withLocalFiles(async () => {
        await stopPreview();
        if (signal.aborted || !canContinue()) return;
        try {
          const report = await project.relinkAssets((assets) => {
            if (
              signal.aborted ||
              !canContinue() ||
              latest.current.pauseSave ||
              latest.current.app.editAssistantDirty
            )
              throw Error('工程已变化，未应用重连结果。');
            app.setAssets(assets);
          });
          if (!report || signal.aborted) return;
          const { found, missing, ambiguous, failed } = report;
          if (!found && !missing && !ambiguous && !failed) {
            app.setNotice('没有可重连的离线素材。请重新打开工程核对素材状态。');
            return;
          }
          app.setNotice(
            (found ? `已找回 ${found} 个素材，` : '没有匹配成功的素材。') +
              `未找到 ${missing} 个，多个匹配 ${ambiguous} 个，校验失败 ${failed} 个。` +
              (missing || ambiguous || failed ? '未匹配的素材保持离线。' : '')
          );
        } catch (reason) {
          if (!signal.aborted) app.setError(safeMessage(reason));
        }
      });
    });
  }
  async function restoreBackup(item: EditorProjectSummary) {
    const signal = session.current?.signal;
    if (
      !isDesktop ||
      !backups ||
      pick.current ||
      removalBlocked ||
      activityBlocked ||
      project.saving ||
      !signal ||
      signal.aborted
    )
      return;
    const canOpen = !protectCurrent && !pauseSave;
    setRestoring(true);
    let created = false;
    try {
      const approved = await confirm(
        `将「${item.name}」在 ${new Date(item.updated_at).toLocaleString()} 的自动备份恢复为新副本？原工程和备份不会被覆盖。` +
          (canOpen ? '恢复成功后打开副本。' : '当前仍有未完成的编辑，恢复后将保留当前工程。'),
        undefined,
        signal
      );
      if (!approved || signal.aborted) return;
      if (!canContinue()) {
        setError('当前工程已变化，请重新选择备份。');
        return;
      }
      await app.withLocalFiles(async () => {
        const saved = await project.restoreBackup(item);
        created = true;
        if (signal.aborted) return;
        const safeToOpen = () =>
          !signal.aborted &&
          canContinue() &&
          !latest.current.app.editorProject.dirty &&
          !latest.current.app.editAssistantDirty &&
          !latest.current.pauseSave;
        if (!canOpen || !safeToOpen()) {
          setRecovery('已恢复为新副本，当前编辑已保留。请返回工程列表查看副本。');
          return;
        }
        const missing = await project.open(
          saved.id,
          () => {
            if (!safeToOpen()) throw Error('当前工程已变化。');
          },
          saved.revision
        );
        showDialog(false);
        app.setNotice(
          missing.length ? '恢复副本已打开，部分素材需要重新关联。' : '已打开恢复副本，原工程保持不变。'
        );
      });
    } catch {
      if (!signal.aborted)
        setError(
          created
            ? '已创建恢复副本，但未能安全打开。当前编辑已保留，请返回工程列表核对。'
            : '未能确认恢复结果，请返回工程列表核对是否已有副本。'
        );
    } finally {
      if (!signal.aborted) setRestoring(false);
    }
  }
  async function deleteProject() {
    if (!removal || removalBlocked || pick.current || !isDesktop) return;
    const isCurrent = removal.id === project.id;
    if (isCurrent && protectCurrent) return;
    setDeleting(true);
    setDeleteError('');
    try {
      const { indexReady } = await app.withLocalFiles(() => project.remove(removal));
      if (isCurrent && latest.current.app.editorProject.id === removal.id) app.resetEditor();
      setList(
        (previous) =>
          previous && { ...previous, items: previous.items.filter((item) => item.id !== removal.id) }
      );
      setRemoval(undefined);
      if (app.token) {
        const sync = app.onProjectDeleted;
        const warn = () => app.setError('本机工程已删除，云端列表将在重新连接后更新。');
        if (sync) void indexReady.then(() => sync(removal.id)).catch(warn);
        else warn();
      }
    } catch (reason) {
      setDeleteError(safeMessage(reason) || '无法删除工程，请刷新列表后重试。');
    } finally {
      setDeleting(false);
    }
  }
  async function importLegacy() {
    if (locked || mediaBlocked || !(await replace())) return;
    await stopPreview();
    const missing = await app.withLocalFiles(project.importLegacy);
    if (missing === null) return;
    showDialog(false);
    app.setNotice(
      missing.length ? '已导入独立副本，请重新关联本机素材。' : '已导入独立副本，原文件保持不变。'
    );
  }
  async function create() {
    if (locked || mediaBlocked) return;
    if (await replace()) {
      await stopPreview();
      app.resetEditor();
    }
  }
  async function save() {
    if (locked || !isDesktop || !project.dirty) return;
    await app.withLocalFiles(project.flush);
  }
  const request: ProjectActionRequest = async (
    action,
    { signal, check, beforeStart, mcpScope, direct = false }
  ) => {
    if (!isDesktop || signal.aborted || locked || mediaBlocked || dialog || pick.current) return false;
    const copy = action === 'save_copy';
    if (!copy && (project.dirty || app.editAssistantDirty)) return false;
    const title =
      Array.from(project.name.trim() || '未命名工程')
        .slice(0, 116)
        .join('') + '（副本）';
    let target: string | undefined;
    if (action === 'open') {
      target = await new Promise<string | undefined>((resolve) => {
        function abort() {
          choose();
        }
        function choose(id?: string) {
          if (pick.current !== choose) return;
          pick.current = undefined;
          signal.removeEventListener('abort', abort);
          setLoading(false);
          showDialog(false);
          resolve(id);
        }
        pick.current = choose;
        signal.addEventListener('abort', abort, { once: true });
        void loadList();
      });
      if (!target) return false;
    } else if (
      !direct &&
      !(await confirm(
        copy
          ? '外部客户端请求另存工程「' + title + '」。副本将独立保存，当前工程保持原样。'
          : '外部客户端请求新建空工程。当前共享会结束，需在新工程重新批准。',
        undefined,
        signal
      ))
    )
      return false;
    await check();
    const current = latest.current;
    if (
      signal.aborted ||
      current.locked ||
      current.mediaBlocked ||
      (!copy && (current.app.editorProject.dirty || current.app.editAssistantDirty))
    )
      return false;
    if (copy) {
      await current.app.withLocalFiles(() => {
        beforeStart();
        return current.app.editorProject.saveCopy(title, mcpScope);
      });
      current.app.setNotice('工程副本已保存，当前工程保持原样。');
      return true;
    }
    if (current.mediaOwner === 'editor') await current.app.closePreview();
    await check();
    if (signal.aborted) return false;
    if (target) {
      const id = target;
      const missing = await current.app.withLocalFiles(() =>
        current.app.editorProject.open(id, async () => {
          await check();
          beforeStart();
        })
      );
      current.app.setNotice(
        missing.length
          ? '工程已打开，部分素材需要重新关联。请在此工程重新授权。'
          : '工程已打开。请在此工程重新授权。'
      );
    } else {
      beforeStart();
      current.app.resetEditor();
      current.app.setNotice('已新建空工程。请在此工程重新授权。');
    }
    return true;
  };
  useImperativeHandle(actionsRef, () => ({
    open: async () => {
      if (!locked && !mediaBlocked && isDesktop) await loadList();
    },
    save,
    create,
    request,
  }));
  const menu = (
    <Toolbar className="button-row">
      {offline && (
        <BusyButton
          className="button small ghost"
          disabled={relinkBlocked}
          title={project.dirty || !project.id ? '请先保存工程' : '选择文件夹，只找回内容唯一匹配的离线素材'}
          onClick={relinkAssets}
        >
          批量找回离线素材
        </BusyButton>
      )}
      {project.saveError && (
        <BusyButton
          className="button small secondary"
          disabled={locked || !project.name.trim() || project.saving}
          onClick={() => app.run(save)}
        >
          重试保存
        </BusyButton>
      )}
      {project.saveError && project.id && project.dirty && (
        <BusyButton
          className="button small secondary"
          disabled={locked || mediaBlocked || paused || !project.name.trim() || project.saving}
          onClick={() =>
            app.run(async () => {
              if (!(await confirm('将当前修改保存为独立工程并切换到副本？原工程保持不变。'))) return;
              await app.withLocalFiles(project.keepDraftCopy);
            })
          }
        >
          保留为副本
        </BusyButton>
      )}
      <BusyButton
        className="button small ghost"
        disabled={locked || mediaBlocked}
        onClick={() => app.run(create)}
      >
        新建工程
      </BusyButton>
      <BusyButton
        className="button small ghost"
        disabled={!isDesktop || locked || mediaBlocked}
        onClick={() => loadList()}
      >
        打开工程
      </BusyButton>
      <BusyButton
        className="button small ghost"
        disabled={!isDesktop || locked || mediaBlocked || !project.name.trim()}
        onClick={openSaveVersion}
      >
        保存版本
      </BusyButton>
      <Button
        className="button small ghost"
        disabled={!isDesktop || removalBlocked || activityBlocked || pauseSave || !!pick.current}
        onClick={() => setArchiveOpen(true)}
      >
        工程归档与迁移
      </Button>
      <Button
        className="button small ghost"
        disabled={!project.id || !versions.length}
        onClick={() => setVersionsOpen(true)}
      >
        版本{versions.length ? ` (${versions.length})` : ''}
      </Button>
    </Toolbar>
  );
  const selectingForMcp = Boolean(pick.current);
  return (
    <>
      <div className="editor-project-bar">
        <label>
          工程名称
          <Input
            value={project.name}
            maxLength={120}
            onChange={(e) => project.setName(e.target.value)}
            disabled={locked}
          />
        </label>
        <span
          role="status"
          title={project.saveError || undefined}
          className={`tag ${project.dirty ? 'warn' : ''}`}
        >
          {project.saving
            ? '保存中…'
            : !project.name.trim()
              ? '请填写工程名称'
              : project.saveError
                ? '保存失败'
                : project.dirty
                  ? isDesktop
                    ? '待自动保存'
                    : '未保存修改'
                  : project.id
                    ? '已保存'
                    : '新工程'}
        </span>
        {compact ? (
          <>
            <IconButton
              ref={trigger}
              size="sm"
              variant="ghost"
              label="工程菜单"
              title={offline ? '工程菜单 · 有离线素材，可批量找回' : '工程菜单'}
              icon={<Icon name={offline ? 'alert' : 'chevD'} size={14} />}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(!menuOpen)}
            />
            <IconButton
              label="打开工程"
              size="sm"
              variant="ghost"
              title="打开工程"
              disabled={!isDesktop || locked || mediaBlocked}
              icon={<Icon name="file" size={16} />}
              onClick={() => void loadList()}
            />
            {menuOpen && (
              <Popover
                open
                anchor={trigger}
                label="工程操作"
                placement="bottom"
                align="start"
                width={226}
                onClose={() => setMenuOpen(false)}
              >
                <div
                  className="studio-project-menu"
                  onClick={(event) => {
                    if (event.target instanceof Element && event.target.closest('button:not(:disabled)'))
                      setMenuOpen(false);
                  }}
                >
                  {menu}
                </div>
              </Popover>
            )}
          </>
        ) : (
          menu
        )}
      </div>
      {archiveOpen && (
        <ProjectArchive
          app={app}
          disabled={removalBlocked || activityBlocked || pauseSave || project.saving}
          offline={offline}
          canOpen={() =>
            canContinue() &&
            !latest.current.pauseSave &&
            !latest.current.app.editorProject.dirty &&
            !latest.current.app.editAssistantDirty
          }
          stopPreview={stopPreview}
          onClose={() => setArchiveOpen(false)}
        />
      )}
      {offline && (
        <div className={compact ? 'ui-sr-only' : 'notice warn editor-missing'} role="alert">
          有素材缺失或校验失败。可选择文件夹批量找回，或在对应素材槽重新导入。
        </div>
      )}
      {app.localFilesBusy && (
        <p className="editor-file-status helper" role="status">
          正在读取、校验或保存本地文件，请稍候。
        </p>
      )}
      {dialog && (
        <FormDialog
          title={selectingForMcp ? '选择要打开的剪辑工程' : backups ? '工程自动备份' : '打开剪辑工程'}
          viewKey={backups ? 'backups' : 'projects'}
          closeDisabled={!selectingForMcp && (locked || loading)}
          onClose={() => {
            if (pick.current) pick.current();
            else if (!locked && !loading) showDialog(false);
          }}
          actions={
            <>
              {selectingForMcp ? (
                <Button label="取消" onClick={() => pick.current?.()} />
              ) : backups ? (
                <Button label="返回工程列表" disabled={locked || loading} onClick={() => void loadList()} />
              ) : (
                <>
                  <Button label="自动备份" disabled={locked || loading} onClick={() => void loadList(true)} />
                  <BusyButton
                    className="button secondary"
                    disabled={locked || loading || mediaBlocked}
                    onClick={() => app.run(importLegacy)}
                  >
                    导入旧版工程
                  </BusyButton>
                </>
              )}
              <BusyButton
                className="button secondary"
                disabled={locked || loading}
                onClick={() => {
                  if (!selectingForMcp || pick.current) void loadList(backups);
                }}
              >
                {backups ? '刷新备份' : '刷新列表'}
              </BusyButton>
            </>
          }
        >
          <p className="helper">
            {selectingForMcp
              ? '外部客户端请求打开工程。请在本机选择。旧共享会结束，工程列表不会发给客户端。'
              : backups
                ? '按保存时间列出当前工作区的滚动备份。原工程损坏或丢失时也可恢复为独立副本。'
                : '这里只显示当前工作区的工程。旧版工程可手动导入为副本，原素材需重新关联。'}
          </p>
          {loading ? (
            <SkeletonList loading />
          ) : error ? (
            <p className="notice err" role="alert">
              {error}
            </p>
          ) : recovery ? (
            <p role="status" className="notice">
              {recovery}
            </p>
          ) : (
            <>
              {Boolean(list?.unavailable_roots || list?.unreadable_files) && (
                <p className="notice warn">
                  {list?.unavailable_roots || 0} 个目录不可用，{list?.unreadable_files || 0} 个
                  {backups ? '备份' : '工程'}无法读取。请检查原磁盘连接或工程文件。
                  {!backups && !selectingForMcp && '也可以从「自动备份」中恢复副本。'}
                </p>
              )}
              {!list?.items.length ? (
                <div className="empty-state">
                  <h3>{backups ? '暂无可恢复的自动备份' : '还没有可打开的剪辑工程'}</h3>
                  <p>
                    {backups ? '工程保存后，近期备份会显示在这里。' : '编辑后会自动保存，下次可从这里继续。'}
                  </p>
                </div>
              ) : backups && !selectingForMcp ? (
                <div className="editor-project-list" aria-label="自动备份列表">
                  {list.items.map((item) => (
                    <div className="editor-project-row editor-backup-row" key={item.id + item.revision}>
                      <div className="summary-copy">
                        <strong title={item.name}>{item.name}</strong>
                        <small>
                          {new Date(item.updated_at).toLocaleString()} · 修订 {item.revision.slice(0, 10)}
                        </small>
                      </div>
                      <BusyButton
                        className="button small secondary"
                        disabled={removalBlocked || activityBlocked || project.saving}
                        onClick={() => restoreBackup(item)}
                      >
                        恢复为新副本
                      </BusyButton>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="editor-project-list">
                  {list.items.map((item) => {
                    const savedAt = new Date(item.updated_at).toLocaleString();
                    const current = item.id === project.id;
                    const protectedDraft = current && protectCurrent;
                    return (
                      <div className="editor-project-row" key={item.id}>
                        <BusyButton
                          className="project-summary"
                          disabled={locked || mediaBlocked || app.localFilesBusy}
                          onClick={() => {
                            if (selectingForMcp) {
                              pick.current?.(item.id);
                              return;
                            }
                            return app.run(async () => {
                              if (!(await replace())) return;
                              await stopPreview();
                              const missing = await app.withLocalFiles(() =>
                                project.open(item.id, undefined, item.revision)
                              );
                              showDialog(false);
                              app.setNotice(
                                missing.length
                                  ? '工程已打开，部分素材离线。请在工程菜单中选择「批量找回离线素材」。'
                                  : '工程已打开，可继续编辑。'
                              );
                            });
                          }}
                        >
                          <span className="summary-copy">
                            <strong title={item.name}>{item.name}</strong>
                            <small>
                              保存于 {savedAt}
                              {current && ' · 当前工程'}
                            </small>
                            {!selectingForMcp && protectedDraft && (
                              <small>有未保存的修改，请先处理后再删除。</small>
                            )}
                          </span>
                          <span>打开</span>
                        </BusyButton>
                        {!selectingForMcp && (
                          <Button
                            label="删除"
                            size="sm"
                            variant="destructive"
                            aria-label={`删除「${item.name}」，保存于 ${savedAt}`}
                            disabled={removalBlocked || protectedDraft}
                            onClick={() => {
                              setDeleteError('');
                              setRemoval(item);
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </FormDialog>
      )}
      {versionDraftOpen && (
        <FormDialog
          title="保存工程版本"
          size="compact"
          trackChanges={false}
          onClose={() => setVersionDraftOpen(false)}
          actions={
            <>
              <Button label="取消" onClick={() => setVersionDraftOpen(false)} />
              <BusyButton className="button primary" onClick={() => void app.run(saveVersion)}>
                保存版本
              </BusyButton>
            </>
          }
        >
          <p className="helper">保存为独立工程副本，当前工程继续保持不变。</p>
          <label>
            版本名称
            <Input
              value={versionTitle}
              maxLength={120}
              onChange={(event) => setVersionTitle(event.target.value)}
            />
          </label>
          <label>
            版本备注
            <Textarea
              rows={3}
              value={versionNote}
              maxLength={240}
              onChange={(event) => setVersionNote(event.target.value)}
            />
          </label>
        </FormDialog>
      )}
      {versionsOpen && (
        <FormDialog
          title="工程版本"
          size="compact"
          trackChanges={false}
          onClose={() => setVersionsOpen(false)}
          actions={<Button label="关闭" onClick={() => setVersionsOpen(false)} />}
        >
          <p className="helper">
            版本是当前工程的独立副本，适合在大改之前保留还原点。打开版本后可以继续编辑并再次保存版本。
          </p>
          {!versions.length ? (
            <div className="empty-state">
              <h3>还没有保存的版本</h3>
              <p>点击「保存版本」建立第一个还原点。</p>
            </div>
          ) : (
            <div className="editor-project-list editor-version-list">
              {versions.map((version) => (
                <div className="editor-project-row" key={version.id}>
                  <BusyButton
                    className="project-summary"
                    disabled={locked || mediaBlocked}
                    onClick={() => void openVersion(version)}
                  >
                    <span className="summary-copy">
                      <strong title={version.name}>{version.name}</strong>
                      <small>
                        保存于 {new Date(version.createdAt).toLocaleString()}
                        {version.id === project.id && ' · 当前版本'}
                      </small>
                      <small>版本 {version.revision.slice(0, 10)}</small>
                      {version.note && <small>{version.note}</small>}
                    </span>
                    <span>打开</span>
                  </BusyButton>
                  <Button
                    label="删除"
                    size="sm"
                    variant="destructive"
                    disabled={locked || mediaBlocked || version.id === project.id}
                    onClick={() => void deleteVersion(version)}
                  />
                </div>
              ))}
            </div>
          )}
        </FormDialog>
      )}
      {removal && (
        <FormDialog
          title="删除剪辑工程"
          role="alertdialog"
          size="compact"
          trackChanges={false}
          closeDisabled={deleting}
          feedback={deleteError}
          onClose={() => setRemoval(undefined)}
          actions={
            <>
              <Button label="取消" disabled={deleting} onClick={() => setRemoval(undefined)} />
              <Button
                label="确认删除"
                variant="destructive"
                loading={deleting}
                disabled={removalBlocked || (removal.id === project.id && protectCurrent)}
                onClick={() => void deleteProject()}
              />
            </>
          }
        >
          <p className="ui-confirm-message">确认删除「{removal.name}」吗？</p>
          <p className="helper">保存于 {new Date(removal.updated_at).toLocaleString()}</p>
          <p>
            {removal.id === project.id && '删除后会关闭当前工程。'}
            工程文件将移到工作目录的「projects/已删除」，素材和已导出的成片会保留。
          </p>
        </FormDialog>
      )}
    </>
  );
}
