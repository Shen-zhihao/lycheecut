// 验证后台 MCP 桥接在编辑器关闭后继续响应，并在编辑器重开后自动绑定当前工程。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [binary] = process.argv.slice(2);
if (!binary) throw Error('用法：node scripts/smoke-mcp-rebind.mjs <debug 可执行文件>');

const home = await mkdtemp(join(tmpdir(), 'lycheecut-mcp-rebind-home.'));
const children = new Set();
function startDesktop() {
  const child = spawn(binary, [], {
    env: { ...process.env, HOME: home, TMPDIR: join(home, 'tmp') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  child.once('close', () => children.delete(child));
  return child;
}

const desktop = startDesktop();
const stdio = spawn(binary, ['--stdio', '--pair'], {
  env: { ...process.env, HOME: home, TMPDIR: join(home, 'tmp') },
  stdio: ['pipe', 'pipe', 'pipe'],
});
children.add(stdio);
const lines = createInterface({ input: stdio.stdout, crlfDelay: Infinity });
let nextId = 1;
const pending = new Map();
let stderr = '';
stdio.stderr.on('data', (chunk) => {
  stderr += chunk.toString();
});
lines.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined || !pending.has(message.id)) return;
  const entry = pending.get(message.id);
  pending.delete(message.id);
  clearTimeout(entry.timer);
  if (message.error) entry.reject(Error(message.error.message ?? JSON.stringify(message.error)));
  else entry.resolve(message.result);
});

function request(method, params = {}, timeoutMs = 35_000) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error(`MCP 请求超时：${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    stdio.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

async function call(name, argumentsValue = {}, timeoutMs = 35_000) {
  const result = await request('tools/call', { name, arguments: argumentsValue }, timeoutMs);
  const text = result?.content?.find((item) => item.type === 'text')?.text;
  let data = result?.structuredContent;
  if (typeof text === 'string') {
    try {
      data = JSON.parse(text);
    } catch {
      /* 成功结果可以只有 structuredContent。 */
    }
  }
  return { result, data };
}

async function waitForStatus(expected, stage) {
  const deadline = Date.now() + 30_000;
  let last;
  while (Date.now() < deadline) {
    const status = await call('get_connection_status', { waitMs: 5_000 });
    last = status.data;
    if (last?.status === expected) return last;
    if (expected !== 'approved' || last?.status !== 'unavailable') break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(last?.status, expected, `${stage} ${JSON.stringify(last)}`);
  return last;
}

try {
  const initialized = await request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'lycheecut-mcp-rebind-qa', version: '1.0' },
  });
  assert.equal(initialized?.protocolVersion, '2025-11-25');
  stdio.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  await waitForStatus('approved', '首次绑定');
  const firstContext = await call('get_edit_context');
  assert.notEqual(firstContext.result?.isError, true);

  desktop.kill('SIGTERM');
  await once(desktop, 'close');
  await waitForStatus('unavailable', '编辑器关闭后');
  const staticTools = await request('tools/list');
  assert.ok(Array.isArray(staticTools.tools) && staticTools.tools.length > 0, '编辑器关闭后工具发现不可用');

  startDesktop();
  await waitForStatus('approved', '编辑器重开后');
  const secondContext = await call('get_edit_context');
  assert.notEqual(secondContext.result?.isError, true);
  console.log(
    JSON.stringify({
      status: 'passed',
      editorClose: 'unavailable',
      editorReopen: 'approved',
      tools: staticTools.tools.length,
    })
  );
} catch (error) {
  console.error(JSON.stringify({ status: 'failed', error: String(error), stderr }));
  process.exitCode = 1;
} finally {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(Error('测试结束'));
  }
  pending.clear();
  lines.close();
  stdio.stdin.end();
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  await Promise.all([...children].map((child) => once(child, 'close').catch(() => {})));
  await rm(home, { recursive: true, force: true });
}
