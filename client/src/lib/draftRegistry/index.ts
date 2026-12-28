export interface DraftHandle {
  dirty: () => boolean;
  save: () => Promise<unknown>;
  ownerDocument: () => Document;
}
// 仅编排页面已有的保存动作；不得在此注册训练、生成、上传或恢复任务。
export function createDraftRegistry() {
  const entries = new Map<string, DraftHandle>(), listeners = new Set<() => void>();
  let revision = 0;
  const touch = () => {
    revision++; for (const listener of listeners)
      listener();
  };
  return {
    touch, subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }, snapshot: () => revision,
    register(key: string, handle: DraftHandle) {
      entries.set(key, handle); touch(); return () => {
        if (entries.get(key) === handle) {
          entries.delete(key);
          touch();
        }
      };
    },
    hasDirty: (ownerDocument?: Document, exceptKey?: string) => [...entries].some(([key, handle]) =>
      key !== exceptKey && (!ownerDocument || handle.ownerDocument() === ownerDocument) && handle.dirty()),
    async saveAll() {
      for (const handle of [...entries.values()])
        if (handle.dirty())
          await handle.save();
    },
  };
}
