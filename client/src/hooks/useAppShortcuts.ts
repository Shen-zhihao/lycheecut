// 将应用快捷键绑定到各工作窗口，在触发快捷键的窗口打开操作面板。
import { useEffect, useRef } from 'react';
import { commands, useBindings, type Command } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';

const editingTarget = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="slider"],[role="spinbutton"],[role="listbox"],[role="menu"],[data-editor-shortcuts="off"],[data-app-shortcuts="off"]';
const openLayer = 'dialog:modal,[role="dialog"],[role="alertdialog"],[data-popup-layer]';

export function useAppShortcuts(
  actions: Partial<Record<Command, (windowId?: string) => void>>,
  disabled: boolean,
  surfaces: readonly { id: string; root: HTMLElement }[],
): void {
  const bindings = useBindings();
  const latest = useRef({ actions, disabled });
  latest.current = { actions, disabled };
  useEffect(() => {
    function listen(ownerDocument: Document, windowId?: string) {
      const ownerWindow = ownerDocument.defaultView;
      if (!ownerWindow) return;
      function keydown(event: KeyboardEvent) {
        if (event.defaultPrevented || event.repeat || event.isComposing || latest.current.disabled || ownerDocument.querySelector(openLayer)) return;
        // 移动过的输入框可能仍使用原窗口的 Element 原型。
        const target = event.target;
        if (target && 'closest' in target && typeof target.closest === 'function' && target.closest(editingTarget)) return;
        const command = commands.find(command => command.scope === 'app' && matchesKey(bindings[command.id], event));
        const action = command && latest.current.actions[command.id];
        if (!action) return;
        event.preventDefault();
        event.stopPropagation();
        action(windowId);
      }
      ownerWindow.addEventListener('keydown', keydown);
      return () => ownerWindow.removeEventListener('keydown', keydown);
    }
    const stops = [listen(document), ...surfaces.map(surface => listen(surface.root.ownerDocument, surface.id))];
    return () => stops.forEach(stop => stop?.());
  }, [bindings, surfaces]);
}
