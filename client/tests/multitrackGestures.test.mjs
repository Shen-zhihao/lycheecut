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
const { defaults, recordedCombo, restoreBindings, validateBindings } = await import('@/shortcuts/bindings');
const { formatCombo, matchesKey } = await import('@/shortcuts/keyCombo');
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

function keyPress(key, modifiers = {}) {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers };
}

test('主修饰键随平台匹配，macOS 保留独立 Control', () => {
  const command = keyPress('s', { metaKey: true });
  const control = keyPress('s', { ctrlKey: true });
  assert.equal(recordedCombo(command, true), 'cmd+s');
  assert.equal(recordedCombo(control, false), 'cmd+s');
  assert.equal(recordedCombo(control, true), 'ctrl+s');
  assert.equal(matchesKey('cmd+s', control, true), false);
  assert.equal(matchesKey('ctrl+s', control, true), true);
  assert.equal(matchesKey('cmd+s', command, false), false);
  assert.equal(formatCombo('cmd+s', true), '⌘+S');
  assert.equal(formatCombo('cmd+s', false), 'Ctrl+S');
});

test('录入和执行均忽略输入法、死键、AltGr 和长按录入', () => {
  for (const event of [
    keyPress('x', { isComposing: true }),
    keyPress('x', { keyCode: 229 }),
    keyPress('x', { nativeEvent: { keyCode: 229 } }),
    keyPress('x', { ctrlKey: true, altKey: true, getModifierState: (name) => name === 'AltGraph' }),
    keyPress('Process'),
    keyPress('Dead'),
  ]) {
    assert.equal(recordedCombo(event), '');
    assert.equal(matchesKey('x', event), false);
  }
  assert.equal(recordedCombo(keyPress('x', { repeat: true })), '');
  assert.equal(recordedCombo(keyPress('Control', { ctrlKey: true })), '');
});

test('固定素材和时间线按键参与冲突校验，带修饰键的 I/O 可用', () => {
  for (const [key, label] of [
    ['i', /入点/],
    ['O', /出点/],
    ['m', /标记/],
    ['q', /片头/],
    ['w', /片尾/],
    ['meta+g', /成组/],
    ['shift+ctrl+g', /解除成组/],
    ['option+arrowleft', /微移/],
    ['shift+alt+arrowright', /微移/],
  ]) {
    assert.throws(() => validateBindings({ ...defaults(), split: key }, true), label);
  }
  assert.doesNotThrow(() => validateBindings({ ...defaults(), split: 'shift+i' }, true));
  assert.doesNotThrow(() => validateBindings({ ...defaults(), split: 'alt+o' }, false));
});

test('按运行时等价关系检查修饰键顺序、Delete 与 Backspace 以及加号', () => {
  assert.throws(() => validateBindings({ ...defaults(), split: 'Backspace' }), /移除选中片段/);
  assert.throws(() => validateBindings({ ...defaults(), save: 'shift+meta+z' }, true), /重做多轨编辑/);
  assert.throws(() => validateBindings({ ...defaults(), split: 'control+s' }, false), /保存工程/);
  assert.throws(
    () => validateBindings({ ...defaults(), split: '+', undo: 'shift++' }, false, 'split'),
    /撤销多轨编辑/
  );
  assert.equal(recordedCombo(keyPress('+', { shiftKey: true })), '+');
  assert.equal(matchesKey('shift++', keyPress('+')), true);
  assert.equal(formatCombo('ctrl++', false), 'Ctrl++');
});

test('保留界面导航和系统组合，旧业务和四向控制器键值互不遮挡工作台', () => {
  for (const key of ['shift+tab', 'cmd+escape', 'alt+f4', 'ctrl+w', 'shift+f10', 'contextmenu']) {
    assert.throws(() => validateBindings({ ...defaults(), split: key }, false), /保留/);
  }
  assert.doesNotThrow(() => validateBindings({ ...defaults(), split: 'cmd+shift+k' }));
  assert.doesNotThrow(() => validateBindings({ ...defaults(), split: 'arrowup' }));
});

test('恢复本机配置保留有效映射，忽略保留键、坏值和连带冲突', () => {
  const bindings = restoreBindings({
    split: 'I',
    frameNext: 'cmd+b',
    fit: 'shift+bogus',
    save: 17,
    play: 'K',
    frameBack: 'P',
    remove: 'ArrowLeft',
    shareWork: 'cmd+shift+j',
    volumeUp: 'PageUp',
    unknownCommand: 'Q',
  });
  assert.deepEqual(bindings, {
    ...defaults(),
    play: 'k',
    frameBack: 'p',
    remove: 'arrowleft',
    shareWork: 'cmd+shift+j',
    volumeUp: 'pageup',
  });
  assert.deepEqual(restoreBindings({ save: 'cmd+o', open: 'cmd+s' }), {
    ...defaults(),
    save: 'cmd+o',
    open: 'cmd+s',
  });
});
