// 只在当前编辑器内处理快捷键，为输入框、弹窗和控件保留原有按键行为。
import type { KeyboardEvent } from 'react';
import { editorCommands, useBindings, type EditorCommand } from '@/shortcuts/bindings';
import { captureKeyCombo, comboIdentity } from '@/shortcuts/keyCombo';

// Focus exclusions follow OpenReel's shortcut service; see shortcuts/LICENSE.OpenReel.txt.
const editingTarget =
  'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[role="combobox"],[role="slider"],[role="spinbutton"],[role="listbox"],[role="menu"],[data-editor-shortcuts="off"]';
const openLayer =
  'dialog[open]:not([role="group"]),[role="dialog"]:not(dialog),[role="alertdialog"]:not(dialog),[data-popup-layer]';
const navigationTarget = 'button,a[href],[role="button"],[role="tab"],[role="separator"]';
const navigationKeys = [' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

export function useEditorShortcuts(actions: Partial<Record<EditorCommand, () => void>>, locked: boolean) {
  const bindings = useBindings();
  return (event: KeyboardEvent) => {
    if (event.defaultPrevented || locked) return;
    const target = event.target as Element;
    if (
      typeof target.closest !== 'function' ||
      !event.currentTarget.contains(target) ||
      target.closest(editingTarget) ||
      (target.closest(navigationTarget) && navigationKeys.includes(event.key)) ||
      event.currentTarget.ownerDocument.querySelector(openLayer)
    )
      return;
    const combo = captureKeyCombo(event);
    if (!combo) return;
    const command = editorCommands.find((command) => comboIdentity(bindings[command.id]) === combo);
    const action = command && actions[command.id];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat && command.id !== 'frameBack' && command.id !== 'frameNext') return;
    action();
  };
}
