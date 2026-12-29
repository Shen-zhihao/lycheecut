// 首次运行发现本机客户端，授权前只显示可连接项。单个客户端始终使用同一个 MCP 服务。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, FormDialog } from '@/components/ui';
import { invoke, isDesktop, isMac, isWindows } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import HeadlessAccess from '@/pages/smartEdit/components/McpSharing/components/HeadlessAccess';
import { parseAccess } from '@/pages/smartEdit/components/McpSharing/lib/headlessAccess';
import {
  clientNames,
  emptyRights,
  readOverview,
  rightsAfterChange,
  states,
  titles,
  type ClientId,
  type Overview,
  type Request,
  type Rights,
  type Scope,
  type Target,
} from '@/pages/smartEdit/components/McpSharing/lib/agentConnections';
import './style.css';

interface Props {
  app: EditorController;
  blocked: boolean;
  children?: ReactNode;
}
type Confirmation = { title: string; detail: string; request: Request };
let started = false;
export default function AgentConnections({ app, blocked, children }: Props) {
  const [open, setOpen] = useState(false);
  const [overview, setOverview] = useState<Overview>();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<Confirmation>();
  const [target, setTarget] = useState<Target>('desktop');
  const [rights, setRights] = useState<Rights>(emptyRights);
  const [skills, setSkills] = useState(false);
  const [account, setAccount] = useState<ReturnType<typeof parseAccess>>();
  const running = useRef(false);
  const epoch = useRef(0);
  const supported = isDesktop && (isMac || isWindows);
  const workspaceId = app.editorProject.workspaceId;
  const ready = Boolean(overview?.enabled && !pending && !blocked && !app.storage.changing);
  const candidates =
    overview?.clients
      .filter((row) => row.state === 'available' || row.state === 'registered')
      .map((row) => row.id) ?? [];
  async function request(input: Request) {
    if (running.current) return;
    const turn = epoch.current;
    running.current = true;
    setPending(true);
    setProblem('');
    setNotice('');
    try {
      const result = readOverview(await invoke<unknown>('agent_connections', { request: input }));
      if (turn !== epoch.current) return;
      setOverview(result);
      if (input.action === 'automatic')
        setNotice(
          input.enabled
            ? '已开启自动注册。尚未授权的客户端不能访问工程。'
            : '已停止自动注册，不会断开现有连接。'
        );
      if (
        input.action === 'startup' &&
        result.automatic === null &&
        result.enabled &&
        result.clients.some((row) => row.state === 'available')
      )
        setOpen(true);
      if (input.action === 'connect') {
        if (
          input.clients.some(
            (id) =>
              !result.clients.some(
                (row) => row.id === id && row.state === 'connected' && row.target === input.scope.mode
              )
          )
        ) {
          setProblem('有客户端未完成连接，请检查列表。');
        } else setNotice('已完成注册。请重启对应客户端或新开会话，加载 lycheecut。');
      }
      if (input.action === 'disconnect' || input.action === 'disconnectAll')
        setNotice('连接已撤销。已保存的工程和手动配置会保留。');
    } catch {
      if (turn === epoch.current) {
        setProblem(
          input.action === 'scan' || input.action === 'startup'
            ? '未能读取 Agent 配置，请检查设置文件和目录权限。'
            : '操作可能只完成了一部分，请刷新核对每个客户端的状态。'
        );
        setOverview(undefined);
      }
    } finally {
      if (turn === epoch.current) {
        setPending(false);
        running.current = false;
      }
    }
  }
  useEffect(() => {
    const turn = ++epoch.current;
    running.current = false;
    setConfirm(undefined);
    setAccount(undefined);
    setRights(emptyRights);
    setTarget('desktop');
    setPending(false);
    setOpen(false);
    if (supported && !started)
      queueMicrotask(() => {
        if (turn === epoch.current) {
          started = true;
          void request({ action: 'startup' });
        }
      });
    return () => {
      epoch.current++;
    };
  }, [workspaceId, app.token, supported]);
  if (!supported) return null;
  function close() {
    if (pending) return;
    setOpen(false);
    setConfirm(undefined);
    setAccount(undefined);
    setTarget('desktop');
    setRights(emptyRights);
    setSkills(false);
  }
  function select(mode: Target) {
    setTarget(mode);
    setRights(emptyRights);
    setProblem('');
    setNotice('');
    setAccount(undefined);
  }
  async function checkAccount() {
    if (!app.token || !workspaceId || running.current) return;
    const turn = epoch.current;
    running.current = true;
    setPending(true);
    setProblem('');
    setAccount(undefined);
    try {
      const access = parseAccess(
        await invoke<unknown>('headless_access', { workspaceId, checkKeychain: true })
      );
      if (turn === epoch.current) setAccount(access);
    } catch {
      if (turn === epoch.current) setProblem('无法核对账号授权，请先在账号权限面板确认登录和访问范围。');
    } finally {
      if (turn === epoch.current) {
        running.current = false;
        setPending(false);
      }
    }
  }
  function permission(name: keyof Rights, label: string, disabled = false) {
    return (
      <label>
        <input
          type="checkbox"
          checked={rights[name]}
          disabled={!ready || disabled}
          onChange={(event) => setRights(rightsAfterChange(rights, name, event.target.checked, target))}
        />
        {label}
      </label>
    );
  }
  const scopeReady =
    ready && (target !== 'account' || !!(account?.enabled && account.generation && workspaceId));
  const accountRights = account?.enabled
    ? [
        '工程清单',
        account.edit && '工程读写',
        account.import && '素材导入',
        account.desktop && '唤起桌面',
        account.processing && '转写和试剪',
        account.script && '字幕正文',
        account.preview && '取回预览',
        account.output && '导出成片',
      ]
        .filter(Boolean)
        .join('、')
    : '';
  function connect(clients: ClientId[]) {
    if (!scopeReady || !clients.length || !overview) return;
    let scope: Scope;
    if (target === 'account') {
      if (!account?.generation || !workspaceId) return;
      scope = { mode: target, workspaceId, generation: account.generation };
    } else if (target === 'desktop') {
      scope = {
        mode: target,
        edit: rights.edit,
        script: rights.script,
        history: rights.history,
        import: rights.import,
        output: rights.output,
      };
    } else {
      scope = {
        mode: target,
        edit: rights.edit,
        processing: rights.processing,
        output: rights.output,
        import: rights.import,
        script: rights.script,
        preview: rights.preview,
      };
    }
    const granted =
      target === 'account'
        ? accountRights
        : [
            rights.edit ? '工程读写' : target === 'local' ? '仅工程清单' : '只读当前工程',
            rights.script && '字幕正文',
            rights.history && '历史核对',
            rights.import && '导入素材',
            rights.processing && '转写和试剪',
            rights.preview && '取回预览',
            rights.output && '导出成片',
          ]
            .filter(Boolean)
            .join('、');
    const automatic = overview.automatic ?? true;
    setConfirm({
      title: '连接',
      detail:
        clients.map((id) => clientNames[id]).join('、') +
        ' 将通过 lycheecut 访问「' +
        titles[target] +
        '」，范围为' +
        granted +
        '。' +
        (target === 'local' ? '每个客户端使用独立目录，有效期 8 小时。' : '') +
        (automatic ? '以后发现新客户端时只注册，等待你授权。' : '') +
        (skills ? '同时安装三份剪辑技能。' : '') +
        '更换范围会使原连接失效。',
      request: { action: 'connect', clients, scope, automatic, skills },
    });
  }
  const hasManaged = overview?.clients.some((c) => c.managed);
  const title = overview?.automatic === null ? '发现本机 Agent' : 'Agent 连接';
  return (
    <>
      <Button
        size="sm"
        data-cursor-origin="mcp"
        variant={app.mcpActivity ? 'primary' : 'ghost'}
        label="Agent 连接"
        title="管理本机 Agent 连接与权限"
        onClick={() => {
          setOpen(true);
          if (!pending) void request({ action: 'scan' });
        }}
      />
      {open && (
        <FormDialog
          title={title}
          subtitle="一个 lycheecut 服务，每个客户端单独授权"
          className="agent-dialog"
          size={confirm ? 'compact' : 'normal'}
          height={confirm ? 'content' : 'viewport'}
          trackChanges={false}
          viewKey={confirm?.title ?? 'list'}
          onClose={close}
          closeDisabled={pending}
          feedback={problem}
          actions={
            confirm ? (
              <>
                <Button label="取消" disabled={pending} onClick={() => setConfirm(undefined)} />
                <Button
                  variant={confirm.request.action.startsWith('disconnect') ? 'destructive' : 'primary'}
                  label={'确认' + confirm.title}
                  disabled={pending || (confirm.request.action === 'connect' && !scopeReady)}
                  onClick={() => {
                    if (!running.current) {
                      setConfirm(undefined);
                      void request(confirm.request);
                    }
                  }}
                />
              </>
            ) : (
              <>
                <Button label="刷新" disabled={pending} onClick={() => void request({ action: 'scan' })} />
                <Button label="关闭" disabled={pending} onClick={close} />
                {overview?.automatic === null && overview.enabled && candidates.length > 0 && (
                  <Button
                    label="仅注册，暂不授权"
                    disabled={pending}
                    onClick={() =>
                      setConfirm({
                        title: '开启自动注册',
                        detail:
                          '为已发现和以后新安装的客户端注册 lycheecut。你可以稍后逐一授权，注册本身不开放工程访问。',
                        request: { action: 'automatic', enabled: true },
                      })
                    }
                  />
                )}
                {candidates.length > 0 && (
                  <Button
                    variant="primary"
                    label="一键连接已安装客户端"
                    disabled={!scopeReady}
                    onClick={() => connect(candidates)}
                  />
                )}
              </>
            )
          }
        >
          {confirm ? (
            <div className="agent-confirm">
              <strong>{confirm.title}</strong>
              <p>{confirm.detail}</p>
            </div>
          ) : (
            <div className="agent-body">
              {pending && <p role="status">正在核对本机配置…</p>}
              {notice && <p role="status">{notice}</p>}
              {overview && (
                <>
                  {!overview.enabled && <p role="status">安装设置中已关闭 MCP。仍可断开已管理的连接。</p>}
                  <div className="agent-heading">
                    <strong>访问范围</strong>
                    <span>只在你确认后生效</span>
                  </div>
                  <div className="agent-modes" role="group" aria-label="工作区类型">
                    {(['desktop', 'account', 'local'] as const)
                      .filter((mode) => mode === 'desktop' || isMac)
                      .map((mode) => (
                        <Button
                          size="sm"
                          variant={target === mode ? 'primary' : 'secondary'}
                          key={mode}
                          disabled={!ready}
                          aria-pressed={target === mode}
                          label={titles[mode]}
                          onClick={() => select(mode)}
                        />
                      ))}
                  </div>
                  {target === 'desktop' ? (
                    <>
                      <p>访问编辑器中当前打开的工程。默认只读，打开其他工程后连接会跟随切换。</p>
                      <div className="agent-options">
                        {permission('edit', '工程读写', !overview.canEdit)}
                        {permission('script', '字幕正文', !overview.canScript || !rights.edit)}
                        {permission('history', '历史核对', !overview.canHistory)}
                        {permission('import', '导入素材', !rights.edit)}
                        {permission('output', '导出成片', !rights.edit)}
                      </div>
                    </>
                  ) : target === 'local' ? (
                    <>
                      <p>
                        无需登录。首次连接创建独立工作区，再次授权复用原目录。授权 8
                        小时后到期，默认只读工程清单。
                      </p>
                      <div className="agent-options">
                        {permission('edit', '工程读写')}
                        {permission('import', '导入素材', !rights.edit)}
                        {permission('processing', '转写和试剪', !rights.edit)}
                        {permission('script', '字幕正文', !rights.processing)}
                        {permission('preview', '取回预览', !rights.processing)}
                        {permission('output', '导出成片', !rights.processing)}
                      </div>
                    </>
                  ) : (
                    <>
                      {app.token ? (
                        <>
                          <Button
                            size="sm"
                            disabled={!ready}
                            label="核对账号授权"
                            onClick={() => void checkAccount()}
                          />
                          <p>
                            {accountRights
                              ? '当前授权包括' + accountRights + '。'
                              : '在下方「账号权限与其他客户端」中设置无界面权限，再核对账号授权。'}
                          </p>
                        </>
                      ) : (
                        <p>账号工作区需要登录。无需登录时可选择独立本机工作区。</p>
                      )}
                    </>
                  )}
                  <div className="agent-heading">
                    <strong>本机客户端</strong>
                    <span>切换范围后按「更新」生效</span>
                  </div>
                  {!overview.clients.some((row) => row.state !== 'missing') && (
                    <p>没有发现已安装的客户端。安装后刷新，或使用下方手动连接。</p>
                  )}
                  <div className="agent-list">
                    {overview.clients.map((row) => {
                      const name = clientNames[row.id];
                      const replace = row.state === 'connected' || row.state === 'expired';
                      const connectable = replace || row.state === 'registered' || row.state === 'available';
                      return (
                        <div key={row.id} className="agent-item">
                          <div>
                            <strong>{name}</strong>
                            <p>
                              {states[row.state]}
                              {row.target ? ' · ' + titles[row.target] : ''}
                              {row.permissions ? ' · ' + row.permissions : ''}
                              {row.expires
                                ? ' · ' + new Date(row.expires * 1000).toLocaleString('zh-CN') + ' 到期'
                                : ''}
                            </p>
                            {row.state === 'conflict' && <p>保留现有配置，请先在客户端核对。</p>}
                            {row.target === 'local' && row.localRoot && (
                              <p className="agent-path">
                                素材放入 input，成片位于 output。目录为 {row.localRoot}
                              </p>
                            )}
                          </div>
                          {connectable && (
                            <Button
                              size="sm"
                              disabled={!scopeReady}
                              aria-label={(replace ? '更新 ' : '连接 ') + name}
                              label={replace ? '更新' : '连接'}
                              onClick={() => connect([row.id])}
                            />
                          )}
                          {row.managed && (
                            <Button
                              size="sm"
                              disabled={pending}
                              aria-label={'断开 ' + name}
                              label="断开"
                              onClick={() =>
                                setConfirm({
                                  title: '断开',
                                  detail:
                                    '停止 ' +
                                    name +
                                    ' 的访问并移除荔剪管理的配置。此客户端不会被自动重新注册。',
                                  request: { action: 'disconnect', clients: [row.id] },
                                })
                              }
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="agent-options">
                    <label>
                      <input
                        type="checkbox"
                        checked={overview.automatic ?? true}
                        disabled={pending || !overview.enabled}
                        onChange={(event) => {
                          const enabled = event.target.checked;
                          setConfirm({
                            title: enabled ? '开启自动注册' : '关闭自动注册',
                            detail: enabled
                              ? '启动时为新发现的客户端添加 lycheecut，不开放工程访问。'
                              : '保留已连接的客户端，停止自动注册新客户端。',
                            request: { action: 'automatic', enabled },
                          });
                        }}
                      />
                      启动时自动注册新客户端
                    </label>
                    {overview.skills !== 'managed' && (
                      <label>
                        <input
                          type="checkbox"
                          checked={skills}
                          disabled={!ready}
                          onChange={(event) => setSkills(event.target.checked)}
                        />
                        连接时安装剪辑技能
                      </label>
                    )}
                  </div>
                  <p>
                    仅管理荔剪写入的用户配置。新客户端需单独授权。
                    {overview.skills === 'managed'
                      ? '剪辑技能已安装。'
                      : overview.skills === 'existing'
                        ? '已存在的技能会保留。'
                        : ''}
                  </p>
                  {(hasManaged || overview.skills === 'managed') && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      label="断开全部并移除托管技能"
                      onClick={() =>
                        setConfirm({
                          title: '断开全部',
                          detail: '关闭自动注册，撤销各客户端的访问并移除荔剪安装且未被改动的技能。',
                          request: { action: 'disconnectAll' },
                        })
                      }
                    />
                  )}
                </>
              )}
              {(isMac || children) && (
                <details className="agent-manual">
                  <summary>账号权限与其他客户端</summary>
                  <p>为账号工作区设置授权，或为未列出的客户端手动接入旧版配置。</p>
                  <div className="agent-modes">
                    {isMac && <HeadlessAccess app={app} blocked={blocked || pending} />}
                    {children}
                  </div>
                </details>
              )}
            </div>
          )}
        </FormDialog>
      )}
    </>
  );
}
