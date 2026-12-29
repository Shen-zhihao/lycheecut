// 只检查模拟的本机注册回执，不访问任何客户端的真实配置。
import assert from 'node:assert/strict';
import test from 'node:test';
import { readOverview, emptyRights, rightsAfterChange } from './index.ts';

const host = {
  id: 'cursor',
  managed: true,
  state: 'connected',
  scope: { mode: 'desktop', edit: false, script: false, history: false, import: false, output: false },
};
const report = {
  enabled: true,
  automatic: null,
  skills: 'absent',
  preferences: { mcp_edit: false, mcp_script: false, mcp_history: false },
  clients: [host],
};
test('连接只展示已核对的权限，不返回配置凭据', () => {
  const status = readOverview({ ...report, clients: [{ ...host, token: 'unused', command: 'private' }] });
  assert.equal(status.clients[0].permissions, '只读');
  assert.equal(status.automatic, null);
  assert.equal(status.canEdit, false);
  assert.equal(JSON.stringify(status).includes('private'), false);
  for (const invalid of [
    [host, host],
    [{ ...host, id: 'constructor' }],
    [{ ...host, state: 'bad' }],
    [{ ...host, scope: { ...host.scope, script: true } }],
    [{ ...host, scope: { mode: 'local', expires: 20, permissions: ['--admin'] } }],
  ]) {
    assert.throws(() => readOverview({ ...report, clients: invalid }));
  }
});
test('关闭读写或媒体处理会收回关联权限', () => {
  const all = {
    edit: true,
    script: true,
    preview: true,
    history: false,
    processing: true,
    import: true,
    output: true,
  };
  assert.deepEqual(rightsAfterChange(all, 'edit', false, 'local'), emptyRights);
  assert.deepEqual(rightsAfterChange(all, 'processing', false, 'local'), {
    ...emptyRights,
    edit: true,
    import: true,
  });
  assert.deepEqual(
    rightsAfterChange({ ...emptyRights, edit: true, script: true, history: true }, 'edit', false, 'desktop'),
    { ...emptyRights, history: true }
  );
});

test('桌面读写不隐含导入或导出权限，关闭读写会收回文件访问', () => {
  const edit = { ...emptyRights, edit: true };
  assert.deepEqual(rightsAfterChange(edit, 'output', true, 'desktop'), { ...edit, output: true });
  assert.deepEqual(
    rightsAfterChange({ ...edit, import: true, output: true }, 'edit', false, 'desktop'),
    emptyRights
  );
  assert.throws(() =>
    readOverview({ ...report, clients: [{ ...host, scope: { ...host.scope, import: true } }] })
  );
});
