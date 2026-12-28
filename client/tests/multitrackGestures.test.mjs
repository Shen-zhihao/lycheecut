// 用 React 的内存渲染执行真实多轨钩子，不加载桌面桥接、预览服务或用户工程。
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { emptyTimeline } from '../src/domain/timeline/index.ts';

const require = createRequire(import.meta.url);
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const reactPath = require.resolve('react');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'react') return next(reactPath, context);
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL(
        '../src/' + name.slice(2) + (name.startsWith('@/shortcuts/') ? '.ts' : '/index.ts'),
        import.meta.url
      ).href,
    };
  },
});
const { useMultitrack } = await import('../src/pages/smartEdit/hooks/useMultitrack.ts');
const { defaults } = await import('@/shortcuts/bindings');
const { timelineShortcut } =
  await import('@/pages/smartEdit/components/TimelineActions/lib/timelineShortcut');
hooks.deregister();

function gestures(locked = false) {
  const timeline = emptyTimeline();
  timeline.tracks.push({ ...timeline.tracks[1], id: 'closed', locked: true });
  timeline.clips.push({
    id: 'voice',
    start: 0,
    duration: 150,
    in: 0,
    asset: 'main',
    track: 'v1',
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  });
  const writes = [];
  const app = {
    timeline,
    assets: { main: { kind: 'video', has_audio: true, duration: 5 } },
    timeMap: createTimeMap(undefined, 5),
    editorProject: { generation: 1 },
    timelineBook: { activeId: 'main' },
    setTimeline: (next) => writes.push(next),
  };
  let editing;
  function Probe() {
    editing = useMultitrack(app, 30, locked);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  function pointer(x, y, track = 'v1', pointerId = 1) {
    return {
      pointerId,
      button: 0,
      clientX: x,
      clientY: y,
      stopPropagation() {},
      preventDefault() {},
      currentTarget: {
        parentElement: { getBoundingClientRect: () => ({ height: 38 }) },
        setPointerCapture() {},
        ownerDocument: {
          elementFromPoint: () => ({ closest: () => ({ dataset: { track } }) }),
        },
      },
    };
  }
  return { editing, pointer, writes, timeline };
}

test('音量连续拖动只在松手时写入一次，迟到的其他指针不会提前提交', () => {
  const { editing, pointer, writes } = gestures();
  editing.down(pointer(40, 20), 'voice', 'volume', 1);
  editing.move(pointer(40, 24), 1);
  editing.move(pointer(40, 26), 1);
  editing.up(pointer(40, 26, 'v1', 2));
  assert.equal(writes.length, 0);
  editing.up(pointer(40, 26));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].clips[0].volume_db, -6);
  assert.equal(writes[0].clips[0].start, 0);
});

test('取消拖动、锁定目标和普通点击不写工程', () => {
  const { editing, pointer, writes } = gestures();
  editing.down(pointer(10, 10), 'voice', 'right', 1);
  editing.move(pointer(4, 10), 1);
  editing.cancel();
  editing.up(pointer(4, 10));
  editing.down(pointer(20, 20), 'voice', 'move', 1);
  editing.move(pointer(40, 30), 1);
  editing.up(pointer(40, 30, 'closed'));
  editing.down(pointer(10, 10), 'voice', 'move', 1);
  editing.up(pointer(10, 10));
  assert.equal(writes.length, 0);
});

test('候选预览锁定期间不会新增轨道、写片段、改标记或区间', () => {
  const { editing, pointer, writes } = gestures(true);
  editing.patch('voice', { volume_db: 2 });
  editing.addTrack('audio');
  editing.reorder('a1', 1);
  editing.duplicate('voice');
  editing.down(pointer(30, 10), 'voice', 'fade_in', 1);
  editing.up(pointer(50, 10));
  editing.toggle('v1', 'solo');
  editing.mark();
  editing.range('in');
  editing.remove('voice');
  assert.equal(writes.length, 0);
});

test('M、I、O 只在当前工作区生效，避开输入、弹窗、组合键和自定义快捷键', () => {
  const target = { closest: () => null };
  const editor = { contains: (node) => node === target };
  const ownerDocument = { body: target, querySelector: () => null };
  const anchor = { ownerDocument, closest: (selector) => (selector === '.editor-workbench' ? editor : null) };
  const press = (key, event = {}, bindings = defaults()) =>
    timelineShortcut({ target, key, ...event }, anchor, bindings);
  assert.equal(press('Q'), 'q');
  assert.equal(press('w'), 'w');
  assert.equal(press('w', { metaKey: true }), undefined);
  assert.equal(press('g', { ctrlKey: true }), 'group');
  assert.equal(press('G', { metaKey: true, shiftKey: true }), 'ungroup');
  assert.equal(press('ArrowLeft', { altKey: true }), 'nudgeBack');
  assert.equal(press('ArrowRight', { altKey: true, shiftKey: true }), 'nudgeForward');
  assert.equal(press('M'), 'm');
  assert.equal(press('i'), 'i');
  assert.equal(press('o'), 'o');
  for (const field of [
    'repeat',
    'isComposing',
    'defaultPrevented',
    'ctrlKey',
    'metaKey',
    'altKey',
    'shiftKey',
  ])
    assert.equal(press('m', { [field]: true }), undefined);
  assert.equal(press('m', {}, { ...defaults(), split: 'm' }), undefined);
  assert.equal(press('m', { target: { closest: () => null } }), undefined);
  target.closest = (selector) => (selector.includes('input') ? target : null);
  assert.equal(press('i'), undefined);
  target.closest = () => null;
  ownerDocument.querySelector = () => ({});
  assert.equal(press('o'), undefined);
});

test('标记和入出点写入实际播放头源帧，取消空白处的拖动不提交相同值', () => {
  const { editing, pointer, writes } = gestures();
  editing.mark();
  editing.range('in');
  editing.range('out');
  assert.equal(writes[0].markers[0].frame, 30);
  assert.equal(writes[1].inFrame, 30);
  assert.equal(writes[2].outFrame, 31);
  editing.down(pointer(40, 20), 'voice', 'move', 1);
  editing.up(pointer(36, 20));
  assert.equal(writes.length, 3);
});
