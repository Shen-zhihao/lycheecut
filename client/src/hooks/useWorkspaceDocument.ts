import { createContext, useContext } from 'react';

const WorkspaceDocumentContext = createContext<Document | undefined>(undefined);
const workspaceDocuments = new Set<Document>();
const documentChanges = new Set<() => void>();

export const WorkspaceDocumentProvider = WorkspaceDocumentContext.Provider;

export function useWorkspaceDocument(): Document {
  return useContext(WorkspaceDocumentContext) ?? document;
}

export function useWorkspaceDocumentScope(): Document | undefined {
  return useContext(WorkspaceDocumentContext);
}

export function registerWorkspaceDocument(ownerDocument: Document): () => void {
  workspaceDocuments.add(ownerDocument);
  const notify = () => documentChanges.forEach(listener => listener());
  ownerDocument.addEventListener('visibilitychange', notify);
  notify();
  return () => {
    workspaceDocuments.delete(ownerDocument);
    ownerDocument.removeEventListener('visibilitychange', notify);
    notify();
  };
}

export function focusedWorkspaceDocument(): Document {
  return Array.from(workspaceDocuments).find(ownerDocument => ownerDocument.hasFocus()) ?? document;
}

export function isWorkspaceDocumentOpen(ownerDocument: Document): boolean {
  return ownerDocument === document || workspaceDocuments.has(ownerDocument);
}

export function hasVisibleWorkspace(): boolean {
  return !document.hidden || Array.from(workspaceDocuments).some(ownerDocument => !ownerDocument.hidden);
}

export function observeWorkspaceDocuments(listener: () => void): () => void {
  documentChanges.add(listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    documentChanges.delete(listener);
    document.removeEventListener('visibilitychange', listener);
  };
}
