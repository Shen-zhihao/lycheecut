// Mac 无界面授权只通过用户明确选择的操作修改，读取与目录选择均以原生回执为准。
export type Directory =
  { status: 'available'; path: string } | { status: 'not_granted' | 'legacy' | 'unavailable' };

export type Permission =
  | 'list'
  | 'edit'
  | 'source'
  | 'stopSource'
  | 'revoke'
  | 'desktop'
  | 'stopDesktop'
  | 'processing'
  | 'stopProcessing'
  | 'script'
  | 'stopScript'
  | 'preview'
  | 'stopPreview'
  | 'output'
  | 'stopOutput';

export interface AccessStatus {
  access?: ReturnType<typeof parseAccess>;
  pending?: 'reading' | 'writing';
  error?: string;
  message?: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function absolute(value: unknown): value is string {
  return typeof value === 'string' && /^\/[^\0\r\n]+$/.test(value);
}

function directory(value: unknown, granted: boolean): Directory {
  if (record(value)) {
    if (!granted && value.status === 'not_granted') return { status: 'not_granted' };
    if (granted && value.status === 'available' && absolute(value.path))
      return { status: 'available', path: value.path };
    if (granted && (value.status === 'legacy' || value.status === 'unavailable'))
      return { status: value.status };
  }
  throw Error('无法核对目录授权。');
}

export function parseAccess(value: unknown) {
  if (!record(value)) throw Error('无法核对本机授权。');
  const { enabled, edit, command, desktop, processing, script, preview, output, directories } = value;
  const source = value.import;
  if (
    !absolute(command) ||
    typeof enabled !== 'boolean' ||
    typeof edit !== 'boolean' ||
    typeof desktop !== 'boolean' ||
    typeof processing !== 'boolean' ||
    typeof script !== 'boolean' ||
    typeof preview !== 'boolean' ||
    typeof output !== 'boolean' ||
    typeof source !== 'boolean' ||
    (!enabled && (edit || directories !== null)) ||
    (!edit && (source || desktop || processing)) ||
    (!processing && (script || preview || output)) ||
    (enabled && !record(directories))
  )
    throw Error('本机授权状态不完整。');
  return {
    command,
    enabled,
    edit,
    desktop,
    processing,
    script,
    preview,
    output,
    import: source,
    directories: record(directories)
      ? { source: directory(directories.source, source), output: directory(directories.output, output) }
      : undefined,
  };
}

export function configuration(command: string) {
  return JSON.stringify(
    {
      mcpServers: { 'lycheecut-headless': { command, args: ['--stdio', '--headless'] } },
    },
    null,
    2
  );
}

function parameters(action: Permission, state: AccessStatus) {
  const grant = state.access;
  if (action === 'revoke' && (grant?.enabled || state.error)) return { enabled: false };
  if (!grant) return;
  if (action === 'list' && (!grant.enabled || grant.edit)) return { enabled: true, edit: false };
  if (!grant.enabled) return;
  if (action === 'edit' && !grant.edit) return { enabled: true, edit: true };
  if (!grant.edit) return;
  if (action === 'source') return { enabled: true, edit: true, chooseSource: true };
  if (action === 'stopSource' && grant.import) return { enabled: true, edit: true };
  const available: Permission[] = [
    grant.desktop ? 'stopDesktop' : 'desktop',
    grant.processing ? 'stopProcessing' : 'processing',
  ];
  if (grant.processing) {
    available.push(
      grant.script ? 'stopScript' : 'script',
      grant.preview ? 'stopPreview' : 'preview',
      'output'
    );
    if (grant.output) available.push('stopOutput');
  }
  if (available.includes(action)) return { enabled: true, mediaPermission: action };
}

export function accessSession(
  workspaceId: string,
  request: (args: Record<string, unknown>) => Promise<unknown>,
  notify: (status: AccessStatus) => void
) {
  let closed = false;
  let state: AccessStatus = {};
  function update(next: AccessStatus) {
    if (closed) return;
    state = next;
    notify(next);
  }
  async function run(action?: Permission) {
    if (closed || state.pending || !workspaceId) return;
    const params = action && parameters(action, state);
    if (action && !params) return;
    const previous = state.access;
    try {
      // 确认期间可能有其他窗口变更授权。遇到变化时只展示新状态，绝不沿用旧确认。
      if (action !== 'revoke') {
        update({ pending: 'reading', access: previous });
        const access = parseAccess(await request({ workspaceId, checkKeychain: true }));
        if (closed) return;
        if (!action) return update({ access });
        if (JSON.stringify(access) !== JSON.stringify(previous))
          return update({ access, message: '授权范围已变化，请核对后重新选择。' });
      }
      if (!params || !action || closed) return;
      update({ pending: 'writing', access: previous });
      const result = await request({ workspaceId, ...params });
      if (closed) return;
      if (result === null && (action === 'source' || action === 'output'))
        return update({ access: previous, message: '已取消选择，授权未更改。' });
      const access = parseAccess(result);
      const matched: Record<Permission, boolean> = {
        list: access.enabled && !access.edit,
        edit: access.edit,
        source: access.import,
        stopSource: access.edit && !access.import,
        desktop: access.desktop,
        stopDesktop: access.edit && !access.desktop,
        processing: access.processing,
        stopProcessing: access.edit && !access.processing,
        script: access.script,
        stopScript: access.processing && !access.script,
        preview: access.preview,
        stopPreview: access.processing && !access.preview,
        output: access.output,
        stopOutput: access.processing && !access.output,
        revoke: !access.enabled,
      };
      if (!matched[action]) throw Error('授权变更未获确认。');
      update({
        access,
        message: access.enabled
          ? '已更新授权。请在无界面连接中重新检查状态并加载工程。'
          : '无界面授权已撤销。',
      });
    } catch {
      update({
        error:
          state.pending === 'writing'
            ? '未能确认本次变更。请先重新检查授权，勿重复提交。'
            : '未能核对本机授权。请确认登录仍有效，并检查系统访问提示后重试。',
      });
    }
  }
  return {
    run,
    close: () => {
      closed = true;
    },
  };
}
