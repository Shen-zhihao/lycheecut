import type { KeyboardEvent } from 'react';

export function navigateOptions(e: KeyboardEvent, root: HTMLElement | null) {
  if (e.nativeEvent.isComposing)
    return;
  const input = (e.target as HTMLElement).tagName === 'INPUT';
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) || (input && ['Home', 'End'].includes(e.key)))
    return;
  const items = Array.from(root?.querySelectorAll<HTMLButtonElement>('[role=option]:not(:disabled),[role=menuitem]:not(:disabled)') || []);
  if (!items.length)
    return;
  e.preventDefault();
  e.stopPropagation();
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length]?.focus();
}
