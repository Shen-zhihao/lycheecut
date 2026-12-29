// 隔离验证内嵌代理的请求范围、密钥处理、模型选择和混合账单。所有 HTTP 请求仅到本机模拟服务。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import {
  costText,
  usageSummary,
  usageRows,
  readProvider,
  readModels,
  selectAvailable,
} from '../src/domain/modelConnection/index.ts';
const script = readFileSync(new URL('../src-tauri/src/llm/gateway.mjs', import.meta.url), 'utf8');
const key = randomUUID();
async function run(t, handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = Buffer.concat(chunks).toString('utf8');
    handler(req, res, body ? JSON.parse(body) : null);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return async (mode = 'models', extra = {}) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 8000,
    });
    let result = '',
      errors = '';
    child.stdout.on('data', (chunk) => (result += chunk));
    child.stderr.on('data', (chunk) => (errors += chunk));
    child.stdin.end(
      JSON.stringify({
        baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions',
        apiKey: key,
        model: 'test',
        messages: [{ role: 'user', content: 'private transcript' }],
        mode,
        ...extra,
      })
    );
    const [code] = await once(child, 'close');
    assert.equal(code, 0);
    assert.equal(errors, '');
    assert.ok(!result.includes(key));
    return JSON.parse(result);
  };
}

test('读取模型不带文稿，去重，排除停用、非文本和危险回显，兼容两类目录', async (t) => {
  let count = 0;
  const request = await run(t, (req, res, body) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/v1/models');
    assert.equal(body, null);
    assert.equal(req.headers.authorization, 'Bearer ' + key);
    const rows = [
      { id: 'speech-to-text' },
      { id: 'chat-beta' },
      { id: 'chat-beta' },
      { id: 'whisper-1' },
      { id: 'text-embedding-3-small' },
      { id: 'gpt-image-1' },
      { id: 'a', active: false },
      { id: 'b', type: 'image' },
      { id: key },
      { id: 'chat-new', type: 'chat' },
    ];
    res.end(JSON.stringify(count++ ? rows : { data: rows }));
  });
  for (let i = 0; i < 2; i++) assert.deepEqual((await request()).models, ['chat-beta', 'chat-new']);
});

test('密钥、权限、余额和限流错误不泄露服务原文，且不重试', async (t) => {
  const codes = [401, 403, 402, 429, 503];
  let count = 0;
  const request = await run(t, (_, res) => {
    res.writeHead(codes[count++]);
    res.end(key);
  });
  for (const reason of ['unauthorized', 'forbidden', 'balance', 'limited', 'service'])
    assert.deepEqual(await request(), { error: reason });
  assert.equal(count, 5);
});

test('不跟随重定向，损坏目录与无可用模型明确失败', async (t) => {
  let count = 0;
  const request = await run(t, (_, res) => {
    if (!count++) res.writeHead(302, { location: '/another-service' });
    res.end(['', 'invalid', JSON.stringify({ data: [] })][count - 1]);
  });
  for (const error of ['network', 'malformed', 'empty']) assert.deepEqual(await request(), { error });
  assert.equal(count, 3);
});

test('独立测试对话不含工程上下文，正式剪辑长回复完整，计量字段仅透传白名单', async (t) => {
  let count = 0;
  const request = await run(t, (req, res, body) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(body.model, 'test');
    if (!count++) {
      assert.equal(body.max_tokens, 64);
      assert.ok(!JSON.stringify(body).includes('private'));
      assert.equal(body.messages.length, 1);
    } else assert.equal(body.messages[0].content, 'private transcript');
    res.end(
      JSON.stringify({
        choices: [{ message: { content: 'x'.repeat(200000) } }],
        usage: {
          cost: 0,
          secret: key,
          prompt_tokens: 500,
          completion_tokens: 20,
          prompt_tokens_details: { cached_tokens: 40 },
        },
      })
    );
  });
  assert.equal((await request('probe')).content, 'OK');
  const result = await request('chat');
  assert.equal(result.content.length, 200000);
  assert.deepEqual(result.usage, { prompt_tokens: 500, completion_tokens: 20, cached_tokens: 40, cost: 0 });
});

test('选择恢复上次模型、首选模型或可用文本模型，拒绝无效连接数据', () => {
  const list = readModels(['other', 'qwen-chat', 'preferred', 'qwen-chat']);
  assert.equal(selectAvailable(list, ['preferred'], 'other'), 'other');
  assert.equal(selectAvailable(list, ['preferred'], 'removed'), 'preferred');
  assert.equal(selectAvailable(list, ['not-listed']), 'qwen-chat');
  for (const bad of [null, [], ['abc', 1], ['  ']]) assert.throws(() => readModels(bad));
  assert.throws(() => readProvider({ enabled: true }));
});
test('零费用、未知费用和不同币种独立汇总，失败也保留已返回的消耗', () => {
  const row = {
    timestamp: 1,
    providerId: 'a',
    model: 'b',
    input: 1,
    output: 2,
    total: 3,
    cached: null,
    succeeded: true,
    probe: false,
    estimated: false,
    currency: 'USD',
    cost: 0,
  };
  const rows = usageRows([
    row,
    { ...row, currency: 'CNY', cost: 0.04, estimated: true },
    { ...row, total: null, cost: null, currency: null, succeeded: false },
    { ...row, cost: 0.001, probe: true },
  ]);
  const summary = usageSummary(rows);
  assert.deepEqual(
    [summary.requests, summary.total, summary.failed, summary.unknown, summary.unmetered, summary.estimated],
    [4, 9, 1, 1, 1, 1]
  );
  assert.equal(summary.amounts.get('USD'), 0.001);
  assert.equal(summary.amounts.get('CNY'), 0.04);
  assert.equal(costText(row), '回传 $0.00');
  assert.equal(costText(rows[2]), '费用未知');
  for (const bad of [{ cost: -1 }, { input: '100' }, { estimated: 'yes' }, { currency: '???' }])
    assert.throws(() => usageRows([{ ...row, ...bad }]));
});
