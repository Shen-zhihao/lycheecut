// 时间线快捷键仅在当前可见工作区处理，优先保留用户已绑定的命令。
import { commands, type Bindings } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';

export function timelineShortcut(event: KeyboardEvent, anchor: HTMLElement | null, bindings: Bindings) {
  const key = event.key.toLowerCase();
  const group = key === 'g' && (event.ctrlKey || event.metaKey) && !event.altKey;
  const nudge =
    (key === 'arrowleft' || key === 'arrowright') && event.altKey && !event.metaKey && !event.ctrlKey;
  if (
    !anchor ||
    (!group && !nudge && !['m', 'i', 'o', 'q', 'w'].includes(key)) ||
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    (!group && !nudge && (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey))
  )
    return;
  const editor = anchor.closest('.editor-workbench');
  const { ownerDocument } = anchor;
  const target = event.target as Element | null;
  if (
    !editor ||
    anchor.closest('[hidden],[inert]') ||
    (target !== ownerDocument.body && !editor.contains(target)) ||
    target?.closest?.(
      'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="spinbutton"],[role="slider"]:not(.editor-playhead),[role="listbox"],[role="menu"],[data-editor-shortcuts="off"]'
    ) ||
    ownerDocument.querySelector('dialog[open],[role="dialog"],[role="alertdialog"],[data-popup-layer]') ||
    commands.some((command) => command.scope !== 'controller' && matchesKey(bindings[command.id], event))
  )
    return;
  if (group) return event.shiftKey ? 'ungroup' : 'group';
  if (nudge) return key === 'arrowleft' ? 'nudgeBack' : 'nudgeForward';
  return key;
}
