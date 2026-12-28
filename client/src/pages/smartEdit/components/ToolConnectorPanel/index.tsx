// 展示模型和 MCP 连接能力。测试连接由上层原生调用完成，这里不自动访问外部服务。
import { connectorCatalog, connectorStatus, type ConnectorStatus } from '@/domain/toolConnectors';
import type { McpActivity } from '@/domain/editorControl';
import './style.css';

type ProviderState = { id: string; base_url: string; enabled: boolean; has_api_key: boolean };
const labels: Record<ConnectorStatus, string> = { not_configured: '未配置', testing: '测试中', ready: '已连接', failed: '连接失败', disabled: '已停用' };

export default function ToolConnectorPanel({ providers, mcpActivity }: { providers: ProviderState[]; mcpActivity?: McpActivity }) {
  return <section className="tool-connector-panel" aria-label="连接能力">
    <div className="tool-connector-heading"><strong>连接能力</strong><span>只读取状态，不自动启动模型或外部工具</span></div>
    <div className="tool-connector-list">
      {connectorCatalog.map((connector) => {
        const provider = providers.find((item) => item.id === connector.id);
        const status = connector.id === 'mcp-stdio' ? (mcpActivity ? 'ready' : 'not_configured') : provider ? connectorStatus({ id: connector.id, enabled: provider.enabled, apiKey: provider.has_api_key ? 'saved' : '', baseUrl: provider.base_url }) : 'not_configured';
        return <div className="tool-connector-row" key={connector.id}><div><strong>{connector.name}</strong><small>{connector.capabilities.join(' · ')}</small></div><span data-status={status}>{labels[status]}</span></div>;
      })}
    </div>
  </section>;
}
