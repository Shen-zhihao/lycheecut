import assert from 'node:assert/strict';
import test from 'node:test';

const { smartEditPanelTabs } = await import('../src/pages/smartEdit/data/panelTabs.ts');

test('智能剪辑左侧仅保留素材、文稿和审片', () => {
  assert.deepEqual(
    smartEditPanelTabs.map((item) => item.value),
    ['media', 'transcript', 'whole']
  );
  assert.equal(
    smartEditPanelTabs.some((item) => item.value === 'ai'),
    false
  );
  assert.equal(
    smartEditPanelTabs.some((item) => item.value === 'assistant'),
    false
  );
});
