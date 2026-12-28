import { useCallback, useEffect, useState } from 'react';
import { invoke, isDesktop } from '@/native';
import { safeMessage } from '@/api';

export interface StorageConfig { schema_version: number; active_root: string; previous_roots: string[] }
type StorageInfo = StorageConfig & { created_workspace?: boolean };
interface StorageProgress { operation: string; completed: number; total: number }
export function useStorage() {
  const [config, setConfig] = useState<StorageInfo | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<StorageProgress | null>(null);
  const [changing, setChanging] = useState(false);
  const refresh = useCallback(async () => {
    if (!isDesktop) return;
    try { setConfig(await invoke<StorageInfo>('storage_info')); setError(''); }
    catch (e) { setError(safeMessage(e)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    let live = true; let stop: (() => void) | undefined;
    void window.__TAURI__?.event.listen<StorageProgress>('storage-progress', event => {
      if (live) setProgress(event.payload);
    }).then(fn => { if (live) stop = fn; else fn(); }).catch(() => {
      if (live) setError('无法订阅文件处理进度，请重新打开应用。');
    });
    return () => { live = false; stop?.(); };
  }, []);
  async function change(root: string, migrate: boolean) {
    setChanging(true); setProgress(null);
    try {
      const result = await invoke<{ config: StorageConfig; retained_files: number }>('change_work_directory', { root, migrate });
      setConfig(result.config); setError(''); return result;
    } finally { setChanging(false); setProgress(null); }
  }
  async function remove(root: string) {
    setChanging(true);
    try { setConfig(await invoke<StorageConfig>('remove_previous_root', { root })); setError(''); }
    finally { setChanging(false); }
  }
  return { config, error, progress, changing, refresh, change, remove };
}
