// 仅描述窗口的剪辑控制提示，授权和操作结果仍由各自的会话判定。
export type McpActivity = 'connected' | 'running' | 'confirming' | 'selecting';
export type EditorControl = { mode: 'mcp'; activity: McpActivity };
