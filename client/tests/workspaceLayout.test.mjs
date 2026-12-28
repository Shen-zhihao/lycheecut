import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href,
    };
  },
});
const { defaultWorkspaceLayout, focusWorkspacePanel, normalizeWorkspaceLayout, toggleWorkspacePanel } =
  await import('../src/domain/workspaceLayout/index.ts');
hooks.deregister();

test('normalizeWorkspaceLayout repairs malformed state and uses narrow drawer defaults', () => {
  const value = normalizeWorkspaceLayout(
    { panels: { media: { visible: false, width: 12 } }, focus: 'unknown' },
    760
  );
  assert.equal(value.panels.media.visible, false);
  assert.equal(value.panels.properties.visible, false);
  assert.equal(value.focus, null);
  assert.ok(value.panels.media.width >= 240);
});

test('toggleWorkspacePanel changes visibility without dropping width', () => {
  const before = defaultWorkspaceLayout(1180);
  const next = toggleWorkspacePanel(before, 'media');
  assert.equal(next.panels.media.visible, false);
  assert.equal(next.panels.media.width, before.panels.media.width);
  assert.equal(toggleWorkspacePanel(next, 'media').panels.media.visible, true);
});

test('focusWorkspacePanel hides side panels and can restore the full layout', () => {
  const before = defaultWorkspaceLayout(1180);
  const focused = focusWorkspacePanel(before, 'timeline');
  assert.equal(focused.focus, 'timeline');
  assert.equal(focused.panels.media.visible, false);
  assert.equal(focused.panels.properties.visible, false);
  const restored = focusWorkspacePanel(focused, null);
  assert.equal(restored.focus, null);
  assert.equal(restored.panels.media.visible, true);
  assert.equal(restored.panels.properties.visible, true);
});

test('布局从真实浏览器保存的字符串恢复，不接受损坏偏好', () => {
  const saved = toggleWorkspacePanel(defaultWorkspaceLayout(1360), 'properties');
  saved.panels.media.width = 336;
  assert.deepEqual(normalizeWorkspaceLayout(JSON.stringify(saved), 1360), saved);
  assert.deepEqual(normalizeWorkspaceLayout('{', 1360), defaultWorkspaceLayout(1360));
});
