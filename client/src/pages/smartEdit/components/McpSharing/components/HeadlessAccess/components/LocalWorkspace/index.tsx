// 只生成终端命令。工作区和权限始终由用户在本机终端创建。
import { useState } from 'react';
import { Button } from '@/components/ui';
import { invoke } from '@/native';

const options = [
  ['edit', '工程读写'],
  ['import', '导入素材'],
  ['processing', '转写和试剪'],
  ['script', '字幕正文'],
  ['preview', '取回预览'],
  ['export', '导出成片'],
] as const;
type Permission = (typeof options)[number][0];
const processing = new Set<Permission>(['script', 'preview', 'export']);

export default function LocalWorkspace() {
  const [generic, setGeneric] = useState(true);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [executable, setExecutable] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const flags = options
    .filter(([id]) => permissions.includes(id))
    .map(([id]) => ' --' + id)
    .join('');
  const command = executable + ' --mcp-local grant new' + (generic ? ' --agent' : '') + flags;

  function toggle(permission: Permission, enabled: boolean) {
    setMessage('');
    setPermissions((current) => {
      if (enabled) return [...current, permission];
      if (permission === 'edit') return [];
      return current.filter(
        (item) => item !== permission && (permission !== 'processing' || !processing.has(item))
      );
    });
  }
  async function show() {
    if (pending) return;
    setPending(true);
    try {
      const result = await invoke<unknown>('mcp_config');
      if (
        !result ||
        typeof result !== 'object' ||
        !('command' in result) ||
        typeof result.command !== 'string' ||
        !/^\/[^\0\r\n]+$/.test(result.command)
      )
        throw Error('无效路径');
      setExecutable("'" + result.command.replaceAll("'", "'\\''") + "'");
      setMessage('');
    } catch {
      setMessage('无法获取应用位置，请在主窗口重试。');
    } finally {
      setPending(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setMessage('已复制。请在终端核对目录和权限后再确认。');
    } catch {
      setMessage('请选中上方命令手动复制。');
    }
  }
  return (
    <details className="local-workspace">
      <summary>独立本机工作区 · 无需登录</summary>
      <p>工程与账号空间分开，授权 8 小时后到期。默认只读工程清单。</p>
      <label className="local-agent-option">
        <input
          type="checkbox"
          checked={generic}
          onChange={(event) => {
            setGeneric(event.target.checked);
            setMessage('');
          }}
        />
        生成通用 Agent 配置
      </label>
      <p className="headless-hint">
        {generic
          ? '支持能启动本机 stdio 进程并传递 env 的 MCP 客户端。配置含访问凭据，只交给可信客户端。'
          : '仅允许本机官方签名的 Codex 直接启动，不生成通用凭据。'}
      </p>
      <div className="local-grants" role="group" aria-label="本机工作区权限">
        {options.map(([id, label]) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={permissions.includes(id)}
              disabled={
                (id !== 'edit' && !permissions.includes('edit')) ||
                (processing.has(id) && !permissions.includes('processing'))
              }
              onChange={(event) => toggle(id, event.target.checked)}
            />
            {label}
          </label>
        ))}
      </div>
      {executable && <pre className="mcp-config-preview">{command}</pre>}
      <Button
        size="sm"
        disabled={pending}
        onClick={executable ? copy : show}
        label={executable ? '复制授权命令' : '查看授权命令'}
      />
      {message && <p role="status">{message}</p>}
      <p className="headless-hint">
        在终端运行，核对后输入 GRANT。把返回的 mcpServers 配置复制到客户端。素材放入 input，成片写入 output。
        续期时将 new 换为原工作区编号，重新授权后请更新客户端配置。
      </p>
      {executable && (
        <p className="headless-hint">
          撤销时用同一个程序运行 <code>--mcp-local revoke 工作区编号</code>，工程文件会保留。
        </p>
      )}
    </details>
  );
}
