// 桌面安装偏好只接受完整的布尔开关。读取失败不自动绑定，也不影响独立无界面管理。
export interface McpInstallPreferences {
  mcp_enabled: boolean;
  mcp_edit: boolean;
  mcp_script: boolean;
  mcp_history: boolean;
}

export async function readInstallPreferences(read: () => Promise<unknown>): Promise<McpInstallPreferences> {
  const off = { mcp_enabled: false, mcp_edit: false, mcp_script: false, mcp_history: false };
  let value: unknown;
  try {
    value = await read();
  } catch {
    return off;
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('mcp_enabled' in value) ||
    value.mcp_enabled !== true ||
    !('mcp_edit' in value) ||
    typeof value.mcp_edit !== 'boolean' ||
    !('mcp_script' in value) ||
    typeof value.mcp_script !== 'boolean' ||
    !('mcp_history' in value) ||
    typeof value.mcp_history !== 'boolean'
  )
    return off;
  return {
    mcp_enabled: true,
    mcp_edit: value.mcp_edit,
    mcp_script: value.mcp_edit && value.mcp_script,
    mcp_history: value.mcp_history,
  };
}
