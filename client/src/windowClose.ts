interface CloseEvent {
  preventDefault(): void;
}

interface CloseDependencies {
  getState(): { hasDirty: boolean; mediaOwner: string; localFilesBusy?: boolean };
  confirm(message: string): Promise<boolean>;
  cancel(owner: string): Promise<void>;
  onError(message: string): void;
}

// Tauri awaits this handler, then destroys the window unless closing was prevented.
// Do not call close() again here: that would emit another close request.
export function createCloseHandler(deps: CloseDependencies) {
  let pending = false;
  return async (event: CloseEvent) => {
    if (pending) {
      event.preventDefault();
      return;
    }
    const state = deps.getState();
    if (state.localFilesBusy) {
      event.preventDefault();
      deps.onError('正在保存文件或处理请求，请完成后再关闭窗口。');
      return;
    }
    if (!state.hasDirty && !state.mediaOwner) return;
    pending = true;
    try {
      const accepted = await deps.confirm('退出将放弃未保存的修改，并停止本地预览或导出。确认退出？');
      if (!accepted) {
        event.preventDefault();
        return;
      }
      if (state.mediaOwner) await deps.cancel(state.mediaOwner);
    } catch {
      event.preventDefault();
      deps.onError('本地任务尚未停止，请取消任务后再关闭窗口。');
    } finally {
      pending = false;
    }
  };
}
