// 处理编辑器快捷键，保留输入框、弹窗和播放控制器的键盘行为。
import type { KeyboardEvent } from 'react';
import { useBindings, commands } from '@/shortcuts/bindings';
import type { Command } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';

// Focus exclusions follow OpenReel's shortcut service; see shortcuts/LICENSE.OpenReel.txt.
export function useEditorShortcuts(actions: Partial<Record<Command, () => void>>, locked: boolean) {
  const bindings = useBindings();
  return (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || locked || event.currentTarget.ownerDocument.querySelector('[role="dialog"],[role="alertdialog"],[data-popup-layer]')) return;
    const target = event.target as HTMLElement;
    if (target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="slider"],[role="spinbutton"],[role="listbox"],[role="menu"],[data-editor-shortcuts="off"]')) return;
    if (target.closest('button,a[href],[role="tab"]') && [' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const command = commands.find(c => c.scope === 'editor' && matchesKey(bindings[c.id], event));
    if (!command || !actions[command.id]) return; event.preventDefault(); event.stopPropagation();
    if (event.repeat && !['frameBack', 'frameNext'].includes(command.id)) return;
    actions[command.id]?.();
  };
}
