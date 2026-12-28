import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createDraftRegistry } from '@/lib/draftRegistry';
import { useWorkspaceDocument } from './useWorkspaceDocument';
const Context = createContext<ReturnType<typeof createDraftRegistry> | null>(null);
export function DraftSaveProvider({ children }: {
    children: ReactNode;
}) { const registry = useRef(createDraftRegistry()).current; return <Context value={registry}>{children}</Context>; }
export function useDraftSave(key: string, dirty: boolean, save: () => Promise<unknown>, ownerDocument?: Document) {
    const registry = useContext(Context);
    const workspaceDocument = useWorkspaceDocument();
    const current = useRef({ dirty, save, ownerDocument: ownerDocument ?? workspaceDocument });
    current.current = { dirty, save, ownerDocument: ownerDocument ?? workspaceDocument };
    useEffect(() => registry?.register(key, {
        dirty: () => current.current.dirty,
        save: () => current.current.save(),
        ownerDocument: () => current.current.ownerDocument,
    }), [registry, key]);
    useEffect(() => registry?.touch(), [registry, dirty]);
}
export function useDraftSaves() {
    const registry = useContext(Context);
    if (!registry)
        throw Error('缺少草稿保存上下文');
    useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot);
    return registry;
}
