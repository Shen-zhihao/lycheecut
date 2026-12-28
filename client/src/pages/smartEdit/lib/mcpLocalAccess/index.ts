declare global {
  interface Window {
    __LIKEAI_MCP_MANUAL_TEST__?: boolean;
  }
}

// 本机 Agent 自动接入当前工程，直接操作本机编辑工程。
export const localAgentMode = typeof window === 'undefined' || window.__LIKEAI_MCP_MANUAL_TEST__ !== true;

export const localAgentAccess = {
  automation: true,
  history: true,
  script: true,
} as const;

export function localAgentScope() {
  return { kind: 'all' as const };
}
