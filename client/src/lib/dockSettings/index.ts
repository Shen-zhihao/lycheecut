// 底部 Dock 偏好：校验、读取并持久化导航栏大小与自动隐藏，供外壳和设置页共用。
export type DockSize = 'small' | 'medium' | 'large';

export interface DockSettings {
  size: DockSize;
  autoHide: boolean;
}

export const dockStorageKey = 'likeai.dock';

export const defaultDockSettings: DockSettings = { size: 'medium', autoHide: true };

/** 设置页单选顺序同时是 Dock 由小到大的档位。 */
export const dockSizeChoices: readonly { value: DockSize; label: string; }[] = [
  { value: 'small', label: '小' },
  { value: 'medium', label: '中' },
  { value: 'large', label: '大' },
];

export function parseDockSettings(raw: unknown): DockSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ...defaultDockSettings };
  const record = raw as Record<string, unknown>;
  const size = dockSizeChoices.find(choice => choice.value === record.size)?.value ?? defaultDockSettings.size;
  const autoHide = typeof record.autoHide === 'boolean' ? record.autoHide : defaultDockSettings.autoHide;
  return { size, autoHide };
}

export function readDockSettings(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): DockSettings {
  if (!storage)
    return { ...defaultDockSettings };
  try {
    const raw = storage.getItem(dockStorageKey);
    return raw ? parseDockSettings(JSON.parse(raw)) : { ...defaultDockSettings };
  }
  catch {
    return { ...defaultDockSettings };
  }
}

export function writeDockSettings(storage: Pick<Storage, 'setItem'>, settings: DockSettings): void {
  storage.setItem(dockStorageKey, JSON.stringify({ size: settings.size, autoHide: settings.autoHide }));
}
