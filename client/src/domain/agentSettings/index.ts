export type AgentSettings = {
  remote_edit_enabled?: boolean;
  stepped_schedules_enabled?: boolean;
  enabled: boolean;
  base_url: string;
  app_id: string;
  configured: boolean;
  integration_secret_configured: boolean;
  paid_generation_enabled: boolean;
  spending_paused?: boolean;
};

export function parseAgentSettings(value: unknown): AgentSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('AI 对话连接配置格式无效，请重新读取。');
  const enabled = Reflect.get(value, 'enabled'), base_url = Reflect.get(value, 'base_url'), app_id = Reflect.get(value, 'app_id');
  const configured = Reflect.get(value, 'configured');
  const integration = Reflect.get(value, 'integration_secret_configured');
  const paid = Reflect.get(value, 'paid_generation_enabled');
  const paused = Reflect.get(value, 'spending_paused');
  const stepped = Reflect.get(value, 'stepped_schedules_enabled');
  const remote = Reflect.get(value, 'remote_edit_enabled');
  if (stepped !== undefined && typeof stepped !== 'boolean') throw Error('分步调度状态无效，请重新读取。');
  if (remote !== undefined && typeof remote !== 'boolean') throw Error('手机共享状态无效，请重新读取。');
  if (paused !== undefined && typeof paused !== 'boolean') throw Error('新增消费状态无效，请重新读取。');
  if (typeof integration !== 'boolean' || typeof paid !== 'boolean' || 'integration_secret' in value || 'integration_cipher' in value || 'integration_secret_cipher' in value) throw new Error('AI 工具配置格式无效，请重新读取。');
  if (typeof enabled !== 'boolean' || typeof base_url !== 'string' || base_url.length > 500 || app_id !== 'likeai-talk' || typeof configured !== 'boolean' || 'signing_secret' in value || 'secret_cipher' in value)
    throw new Error('AI 对话连接配置格式无效，请重新读取。');
  if (base_url) {
    const address = new URL(base_url);
    if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password || address.search || address.hash) throw new Error('AI 对话服务地址无效，请重新配置。');
  }
  return { enabled, base_url, app_id, configured, integration_secret_configured: integration, paid_generation_enabled: paid, spending_paused: paused, stepped_schedules_enabled: stepped, remote_edit_enabled: remote };
}
