// 选择文件和拖入文件共用桌面端的素材导入命令。拖入只传文件内容，不传本机路径。
import { invoke, type LocalAsset } from '@/native';

export async function importLibraryMedia(file?: File): Promise<LocalAsset | null> {
  const slot = 'library';
  if (!file) return invoke<LocalAsset | null>('choose_media', { slot });
  const bridge = window.__TAURI__;
  if (!bridge) throw Error('请在桌面端导入本地素材。');
  const dropId = await invoke<number>('begin_media_drop', { name: file.name, size: file.size });
  try {
    const chunkSize = 1024 * 1024;
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const bytes = await file.slice(offset, offset + chunkSize).arrayBuffer();
      await bridge.core.invoke<void>('write_media_drop', bytes, { headers: { 'x-drop-id': String(dropId) } });
    }
    return await invoke<LocalAsset | null>('choose_media', { slot, dropId });
  } catch (error) {
    await invoke('cancel_media_drop', { dropId });
    if (error instanceof DOMException) throw Error('文件读取中断，请检查原文件后重新拖入。');
    throw error;
  }
}
