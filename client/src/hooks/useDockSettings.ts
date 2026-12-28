import { useSyncExternalStore } from 'react';
import { readDockSettings, writeDockSettings } from '@/lib/dockSettings';
import type { DockSettings } from '@/lib/dockSettings';

let current = readDockSettings();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 写入失败时抛出，由调用方提示，界面不会先切到未保存的档位。 */
export function updateDockSettings(next: DockSettings) {
  writeDockSettings(localStorage, next);
  current = next;
  listeners.forEach(listener => listener());
}

export function useDockSettings() {
  return useSyncExternalStore(subscribe, () => current);
}
