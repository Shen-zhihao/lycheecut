// 模拟安装偏好，缺项、类型错误和读取失败都不能取得桌面权限。
import assert from 'node:assert/strict';
import test from 'node:test';
import { readInstallPreferences } from './index.ts';

const off = { mcp_enabled: false, mcp_edit: false, mcp_script: false, mcp_history: false };

test('读取失败、缺项或非布尔值时四项权限全部关闭', async () => {
  for (const read of [
    async () => {
      throw Error('unavailable');
    },
    async () => null,
    async () => ({ mcp_enabled: true }),
    async () => ({ ...off, mcp_enabled: true, mcp_edit: 'false' }),
    async () => ({ ...off, mcp_enabled: 1, mcp_script: true }),
  ])
    assert.deepEqual(await readInstallPreferences(read), off);
});

test('连接总开关和正文的读写前提生效，历史权限不随正文或读写升级', async () => {
  for (const mcp_enabled of [false, true]) {
    for (const mcp_edit of [false, true]) {
      for (const mcp_script of [false, true]) {
        for (const mcp_history of [false, true]) {
          const flags = await readInstallPreferences(async () => ({
            mcp_enabled,
            mcp_edit,
            mcp_script,
            mcp_history,
          }));
          assert.deepEqual(flags, {
            mcp_enabled,
            mcp_edit: mcp_enabled && mcp_edit,
            mcp_script: mcp_enabled && mcp_edit && mcp_script,
            mcp_history: mcp_enabled && mcp_history,
          });
        }
      }
    }
  }
});
