// 用本机 Codex 客户端和真实 stdio 构建验证工具发现与未批准时的拒绝，无需登录或调用模型。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const args = process.argv.slice(2);
const headless = args.length === 2 && args[1] === '--headless';
const both = args.length === 2 && args[1] === '--both';
if (process.platform !== 'darwin' || (args.length !== 1 && !headless && !both))
  throw Error('请在 Mac 上传入当前构建的 lycheecut 可执行文件，可选 --headless 或 --both。');
const modes = both ? [false, true] : [headless];
const services = await Promise.all(
  modes.map(async (background) => {
    const catalog = background ? '../contracts/mcp/headless/v1/tools.json' : '../contracts/mcp/v1/tools.json';
    const expected = JSON.parse(await readFile(new URL(catalog, import.meta.url), 'utf8'))
      .map((tool) => tool.name)
      .sort();
    return { background, server: background ? 'lycheecut-headless' : 'lycheecut', expected };
  })
);
const directory = await mkdtemp(join(tmpdir(), 'lycheecut-codex-mcp-'));
const binary = join(directory, 'lycheecut');
const temp = join(directory, 'tmp');
try {
  await mkdir(temp);
  // 固定配对以可执行文件路径隔离，避免测试进程匹配到用户正在使用的桌面窗口。
  await copyFile(resolve(args[0]), binary, constants.COPYFILE_FICLONE);
  await chmod(binary, 0o700);
  await writeFile(
    join(directory, 'config.toml'),
    [
      'model_provider = "offline_probe"',
      'model = "fixture"',
      'web_search = "disabled"',
      '[model_providers.offline_probe]',
      'name = "Offline QA"',
      'base_url = "http://127.0.0.1:9/v1"',
      '[analytics]',
      'enabled = false',
      ...services.flatMap(({ server, background }) => [
        '[mcp_servers.' + server + ']',
        'command = ' + JSON.stringify(binary),
        'args = ' + JSON.stringify(['--stdio', background ? '--headless' : '--pair']),
        '',
        '[mcp_servers.' + server + '.env]',
        'HOME = ' + JSON.stringify(directory),
        'CODEX_HOME = ' + JSON.stringify(directory),
        'TMPDIR = ' + JSON.stringify(temp),
        '',
      ]),
    ].join(String.fromCharCode(10))
  );
  const child = spawn('codex', ['app-server'], {
    cwd: directory,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      CODEX_HOME: directory,
      TMPDIR: temp,
      CODEX_API_URL: 'http://127.0.0.1:9',
      RUST_LOG: 'error',
    },
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  const rpc = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const send = (request) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...request }) + String.fromCharCode(10));
  let sequence = 0;
  try {
    await once(child, 'spawn');
    const request = (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++sequence;
        const finish = (error, result) => {
          clearTimeout(timeout);
          child.off('close', disconnected);
          rpc.off('line', read);
          if (error) reject(error);
          else resolve(result);
        };
        const disconnected = () => finish(Error('Codex 客户端已结束 · ' + method));
        const read = (line) => {
          let response;
          try {
            response = JSON.parse(line);
          } catch (error) {
            finish(error);
            return;
          }
          if (response.id === id)
            finish(response.error && Error(method + ' · ' + response.error.message), response.result);
        };
        const timeout = setTimeout(() => finish(Error('Codex 请求超时 · ' + method)), 35000);
        rpc.on('line', read);
        child.once('close', disconnected);
        send({ id, method, params });
      });
    await request('initialize', {
      clientInfo: { name: 'lycheecut-qa', version: '1.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
    const { thread } = await request('thread/start', {
      cwd: directory,
      ephemeral: true,
      model: 'fixture',
      modelProvider: 'offline_probe',
    });
    for (const { background, server, expected } of services) {
      const inventory = await request('mcpServerStatus/list', { serverName: server });
      const found = inventory.data.find((item) => item.name === server);
      assert.deepEqual(Object.keys(found?.tools ?? {}).sort(), expected);
      assert.equal(expected.includes('open_in_desktop'), background);
      const call = (tool) =>
        request('mcpServer/tool/call', { threadId: thread.id, server, tool, arguments: {} });
      const status = (await call('get_connection_status')).structuredContent;
      assert.equal(status.status, 'unavailable');
      // 受信 Codex 在空 HOME 下会先遇到工作区缺失。未受信宿主不能当作正常的空工作区通过。
      if (background)
        assert.ok(
          ['workspace_unavailable', 'grant_missing', 'permission_denied'].includes(status.reason),
          '请确认使用本机官方签名的 Codex，未授权状态为 ' + status.reason
        );
      const blocked = await call(background ? 'list_projects' : 'get_edit_context');
      assert.equal(blocked.isError, true);
      const denial = JSON.parse(blocked.content[0].text);
      assert.equal(
        denial.code,
        background && status.reason === 'workspace_unavailable'
          ? 'workspace_unavailable'
          : 'permission_denied'
      );
      if (background && status.reason === 'grant_missing') assert.equal(denial.reason, 'grant_missing');
      console.log(server + ' 已发现 ' + expected.length + ' 项工具，未授权访问被拒绝。');
    }
  } finally {
    rpc.close();
    child.stdin.end();
    const timeout = setTimeout(() => child.kill(), 5000);
    await closed;
    clearTimeout(timeout);
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
