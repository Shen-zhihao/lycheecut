// 校验本机客户端清单。配置文件、注册凭据和授权记录都留在原生层。
export const clientNames = {
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  gemini: 'Gemini CLI',
  vscode: 'VS Code',
};
export type ClientId = keyof typeof clientNames;
export const states = {
  available: '可连接',
  registered: '已注册，待授权',
  connected: '已配置',
  expired: '授权已过期',
  missing: '未发现',
  conflict: '已有同名配置',
  invalid: '配置不可用',
};
export type Target = 'desktop' | 'account' | 'local';
export const titles = { desktop: '当前桌面工程', account: '账号工作区', local: '独立本机工作区' };
export type Rights = {
  edit: boolean;
  import: boolean;
  processing: boolean;
  script: boolean;
  preview: boolean;
  output: boolean;
  history: boolean;
};
export const emptyRights: Rights = {
  edit: false,
  import: false,
  processing: false,
  script: false,
  preview: false,
  output: false,
  history: false,
};
export type Scope =
  | { mode: 'desktop'; edit: boolean; script: boolean; history: boolean; import: boolean; output: boolean }
  | { mode: 'account'; workspaceId: string; generation: string }
  | ({ mode: 'local' } & Omit<Rights, 'history'>);
export type ClientRow = {
  id: ClientId;
  state: keyof typeof states;
  managed: boolean;
  target?: Target;
  permissions?: string;
  localRoot?: string;
  expires?: number;
};
export interface Overview {
  clients: ClientRow[];
  enabled: boolean;
  automatic: boolean | null;
  skills: 'managed' | 'existing' | 'absent';
  canEdit: boolean;
  canScript: boolean;
  canHistory: boolean;
}
export type Request =
  | { action: 'startup' | 'scan' | 'disconnectAll' }
  | { action: 'automatic'; enabled: boolean }
  | { action: 'connect'; clients: ClientId[]; scope: Scope; automatic: boolean; skills: boolean }
  | { action: 'disconnect'; clients: ClientId[] };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function key<T extends object>(map: T, value: unknown): value is keyof T & string {
  return typeof value === 'string' && Object.hasOwn(map, value);
}
export function readOverview(value: unknown): Overview {
  const problem = '无法核对客户端状态，请刷新后重试。';
  if (
    !record(value) ||
    !Array.isArray(value.clients) ||
    typeof value.enabled !== 'boolean' ||
    (typeof value.automatic !== 'boolean' && value.automatic !== null) ||
    !record(value.preferences) ||
    typeof value.preferences.mcp_edit !== 'boolean' ||
    typeof value.preferences.mcp_script !== 'boolean' ||
    typeof value.preferences.mcp_history !== 'boolean' ||
    (value.skills !== 'managed' && value.skills !== 'existing' && value.skills !== 'absent')
  )
    throw Error(problem);
  const ids = new Set<ClientId>();
  const clients = value.clients.map((item: unknown): ClientRow => {
    if (
      !record(item) ||
      !key(clientNames, item.id) ||
      ids.has(item.id) ||
      !key(states, item.state) ||
      typeof item.managed !== 'boolean'
    )
      throw Error(problem);
    ids.add(item.id);
    const row: ClientRow = { id: item.id, state: item.state, managed: item.managed };
    if (item.state === 'connected' || item.state === 'expired') {
      if (!item.managed || !record(item.scope) || !key(titles, item.scope.mode)) throw Error(problem);
      row.target = item.scope.mode;
      if (row.target === 'desktop') {
        const { edit, script, history, output, import: source } = item.scope;
        if (
          typeof edit !== 'boolean' ||
          typeof script !== 'boolean' ||
          typeof history !== 'boolean' ||
          typeof source !== 'boolean' ||
          typeof output !== 'boolean' ||
          (!edit && (script || source || output))
        )
          throw Error(problem);
        row.permissions = [
          edit ? '工程读写' : '只读',
          script && '字幕正文',
          history && '历史核对',
          source && '导入素材',
          output && '导出成片',
        ]
          .filter(Boolean)
          .join('、');
      }
      if (row.target === 'account') row.permissions = '连接时复核账号和授权';
      if (item.scope.mode === 'local') {
        const expires = item.scope.expires;
        if (
          typeof expires !== 'number' ||
          !Number.isSafeInteger(expires) ||
          expires <= 0 ||
          expires > 8640000000000
        )
          throw Error(problem);
        row.expires = expires;
        const labels: Record<string, string> = {
          '--edit': '工程读写',
          '--script': '字幕正文',
          '--processing': '转写和试剪',
          '--preview': '取回预览',
          '--import': '导入素材',
          '--export': '导出成片',
        };
        const permissions: unknown = item.scope.permissions;
        if (!Array.isArray(permissions)) throw Error(problem);
        row.permissions =
          permissions
            .map((flag: unknown) => {
              if (typeof flag !== 'string' || !Object.hasOwn(labels, flag)) throw Error(problem);
              return labels[flag];
            })
            .join('、') || '仅工程清单';
      }
    }
    if (item.localRoot !== undefined) {
      if (
        typeof item.localRoot !== 'string' ||
        !item.localRoot.startsWith('/') ||
        /[\0\n\r]/.test(item.localRoot)
      )
        throw Error(problem);
      row.localRoot = item.localRoot;
    }
    return row;
  });
  return {
    clients,
    enabled: value.enabled,
    automatic: value.automatic,
    skills: value.skills,
    canEdit: value.preferences.mcp_edit,
    canScript: value.preferences.mcp_script,
    canHistory: value.preferences.mcp_history,
  };
}

export function rightsAfterChange(
  previous: Rights,
  name: keyof Rights,
  checked: boolean,
  mode: Target
): Rights {
  const next = { ...previous, [name]: checked };
  if (!next.edit) {
    next.processing = false;
    next.import = false;
    next.output = false;
    next.script = false;
  }
  if (!next.processing) {
    next.preview = false;
    if (mode === 'local') {
      next.script = false;
      next.output = false;
    }
  }
  return next;
}
