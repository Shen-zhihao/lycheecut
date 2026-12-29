// Adapted from OpenReel Video (MIT), commit 367d7e90b61b5181f9861b852bb8b9d7a7d2954a.
// Copyright (c) 2024-2026 Augustus Otu and Contributors. See LICENSE.OpenReel.txt.

// 录入、冲突校验和执行共用按键语义。cmd 表示当前平台的主修饰键。
type TextInputKey = Partial<Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'getModifierState'>>;
export interface KeyEvent extends TextInputKey {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  nativeEvent?: TextInputKey;
}

const modifierOrder = ['cmd', 'ctrl', 'shift', 'alt'] as const;
type Modifier = (typeof modifierOrder)[number];
interface KeyCombo {
  key: string;
  modifiers: Modifier[];
  identity: string;
}

export function isMacPlatform() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
}

export function isTextInputKey(event: KeyEvent) {
  const native = event.nativeEvent ?? event;
  return (
    native.isComposing ||
    native.keyCode === 229 ||
    native.getModifierState?.('AltGraph') ||
    ['Process', 'Dead', 'Unidentified', 'AltGraph'].includes(event.key)
  );
}

const modifierNames = new Map<string, Modifier>([
  ['cmd', 'cmd'],
  ['command', 'cmd'],
  ['meta', 'cmd'],
  ['ctrl', 'ctrl'],
  ['control', 'ctrl'],
  ['shift', 'shift'],
  ['alt', 'alt'],
  ['option', 'alt'],
]);

export function parseCombo(value: string, mac = isMacPlatform()): KeyCombo | undefined {
  if (!value || value.length > 50) return;
  const text = value === ' ' ? 'space' : value.trim().toLowerCase();
  const plus = text === '+' || text.endsWith('++');
  const parts = text === '+' ? [] : (plus ? text.slice(0, -2) : text).split('+');
  let key = plus ? '+' : parts.pop();
  if (key === 'spacebar') key = 'space';
  if (key === 'esc') key = 'escape';
  if (key === 'backspace') key = 'delete';
  if (
    !key ||
    !(
      /^[a-z0-9!@#$%^&*()_+={}[\]|:;"'<>,./?~\x60\\-]$/.test(key) ||
      /^(space|arrow(left|right|up|down)|insert|delete|home|end|page(up|down)|enter|tab|escape|contextmenu|f([1-9]|1\d|2[0-4]))$/.test(
        key
      )
    )
  )
    return;
  const used = new Set<Modifier>();
  for (const part of parts) {
    const modifier = modifierNames.get(part);
    if (!modifier) return;
    const normalized = !mac && modifier === 'ctrl' ? 'cmd' : modifier;
    if (used.has(normalized)) return;
    used.add(normalized);
  }
  // 已变成符号的 Shift（例如 US 键盘上的 +）与直接输入该符号等价。
  if (key.length === 1 && /[~!@#$%^&*()_+{}|:"<>?]/.test(key)) used.delete('shift');
  const modifiers = modifierOrder.filter((modifier) => used.has(modifier));
  return { key, modifiers, identity: [...modifiers, key].join('+') };
}

const punctuation = new Map([
  ['BracketLeft', '['],
  ['BracketRight', ']'],
  ['Backslash', '\\'],
  ['Equal', '='],
  ['Minus', '-'],
  ['Semicolon', ';'],
  ['Quote', "'"],
  ['Comma', ','],
  ['Period', '.'],
  ['Slash', '/'],
  ['Backquote', '\x60'],
]);

export function captureKeyCombo(event: KeyEvent, mac = isMacPlatform()): string {
  if (isTextInputKey(event) || (!mac && event.metaKey)) return '';
  // macOS 的 Option 可改变 event.key，保留该键的位置，避免记录成替代字符。
  const code = event.code ?? '';
  const optionKey =
    mac &&
    event.altKey &&
    (punctuation.get(code) ?? /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code)?.slice(1).find(Boolean));
  const key = optionKey || (event.key === ' ' ? 'space' : event.key);
  const modifiers: Modifier[] = [];
  if (mac ? event.metaKey : event.ctrlKey) modifiers.push('cmd');
  if (mac && event.ctrlKey) modifiers.push('ctrl');
  if (event.shiftKey) modifiers.push('shift');
  if (event.altKey) modifiers.push('alt');
  return parseCombo([...modifiers, key].join('+'), mac)?.identity ?? '';
}

export function comboIdentity(value: string, mac = isMacPlatform()): string {
  return parseCombo(value, mac)?.identity ?? '';
}

export function matchesKey(value: string, event: KeyEvent, mac = isMacPlatform()) {
  const combo = captureKeyCombo(event, mac);
  return combo !== '' && combo === comboIdentity(value, mac);
}

export function formatCombo(value: string, mac = isMacPlatform()) {
  const combo = parseCombo(value, mac);
  if (!combo) return '—';
  const names: Record<string, string> = {
    cmd: mac ? '⌘' : 'Ctrl',
    ctrl: 'Ctrl',
    shift: 'Shift',
    alt: mac ? 'Option' : 'Alt',
    space: 'Space',
    arrowleft: '←',
    arrowright: '→',
    arrowup: '↑',
    arrowdown: '↓',
    delete: 'Delete',
    pageup: 'Page Up',
    pagedown: 'Page Down',
  };
  return [...combo.modifiers, combo.key].map((part) => names[part] ?? part.toUpperCase()).join('+');
}
