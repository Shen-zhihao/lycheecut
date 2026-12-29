// 只连接内存模拟桥，不读系统登录状态和真实授权。
import assert from 'node:assert/strict';
import test from 'node:test';
import { accessSession, configuration, parseAccess } from './index.ts';

const command = '/Applications/Synthetic Editor.app/Contents/MacOS/editor';
const none = { status: 'not_granted' };
function status(changes = {}) {
  return {
    command,
    enabled: true,
    edit: true,
    import: false,
    desktop: false,
    processing: false,
    preview: false,
    script: false,
    output: false,
    directories: { source: none, output: none },
    ...changes,
  };
}
function bridge(initial = status()) {
  let value = initial;
  const calls = [];
  const states = [];
  const session = accessSession(
    'workspace',
    async (args) => {
      calls.push(args);
      return typeof value === 'function' ? value(args) : value;
    },
    (state) => states.push(state)
  );
  return {
    calls,
    states,
    session,
    set: (next) => {
      value = next;
    },
  };
}

test('不自动读写，显式检查不含授权参数，复制配置只有独立命令和两个参数', async () => {
  const { session, calls, states } = bridge();
  assert.equal(calls.length, 0);
  await session.run();
  assert.deepEqual(calls, [{ workspaceId: 'workspace', checkKeychain: true }]);
  const config = JSON.parse(configuration(states.at(-1).access.command));
  assert.deepEqual(config, {
    mcpServers: { 'lycheecut-headless': { command, args: ['--stdio', '--headless'] } },
  });
});

test('通用连接只在显式签发时返回凭据，配置通过 env 传递，复查和撤销不返回密钥', async () => {
  const generation = crypto.randomUUID();
  const token = crypto.randomUUID();
  const initial = status({ generation, agentEnabled: false });
  const issued = status({ generation: crypto.randomUUID(), agentEnabled: true });
  const { session, states, set, calls } = bridge(initial);
  await session.run();
  set((args) => (args.checkKeychain ? initial : { ...issued, agentToken: token }));
  await session.run('issueAgent');
  assert.deepEqual(calls.at(-1), {
    workspaceId: 'workspace',
    enabled: true,
    agentEnabled: true,
    expectedGeneration: generation,
  });
  const result = states.at(-1);
  assert.equal(result.agentToken, token);
  assert.equal(JSON.stringify(result.access).includes(token), false);
  assert.deepEqual(JSON.parse(configuration(command, token)).mcpServers['lycheecut-headless'], {
    command,
    args: ['--stdio', '--headless'],
    env: { LYCHEECUT_MCP_TOKEN: token },
  });
  set(issued);
  await session.run();
  assert.equal(states.at(-1).agentToken, undefined);
  assert.equal(states.at(-1).access.agentEnabled, true);
  set((args) =>
    args.checkKeychain ? issued : status({ generation: crypto.randomUUID(), agentEnabled: false })
  );
  await session.run('stopAgent');
  assert.equal(calls.at(-1).agentEnabled, false);
  assert.equal(states.at(-1).access.agentEnabled, false);
  assert.equal(states.at(-1).agentToken, undefined);
});

test('授权代次变更不签发，缺少有效凭据时不展示成功配置', async () => {
  const initial = status({ generation: crypto.randomUUID(), agentEnabled: false });
  const { session, set, states, calls } = bridge(initial);
  await session.run();
  const refreshed = { ...initial, generation: crypto.randomUUID() };
  set(refreshed);
  await session.run('issueAgent');
  assert.equal(calls.length, 2);
  assert.equal(
    calls.some((call) => 'enabled' in call),
    false
  );
  set((args) => (args.checkKeychain ? refreshed : { ...initial, agentEnabled: true, agentToken: 'invalid' }));
  await session.run('issueAgent');
  assert.ok(states.at(-1).error);
  assert.equal(states.at(-1).agentToken, undefined);
  assert.throws(() => configuration(command, ''));
});

test('通用授权回执必须保留已确认的范围和新的授权代次', async () => {
  const initial = status({ generation: crypto.randomUUID(), agentEnabled: true });
  for (const invalid of [
    { agentEnabled: false, generation: null },
    { agentEnabled: false, generation: crypto.randomUUID(), edit: false },
  ]) {
    const { session, states, set } = bridge(initial);
    await session.run();
    set((args) => (args.checkKeychain ? initial : status(invalid)));
    await session.run('stopAgent');
    assert.ok(states.at(-1).error);
    assert.equal(states.at(-1).agentToken, undefined);
  }
});

test('拒绝授权层级越界、无效命令、非绝对目录，兼容不可用或旧版目录', () => {
  for (const value of [
    null,
    {},
    status({ command: 'editor' }),
    status({ command: '/tmp/a\nb' }),
    status({ enabled: false }),
    status({ edit: false, desktop: true }),
    status({ preview: true }),
    status({ script: 'true' }),
    status({
      import: true,
      directories: { source: { status: 'available', path: 'relative' }, output: none },
    }),
  ])
    assert.throws(() => parseAccess(value));
  for (const state of ['legacy', 'unavailable']) {
    const value = parseAccess(
      status({ import: true, directories: { source: { status: state }, output: none } })
    );
    assert.deepEqual(value.directories.source, { status: state });
  }
});

test('清单、升级、降级、停止素材目录与撤销是不同的请求', async () => {
  const list = status({ edit: false });
  const disabled = status({ enabled: false, edit: false, directories: null });
  const imported = status({
    import: true,
    directories: { source: { status: 'available', path: '/Synthetic/Media' }, output: none },
  });
  for (const [initial, action, parameters, after] of [
    [disabled, 'list', { enabled: true, edit: false }, list],
    [list, 'edit', { enabled: true, edit: true }, status()],
    [imported, 'stopSource', { enabled: true, edit: true }, status()],
    [imported, 'list', { enabled: true, edit: false }, list],
    [imported, 'revoke', { enabled: false }, disabled],
  ]) {
    const { session, calls, set, states } = bridge(initial);
    await session.run();
    set((args) => (args.enabled === undefined ? initial : after));
    await session.run(action);
    assert.deepEqual(
      calls.filter((call) => call.enabled !== undefined),
      [{ workspaceId: 'workspace', ...parameters }]
    );
    assert.equal(states.at(-1).access.enabled, after.enabled);
  }
});

test('媒体权限和桌面唤起不重写素材目录，处理被关闭时不允许授权下级', async () => {
  for (const action of [
    'desktop',
    'processing',
    'script',
    'preview',
    'output',
    'stopDesktop',
    'stopScript',
    'stopPreview',
    'stopProcessing',
    'stopOutput',
  ]) {
    const access = status({
      processing: action !== 'processing',
      desktop: action === 'stopDesktop',
      script: action === 'stopScript',
      preview: action === 'stopPreview',
      output: action === 'stopOutput',
      directories: { source: none, output: action === 'stopOutput' ? { status: 'unavailable' } : none },
    });
    const { session, calls } = bridge(access);
    await session.run();
    await session.run(action);
    assert.deepEqual(calls.at(-1), { workspaceId: 'workspace', enabled: true, mediaPermission: action });
  }
  const { session, calls } = bridge();
  await session.run();
  for (const action of ['script', 'preview', 'output', 'stopSource']) await session.run(action);
  assert.equal(calls.length, 1);
});

test('目录选择取消保持原状，连点只请求一次，关闭后晚到的读取不会触发后续写入', async () => {
  const { session, calls, states, set } = bridge();
  await session.run();
  set((args) => (args.chooseSource ? null : status()));
  await Promise.all([session.run('source'), session.run('source')]);
  assert.deepEqual(
    calls.filter((call) => call.chooseSource),
    [{ workspaceId: 'workspace', enabled: true, edit: true, chooseSource: true }]
  );
  assert.equal(states.at(-1).access.import, false);
  assert.match(states.at(-1).message, /取消/);
  const pending = Promise.withResolvers();
  set(() => pending.promise);
  const work = session.run('desktop');
  session.close();
  const count = states.length;
  pending.resolve(status());
  await work;
  assert.equal(states.length, count);
  assert.equal(
    calls.some((call) => call.mediaPermission === 'desktop'),
    false
  );
});

test('核对发现范围已变时只刷新，不沿用旧确认；写入失败不重放、不报成功', async () => {
  const { session, calls, states, set } = bridge();
  await session.run();
  const updated = status({ processing: true });
  set(updated);
  await session.run('desktop');
  assert.equal(
    calls.some((call) => call.enabled),
    false
  );
  assert.equal(states.at(-1).access.processing, true);
  set((args) => {
    if (args.enabled) throw Error('unsafe upstream detail');
    return updated;
  });
  await session.run('desktop');
  assert.equal(calls.filter((call) => call.enabled).length, 1);
  assert.equal(states.at(-1).access, undefined);
  assert.doesNotMatch(states.at(-1).error, /unsafe/);
});

test('授权回执与请求不符时不宣称已生效，关闭后忽略目录选择的晚到结果', async () => {
  const { session, states, set, calls } = bridge();
  await session.run();
  await session.run('desktop');
  assert.ok(states.at(-1).error);
  assert.equal(states.at(-1).message, undefined);
  await session.run();
  const folder = Promise.withResolvers();
  set((params) => (params.chooseSource ? folder.promise : status()));
  const task = session.run('source');
  await Promise.resolve();
  await Promise.resolve();
  session.close();
  const count = states.length;
  folder.resolve(
    status({
      import: true,
      directories: { source: { status: 'available', path: '/synthetic' }, output: none },
    })
  );
  await task;
  assert.equal(calls.filter((call) => call.chooseSource).length, 1);
  assert.equal(states.length, count);
});
