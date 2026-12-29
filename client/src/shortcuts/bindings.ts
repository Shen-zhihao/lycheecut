// 管理编辑器快捷键、本机设置和旧绑定的读取兼容。
import { useSyncExternalStore } from 'react';
import { captureKeyCombo, comboIdentity, isMacPlatform, parseCombo, type KeyEvent } from './keyCombo.ts';
export const commands = [
  { id: 'shareWork', label: '获取分享作品', key: 'cmd+shift+k', scope: 'app' },
  { id: 'play', label: '播放 / 暂停', key: 'space', scope: 'editor' },
  { id: 'frameBack', label: '上一帧', key: 'arrowleft', scope: 'editor' },
  { id: 'frameNext', label: '下一帧', key: 'arrowright', scope: 'editor' },
  { id: 'undo', label: '撤销多轨编辑', key: 'cmd+z', scope: 'editor' },
  { id: 'redo', label: '重做多轨编辑', key: 'cmd+shift+z', scope: 'editor' },
  { id: 'split', label: '在播放头分割选中片段', key: 'cmd+b', scope: 'editor' },
  { id: 'remove', label: '移除选中片段', key: 'delete', scope: 'editor' },
  { id: 'save', label: '保存工程', key: 'cmd+s', scope: 'editor' },
  { id: 'open', label: '打开工程', key: 'cmd+o', scope: 'editor' },
  { id: 'new', label: '新建工程', key: 'cmd+n', scope: 'editor' },
  { id: 'fit', label: '时间轴适配', key: 'shift+z', scope: 'editor' },
  { id: 'volumeDown', label: '降低原片音量', key: 'arrowleft', scope: 'controller' },
  { id: 'volumeUp', label: '提高原片音量', key: 'arrowright', scope: 'controller' },
  { id: 'speedUp', label: '提高播放速度', key: 'arrowup', scope: 'controller' },
  { id: 'speedDown', label: '降低播放速度', key: 'arrowdown', scope: 'controller' },
] as const;

type ShortcutCommand = (typeof commands)[number];
export type Command = ShortcutCommand['id'];
export type Bindings = Record<Command, string>;
export const editorCommands = commands.filter((command) => command.scope === 'editor');
export type EditorCommand = (typeof editorCommands)[number]['id'];

const storageKey = 'likeai.shortcuts.v1';
export const defaults = () =>
  Object.fromEntries(commands.map((command) => [command.id, command.key])) as Bindings;

type KeyCombo = NonNullable<ReturnType<typeof parseCombo>>;
function navigationKey({ key, modifiers }: KeyCombo) {
  return (
    ['tab', 'escape', 'contextmenu'].includes(key) ||
    (modifiers.length === 0 && key === 'enter') ||
    (modifiers.includes('shift') && key === 'f10') ||
    (modifiers.includes('cmd') && ['q', 'w'].includes(key)) ||
    (modifiers.includes('alt') && key === 'f4')
  );
}

// 与素材库及时间线工具栏的固定按键保持一致，避免修改后抢占原有操作。
const plainWorkbenchKeys = new Map([
  ['i', '设为入点'],
  ['o', '设为出点'],
  ['m', '添加标记'],
  ['q', '波纹修剪片头'],
  ['w', '波纹修剪片尾'],
]);
function workbenchCommand({ key, modifiers }: KeyCombo) {
  if (modifiers.length === 0) return plainWorkbenchKeys.get(key);
  if (key === 'g' && !modifiers.includes('alt') && (modifiers.includes('cmd') || modifiers.includes('ctrl')))
    return modifiers.includes('shift') ? '解除成组' : '成组';
  if (
    (key === 'arrowleft' || key === 'arrowright') &&
    modifiers.includes('alt') &&
    !modifiers.includes('cmd') &&
    !modifiers.includes('ctrl')
  )
    return '微移片段';
}

function bindingError(command: ShortcutCommand, combo: KeyCombo | undefined) {
  if (!combo) return '快捷键格式无效。';
  if (navigationKey(combo)) return '此快捷键保留给系统或界面导航。';
  if (command.scope === 'app' && !combo.modifiers.some((modifier) => modifier !== 'shift'))
    return '应用通用快捷键须包含 Ctrl/⌘ 或 Alt/Option 修饰键。';
  const workbench = command.scope !== 'controller' && workbenchCommand(combo);
  if (workbench) return '与“' + workbench + '”的固定快捷键冲突，请使用其他按键。';
}

function conflictingCommand(command: ShortcutCommand, bindings: Bindings, mac: boolean) {
  const identity = comboIdentity(bindings[command.id], mac);
  return commands.find(
    (other) =>
      other.id !== command.id &&
      other.scope === command.scope &&
      comboIdentity(bindings[other.id], mac) === identity
  );
}

export function validateBindings(value: Bindings, mac = isMacPlatform(), edited?: EditorCommand) {
  for (const command of commands) {
    const binding = value[command.id];
    const error = bindingError(command, typeof binding === 'string' ? parseCombo(binding, mac) : undefined);
    if (error) throw Error(error);
  }
  // 优先以正在修改的命令为参照，提示已占用该组合的另一条命令。
  const overridden = commands.filter((command) => value[command.id] !== command.key);
  const editedCommand = editorCommands.find((command) => command.id === edited);
  for (const command of editedCommand ? [editedCommand, ...overridden] : overridden) {
    const conflict = conflictingCommand(command, value, mac);
    if (conflict) throw Error('与“' + conflict.label + '”冲突，请使用其他按键。');
  }
  return value;
}

export function recordedCombo(event: KeyEvent, mac = isMacPlatform()) {
  if (event.repeat) return '';
  const combo = captureKeyCombo(event, mac);
  if (!combo) return '';
  const parsed = parseCombo(combo, mac);
  if (parsed && navigationKey(parsed)) throw Error('此快捷键保留给系统或界面导航。');
  return combo;
}

export function restoreBindings(value: unknown, mac = isMacPlatform()): Bindings {
  const restored = defaults();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return restored;
  const saved = value as Record<string, unknown>;
  for (const command of commands) {
    const raw = Object.hasOwn(saved, command.id) ? saved[command.id] : undefined;
    const combo = typeof raw === 'string' ? parseCombo(raw, mac) : undefined;
    if (combo && !bindingError(command, combo)) restored[command.id] = combo.identity;
  }
  // 单条异常只回退受冲突影响的映射。允许合法的对调，回退占用其他默认键时继续消解。
  let recovered: boolean;
  do {
    recovered = false;
    for (const command of commands) {
      if (restored[command.id] === command.key || !conflictingCommand(command, restored, mac)) continue;
      restored[command.id] = command.key;
      recovered = true;
    }
  } while (recovered);
  return restored;
}

function readBindings() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
    return raw ? restoreBindings(JSON.parse(raw)) : defaults();
  } catch {
    return defaults();
  }
}

let current = readBindings();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function bindingsSnapshot() {
  return current;
}

export function saveBindings(value: Bindings, edited?: EditorCommand) {
  validateBindings(value, isMacPlatform(), edited);
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    throw Error('快捷键未能保存，请检查本机存储。');
  }
  current = { ...value };
  listeners.forEach((listener) => listener());
}

export function saveEditorBinding(command: EditorCommand, combo: string) {
  saveBindings({ ...current, [command]: combo }, command);
}

export function resetEditorBindings() {
  const next = { ...current };
  for (const command of editorCommands) next[command.id] = command.key;
  saveBindings(next);
}

export function useBindings() {
  return useSyncExternalStore(subscribe, bindingsSnapshot, bindingsSnapshot);
}
