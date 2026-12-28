import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
const hooks = registerHooks({ resolve(name, context, next) {
  if (!name.startsWith('@/')) return next(name, context);
  return { shortCircuit: true, url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href };
} });
const { connectorCatalog, connectorStatus, validateConnector } = await import('../src/domain/toolConnectors/index.ts');
hooks.deregister();

test('connector catalog contains model providers and generic MCP', () => {
  assert.ok(connectorCatalog.some((item) => item.id === 'openai'));
  assert.ok(connectorCatalog.some((item) => item.id === 'ollama'));
  assert.ok(connectorCatalog.some((item) => item.id === 'mcp-stdio'));
});

test('local connector can be ready without an API key', () => {
  assert.deepEqual(validateConnector({ id: 'ollama', enabled: true, apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1' }), { valid: true });
  assert.deepEqual(connectorStatus({ id: 'ollama', enabled: true, apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1', tested: false }), 'not_configured');
});

test('cloud connector reports missing key and failed connection never becomes ready', () => {
  assert.deepEqual(validateConnector({ id: 'openai', enabled: true, apiKey: '', baseUrl: 'https://api.openai.com/v1' }), { valid: false, reason: 'missing_api_key' });
  assert.equal(connectorStatus({ id: 'openai', enabled: true, apiKey: 'key', baseUrl: 'https://api.openai.com/v1', tested: 'failed' }), 'failed');
});

test('MCP connector capabilities do not grant project write by themselves', () => {
  const connector = connectorCatalog.find((item) => item.id === 'mcp-stdio');
  assert.ok(connector);
  assert.equal(connector.capabilities.includes('project-write'), false);
  assert.equal(validateConnector({ id: 'mcp-stdio', enabled: true, apiKey: '', baseUrl: '' }).valid, true);
});
