// 仅在 Mac 主窗口展示独立的无界面权限。打开面板不读取系统凭据，也不修改外部配置。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, FormDialog } from '@/components/ui';
import { invoke } from '@/native';
import {
  accessSession,
  configuration,
  type AccessStatus,
  type Directory,
  type Permission,
} from '@/pages/smartEdit/components/McpSharing/lib/headlessAccess';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import LocalWorkspace from '@/pages/smartEdit/components/McpSharing/components/HeadlessAccess/components/LocalWorkspace';
import './style.css';

interface HeadlessAccessProps {
  app: EditorController;
  blocked: boolean;
}

interface Confirmation {
  action: Permission;
  label: string;
  detail: string;
}

function directoryText(folder: Directory | undefined) {
  if (folder?.status === 'available') return folder.path;
  if (folder?.status === 'legacy') return '旧授权未记录路径，请重新选择以显示目录。';
  if (folder?.status === 'unavailable') return '原目录已变更或不可用，请重新选择。';
  return '未授权';
}

export default function HeadlessAccess({ app, blocked }: HeadlessAccessProps) {
  const { workspaceId } = app.editorProject;
  const loggedIn = Boolean(app.token && workspaceId);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<AccessStatus>({});
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [copyMessage, setCopyMessage] = useState('');
  const session = useRef<ReturnType<typeof accessSession> | null>(null);
  const copying = useRef(false);
  const { access, pending, error, message, agentToken } = status;
  const disabled = !!pending || blocked || !loggedIn || app.storage.changing;
  const roots = JSON.stringify([app.storage.config?.active_root, app.storage.config?.previous_roots]);

  function discard() {
    session.current?.close();
    session.current = null;
    copying.current = false;
  }
  function close() {
    discard();
    setOpen(false);
    setConfirmation(undefined);
    setStatus({});
    setCopyMessage('');
  }
  useLayoutEffect(() => {
    close();
    return discard;
  }, [workspaceId, app.token, app.apiBase, roots, app.storage.changing]);

  async function copyConfig(token?: string) {
    const current = session.current;
    if (!current || !access || disabled || copying.current) return;
    copying.current = true;
    try {
      await navigator.clipboard.writeText(configuration(access.command, token));
      if (current === session.current)
        setCopyMessage(token ? '已复制通用 Agent 配置，请妥善保管连接凭据。' : '已复制签名 Codex 专用配置。');
    } catch {
      if (current === session.current) setCopyMessage('无法写入剪贴板，请展开配置并手动复制。');
    } finally {
      if (current === session.current) copying.current = false;
    }
  }

  function action(key: Permission, label: string, detail: string) {
    return (
      <Button
        size="sm"
        variant={key === 'revoke' ? 'destructive' : 'secondary'}
        disabled={disabled}
        onClick={() => {
          setCopyMessage('');
          setConfirmation({ action: key, label, detail });
        }}
      >
        {label}
      </Button>
    );
  }
  const revoke = action(
    'revoke',
    '撤销账号工作区授权',
    '撤销当前账号的无界面权限，包括工程、目录和桌面唤起。独立本机工作区与桌面配对保持不变。'
  );

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        label="无界面 MCP"
        title="管理无界面 Agent 授权与连接配置"
        disabled={app.storage.changing}
        onClick={() => {
          if (open || session.current) return;
          if (loggedIn)
            session.current = accessSession(
              workspaceId,
              (args) => invoke('headless_access', args),
              setStatus
            );
          setOpen(true);
        }}
      />
      {open && (
        <FormDialog
          title="无界面 MCP"
          subtitle="本机 MCP 客户端 · 标准 stdio"
          size="compact"
          className="headless-access"
          trackChanges={false}
          viewKey={confirmation?.action ?? 'status'}
          onClose={close}
          closeDisabled={pending === 'writing'}
          feedback={error}
          actions={
            confirmation ? (
              <>
                <Button label="取消" onClick={() => setConfirmation(undefined)} />
                <Button
                  label={'确认' + confirmation.label}
                  variant={confirmation.action === 'revoke' ? 'destructive' : 'primary'}
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    setConfirmation(undefined);
                    void session.current?.run(confirmation.action);
                  }}
                />
              </>
            ) : (
              <>
                <Button label="关闭" disabled={pending === 'writing'} onClick={close} />
                {loggedIn && (
                  <Button
                    variant="primary"
                    label={pending === 'writing' ? '正在变更授权' : pending ? '正在检查授权' : '检查本机授权'}
                    disabled={disabled}
                    onClick={() => {
                      setCopyMessage('');
                      void session.current?.run();
                    }}
                  />
                )}
              </>
            )
          }
        >
          <div className="headless-body">
            {confirmation ? (
              <>
                <h3>{confirmation.label}</h3>
                <p>{confirmation.detail}</p>
                <p>
                  变更会使旧配置中的通用凭据、快照、候选和回执失效。请先保存要保留的草稿。操作结果不明时不要重复提交。
                </p>
              </>
            ) : (
              <>
                <p>
                  桌面配对（--pair）连接当前打开的工程。无界面模式（--headless）单独授权，可在编辑器关闭后处理已保存的工程。
                </p>
                <LocalWorkspace />
                {!loggedIn ? (
                  <p role="status">要使用已有账号工程，请先登录。独立本机工作区可直接在终端授权。</p>
                ) : (
                  <>
                    {!access && (
                      <p>
                        默认关闭。点击「检查本机授权」核对登录和授权，系统可能要求确认访问。检查不会开启权限。
                      </p>
                    )}
                    {message && <p role="status">{message}</p>}
                    {blocked && <p role="status">请先完成当前编辑任务，再管理授权。</p>}
                    {access && (
                      <>
                        <div className="headless-row">
                          <strong>
                            {access.edit ? '工程读写已授权' : access.enabled ? '仅授权工程清单' : '尚未授权'}
                          </strong>
                          {!access.enabled
                            ? action(
                                'list',
                                '授权工程清单',
                                '允许官方签名的 Codex 列出当前账号和工作区的工程名与保存版本。未授予读写权限。其他 Agent 需另行生成配置。'
                              )
                            : access.edit
                              ? action(
                                  'list',
                                  '降为仅清单',
                                  '保留工程清单，撤销读写、导入目录、桌面唤起、媒体处理及其下级授权。'
                                )
                              : action(
                                  'edit',
                                  '授权工程读写',
                                  '允许读取工程内容、新建、复制、编辑和保存工程。素材导入、媒体处理和桌面唤起仍须单独授权。'
                                )}
                        </div>
                        <p className="headless-hint">
                          授权持续有效，仍需登录和账号核验。退出登录、切换账号或工作目录会撤销授权。
                        </p>
                        {access.edit && (
                          <>
                            <div className="headless-row">
                              <span>素材目录</span>
                              {action(
                                'source',
                                access.import ? '更换素材目录' : '授权素材目录',
                                '允许导入所选目录及子目录中明确指定的本机文件。选择新目录会替换旧授权。'
                              )}
                              {access.import &&
                                action(
                                  'stopSource',
                                  '撤销素材目录',
                                  '停止从已选目录导入。保留工程读写及其他授权。'
                                )}
                            </div>
                            <p className="headless-path">{directoryText(access.directories?.source)}</p>
                            <div className="headless-row">
                              <span>桌面唤起</span>
                              {access.desktop
                                ? action('stopDesktop', '停止桌面唤起', '禁止无界面连接请求桌面打开工程。')
                                : action(
                                    'desktop',
                                    '授权桌面唤起',
                                    '仅在你明确要求查看时，允许已授权的 Agent 唤起桌面并打开指定的已保存版本。未保存的工程不会被替换。'
                                  )}
                            </div>
                            <div className="headless-row">
                              <span>媒体处理</span>
                              {access.processing
                                ? action(
                                    'stopProcessing',
                                    '停止媒体处理',
                                    '同时撤销字幕正文、预览和导出目录权限。'
                                  )
                                : action(
                                    'processing',
                                    '授权转写和试剪',
                                    '允许在本机处理素材、分析、转写和生成试剪候选。应用候选仍需预览和明确确认。'
                                  )}
                            </div>
                            {access.processing && (
                              <>
                                <div className="headless-row">
                                  <span>字幕正文</span>
                                  {access.script
                                    ? action(
                                        'stopScript',
                                        '撤销字幕正文',
                                        '禁止读取正文和校字，同时限制带字幕的预览与导出。'
                                      )
                                    : action(
                                        'script',
                                        '授权字幕正文',
                                        '允许读取台词和字幕正文、校对内容，正文可能进入对话。'
                                      )}
                                </div>
                                <div className="headless-row">
                                  <span>预览媒体</span>
                                  {access.preview
                                    ? action('stopPreview', '撤销预览', '停止提供临时视频和画面预览。')
                                    : action(
                                        'preview',
                                        '授权预览',
                                        '允许取回含画面、声音的临时视频。预览可能进入对话，带字幕的内容还需正文授权。'
                                      )}
                                </div>
                                <div className="headless-row">
                                  <span>导出目录</span>
                                  {action(
                                    'output',
                                    access.output ? '更换导出目录' : '授权导出目录',
                                    '只允许在工作目录以外的所选文件夹本层新建 MP4，不能覆盖现有文件。'
                                  )}
                                  {access.output &&
                                    action(
                                      'stopOutput',
                                      '撤销导出目录',
                                      '停止向已选目录导出。已导出的文件保留。'
                                    )}
                                </div>
                                <p className="headless-path">{directoryText(access.directories?.output)}</p>
                              </>
                            )}
                          </>
                        )}
                        {access.enabled && access.generation && (
                          <>
                            <div className="headless-row">
                              <strong>通用 Agent · {access.agentEnabled ? '已启用' : '未启用'}</strong>
                              {action(
                                'issueAgent',
                                access.agentEnabled ? '重新生成通用 Agent 配置' : '生成通用 Agent 配置',
                                '持有此配置的本机 Agent 将获得当前账号工作区上方列出的全部权限。凭据仅在生成时显示，重新生成会使旧配置失效。'
                              )}
                              {access.agentEnabled &&
                                action(
                                  'stopAgent',
                                  '停用通用 Agent',
                                  '立即停用当前账号的通用连接凭据，保留签名 Codex 和独立本机工作区的授权。'
                                )}
                            </div>
                            <p className="headless-hint">
                              请先选好权限。变更权限后需重新生成配置。请保留 env，仅粘贴到可信客户端的本机 MCP
                              设置。
                            </p>
                            {agentToken && (
                              <div className="headless-agent-config">
                                <Button
                                  size="sm"
                                  variant="primary"
                                  disabled={disabled}
                                  onClick={() => copyConfig(agentToken)}
                                >
                                  复制通用 Agent 配置
                                </Button>
                                <p className="headless-hint">
                                  含访问凭据，请勿分享。关闭面板或重新检查后将不再显示。
                                </p>
                                <details>
                                  <summary>查看通用配置（含访问凭据）</summary>
                                  <pre className="mcp-config-preview">
                                    {configuration(access.command, agentToken)}
                                  </pre>
                                </details>
                              </div>
                            )}
                          </>
                        )}
                        <div className="headless-row">
                          <strong>签名 Codex 专用</strong>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={disabled}
                            onClick={() => copyConfig()}
                          >
                            复制 Codex 配置
                          </Button>
                        </div>
                        {copyMessage && <p role="status">{copyMessage}</p>}
                        <details>
                          <summary>查看 Codex 的 --stdio --headless 配置</summary>
                          <pre className="mcp-config-preview">{configuration(access.command)}</pre>
                        </details>
                        <p className="headless-hint">
                          复制不会安装服务或改动权限。授权变更后请先调用 get_connection_status，再获取新快照。
                        </p>
                      </>
                    )}
                    {(access?.enabled || error) && <div className="headless-revoke">{revoke}</div>}
                  </>
                )}
              </>
            )}
          </div>
        </FormDialog>
      )}
    </>
  );
}
