import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { registerHooks } from 'node:module';
const hooks = registerHooks({ resolve(name, context, next) {
  if (!name.startsWith('@/')) return next(name, context);
  return { shortCircuit: true, url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href };
} });
after(() => hooks.deregister());
const { appendConversationTurn, clearConversation, parseCandidateSummary, readConversation } = await import('../src/domain/editConversation/index.ts');

test('readConversation rejects malformed storage and returns an empty conversation', () => {
  assert.deepEqual(readConversation('{broken', 'project-a'), {
    key: 'project-a',
    turns: [],
    candidate: undefined,
  });
});

test('appendConversationTurn keeps the newest 50 turns', () => {
  let state = readConversation(null, 'project-a');
  for (let index = 0; index < 55; index += 1) {
    state = appendConversationTurn(state, {
      id: String(index),
      question: `question-${index}`,
      reply: `reply-${index}`,
      status: 'ready',
      createdAt: index,
    });
  }
  assert.equal(state.turns.length, 50);
  assert.equal(state.turns[0].id, '5');
  assert.equal(state.turns.at(-1).id, '54');
});

test('parseCandidateSummary rejects a stale context id', () => {
  assert.equal(parseCandidateSummary({ kind: 'timeline', contextId: 'old', changes: [] }, 'current'), undefined);
});

test('failed turns remain in the conversation without a candidate', () => {
  const state = appendConversationTurn(readConversation(null, 'project-a'), {
    id: 'failed', question: '剪掉停顿', reply: '服务暂时不可用', status: 'failed', error: '连接失败', createdAt: 1,
  });
  assert.equal(state.turns[0].status, 'failed');
  assert.equal(state.candidate, undefined);
  assert.deepEqual(clearConversation(state), { key: 'project-a', turns: [], candidate: undefined });
});
