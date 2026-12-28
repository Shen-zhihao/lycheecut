import assert from 'node:assert/strict';
import test from 'node:test';

import { localAgentAccess, localAgentScope } from '../src/pages/smartEdit/lib/mcpLocalAccess/index.ts';

test('本地 Agent 默认获得当前工程完整直连能力', () => {
  assert.deepEqual(localAgentAccess, {
    automation: true,
    history: true,
    script: true,
  });
  assert.deepEqual(localAgentScope(), { kind: 'all' });
});
