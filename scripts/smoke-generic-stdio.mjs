// 用通用 JSON-RPC stdio 客户端验证 MCP 握手、分页发现和长连接保持，不调用模型。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const [binary, ...flags] = process.argv.slice(2);
if (!binary)
  throw Error(
    '用法：node scripts/smoke-generic-stdio.mjs <可执行文件> [--headless [--local 工作区编号]] [--expect approved|unavailable] [--duration 30]'
  );

const headless = flags.includes('--headless');
const localIndex = flags.indexOf('--local');
const workspaceId = flags[localIndex + 1];
if (
  localIndex !== -1 &&
  (!headless || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(workspaceId))
) {
  throw Error('独立本机模式需要 --headless --local 和有效的工作区编号。');
}
const expectIndex = flags.indexOf('--expect');
const expectedStatus = expectIndex >= 0 ? flags[expectIndex + 1] : 'approved';
const durationIndex = flags.indexOf('--duration');
const durationSeconds = durationIndex >= 0 ? Number(flags[durationIndex + 1]) : 30;
if (
  !['approved', 'unavailable'].includes(expectedStatus) ||
  !Number.isFinite(durationSeconds) ||
  durationSeconds < 0 ||
  durationSeconds > 3600
) {
  throw Error('参数无效。--expect 只能是 approved 或 unavailable，--duration 须为 0 至 3600。');
}

const catalogPath = new URL(
  headless ? '../contracts/mcp/headless/v1/tools.json' : '../contracts/mcp/v1/tools.json',
  import.meta.url
);
const expectedTools = JSON.parse(await readFile(catalogPath, 'utf8'))
  .map((tool) => tool.name)
  .sort();
const args = ['--stdio', headless ? '--headless' : '--pair'];
if (localIndex !== -1) args.push('--local', workspaceId);
const child = spawn(binary, args, {
  stdio: ['pipe', 'pipe', 'pipe'],
});
const closed = once(child, 'close');
const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
const pending = new Map();
let nextId = 1;
let stderr = '';
child.stderr.on('data', (chunk) => {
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
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

async function toolCall(name, argumentsValue = {}) {
  const result = await request('tools/call', { name, arguments: argumentsValue });
  const text = result?.content?.find((item) => item.type === 'text')?.text;
  let data = result?.structuredContent;
  if (typeof text === 'string') {
    try {
      data = JSON.parse(text);
    } catch {
      /* MCP 成功结果可能没有文本镜像。 */
    }
  }
  return { result, data };
}

async function listTools() {
  const names = [];
  let cursor;
  do {
    const page = await request('tools/list', cursor ? { cursor } : {});
    names.push(...(page.tools ?? []).map((tool) => tool.name));
    cursor = page.nextCursor;
  } while (cursor);
  return names.sort();
}

function assertApproved(result, name) {
  assert.equal(result.data?.status, expectedStatus, `${name} 状态为 ${JSON.stringify(result.data)}`);
}

try {
  const initialized = await request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'lycheecut-generic-stdio-qa', version: '1.0' },
  });
  assert.equal(initialized?.protocolVersion, '2025-11-25');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const actualTools = await listTools();
  assert.deepEqual(actualTools, expectedTools, 'MCP 工具分页清单与契约不一致');
  const initial = await toolCall('get_connection_status', headless ? {} : { waitMs: 30_000 });
  assertApproved(initial, '初始连接');

  let snapshotId;
  if (expectedStatus === 'approved') {
    const capabilities = await toolCall('get_capabilities');
    assert.equal(capabilities.data?.contractVersion, headless ? 'headless/v1' : 1);
    if (headless) {
      assert.ok(capabilities.data.actions.includes('list_projects'));
      const projects = await toolCall('list_projects', { limit: 1 });
      assert.ok(Array.isArray(projects.data?.items), '无法读取授权工程清单');
    } else {
      const context = await toolCall('get_edit_context');
      assert.notEqual(context.result?.isError, true);
      snapshotId = context.data?.snapshotId;
      assert.match(snapshotId ?? '', /^[0-9a-f-]{36}$/i);
    }
  } else {
    const blocked = await toolCall(headless ? 'list_projects' : 'get_edit_context');
    assert.equal(blocked.result?.isError, true);
  }

  const until = Date.now() + durationSeconds * 1000;
  let checks = 0;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(2_500, Math.max(1, until - Date.now()))));
    const status = await toolCall('get_connection_status');
    assertApproved(status, `长连接第 ${checks + 1} 次状态`);
    if (expectedStatus === 'approved' && headless) {
      const capabilities = await toolCall('get_capabilities');
      assert.equal(capabilities.data?.contractVersion, 'headless/v1');
    } else if (expectedStatus === 'approved') {
      const context = await toolCall('get_edit_context');
      assert.notEqual(context.result?.isError, true, `长连接第 ${checks + 1} 次上下文读取失败`);
      assert.equal(typeof context.data?.snapshotId, 'string');
      assert.equal(typeof snapshotId, 'string');
    }
    checks += 1;
  }
  console.log(
    JSON.stringify({
      status: 'passed',
      mode: headless ? 'headless' : 'desktop',
      tools: actualTools.length,
      expectedStatus,
      durationSeconds,
      checks,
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
  child.stdin.end();
  const timer = setTimeout(() => child.kill('SIGTERM'), 3_000);
  await closed;
  clearTimeout(timer);
}
