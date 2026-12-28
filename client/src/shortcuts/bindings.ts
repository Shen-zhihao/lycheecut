// 维护应用和编辑器的快捷键默认值、冲突校验与个性化设置。
import { useSyncExternalStore } from 'react';
import { captureKeyCombo, comboIdentity } from './keyCombo.ts';
import type { KeyEvent } from './keyCombo';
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
export type Command = typeof commands[number]['id'];
export type Bindings = Record<Command, string>;
const key = 'likeai.shortcuts.v1';
export const defaults = () => Object.fromEntries(commands.map(c => [c.id, c.key])) as Bindings;
export function validateBindings(value: Bindings) {
  for (const command of commands) {
    const combo = value[command.id]; if (typeof combo !== 'string' || !combo || combo.length > 50) throw Error('快捷键格式无效');
    if (command.scope === 'app' && !combo.toLowerCase().split('+').some(part => ['cmd', 'ctrl', 'meta', 'alt', 'option'].includes(part))) throw Error('应用通用快捷键须包含 Ctrl/⌘ 或 Alt/Option 修饰键。');
  }
  for (const command of commands) {
    const combo = value[command.id];
    const others = commands.filter(c => c.id !== command.id && (c.scope === command.scope || c.scope === 'app' || command.scope === 'app'));
    const clash = others.find(c => comboIdentity(value[c.id]) === comboIdentity(combo));
    if (clash) throw Error(`与“${clash.label}”冲突，请使用其他按键。`);
  }
  return value;
}
export function recordedCombo(event: KeyEvent) {
  if (['Control', 'Meta', 'Shift', 'Alt', 'AltGraph', 'Dead', 'Unidentified'].includes(event.key)) return '';
  const value = captureKeyCombo(event);
  if (['tab', 'escape'].includes(value) || /^(?:cmd\+(?:q|w|tab)|alt\+(?:f4|tab))$/.test(value) || event.key === 'Meta') throw Error('此快捷键保留给系统或界面导航。');
  return value;
}
export function restoreBindings(value: unknown): Bindings {
  const saved = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const restored = Object.fromEntries(commands.map(command => [command.id, Object.hasOwn(saved, command.id) ? saved[command.id] : command.key])) as Bindings;
  for (const id of ['undo', 'redo'] as const) {
    if (Object.hasOwn(saved, id)) continue;
    const free = (combo: string) => !commands.some(command => command.id !== id && command.scope !== 'controller' && typeof restored[command.id] === 'string' && comboIdentity(restored[command.id]) === comboIdentity(combo));
    if (!free(restored[id])) restored[id] = [...'zyxwvutsrqponmlkjihgfedcba'].map(letter => 'cmd+alt+shift+' + letter).find(free)!;
  }
  if (!Object.hasOwn(saved, 'shareWork')) {
    // A new command must not invalidate a user's existing editor/controller keys.
    const candidates = ['cmd+shift+k', ...'abcdefghijklmnopqrstuvwxyz'.split('').map(letter => 'cmd+alt+shift+' + letter)];
    restored.shareWork = candidates.find(combo => !commands.some(command => command.id !== 'shareWork' && typeof restored[command.id] === 'string' && comboIdentity(restored[command.id]) === comboIdentity(combo)))!;
  }
  return validateBindings(restored);
}
function read() { try { const value = typeof localStorage !== 'undefined' && localStorage.getItem(key); return value ? restoreBindings(JSON.parse(value)) : defaults(); } catch { return defaults(); } }
let current = read(); const listeners = new Set<() => void>();
export function saveBindings(value: Bindings) { validateBindings(value); localStorage.setItem(key, JSON.stringify(value)); current = { ...value }; listeners.forEach(fn => fn()); }
export function useBindings() { return useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => current); }
