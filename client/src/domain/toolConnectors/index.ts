// 外部工具连接目录。连接状态不等于工程授权，写入仍由 MCP 会话和工程版本校验决定。
export type ConnectorStatus = 'not_configured' | 'testing' | 'ready' | 'failed' | 'disabled';
export type Connector = { id: string; name: string; kind: 'model' | 'tool'; transport: 'openai-compatible' | 'mcp-stdio'; local: boolean; capabilities: string[] };
export type ConnectorConfig = { id: string; enabled: boolean; apiKey: string; baseUrl: string; tested?: boolean | 'failed' };

export const connectorCatalog: readonly Connector[] = [
  { id: 'openai', name: 'OpenAI', kind: 'model', transport: 'openai-compatible', local: false, capabilities: ['text-edit', 'transcript-edit'] },
  { id: 'ollama', name: 'Ollama 本机', kind: 'model', transport: 'openai-compatible', local: true, capabilities: ['text-edit', 'transcript-edit'] },
  { id: 'openrouter', name: 'OpenRouter', kind: 'model', transport: 'openai-compatible', local: false, capabilities: ['text-edit', 'transcript-edit'] },
  { id: 'lmstudio', name: 'LM Studio 本机', kind: 'model', transport: 'openai-compatible', local: true, capabilities: ['text-edit', 'transcript-edit'] },
  { id: 'mcp-stdio', name: '通用 MCP stdio', kind: 'tool', transport: 'mcp-stdio', local: true, capabilities: ['read-project', 'timeline-query'] },
];

export function validateConnector(config: ConnectorConfig) {
  const definition = connectorCatalog.find((item) => item.id === config.id);
  if (!definition) return { valid: false as const, reason: 'unknown_connector' as const };
  if (!config.enabled) return { valid: false as const, reason: 'disabled' as const };
  if (!definition.local && !config.apiKey.trim()) return { valid: false as const, reason: 'missing_api_key' as const };
  if (definition.transport === 'openai-compatible' && !/^https?:\/\//u.test(config.baseUrl)) return { valid: false as const, reason: 'invalid_base_url' as const };
  return { valid: true as const };
}

export function connectorStatus(config: ConnectorConfig): ConnectorStatus {
  if (!config.enabled) return 'disabled';
  const validation = validateConnector(config);
  if (!validation.valid) return validation.reason === 'missing_api_key' || validation.reason === 'invalid_base_url' ? 'not_configured' : 'failed';
  if (config.tested === 'failed') return 'failed';
  if (config.tested === true) return 'ready';
  return 'not_configured';
}
