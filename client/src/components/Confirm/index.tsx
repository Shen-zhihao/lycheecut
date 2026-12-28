import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { safeMessage } from '@/api';
import { Button, FormDialog } from '@/components/ui';
import {
  focusedWorkspaceDocument, isWorkspaceDocumentOpen, observeWorkspaceDocuments, useWorkspaceDocumentScope,
} from '@/hooks/useWorkspaceDocument';

type Confirm = (message: string, ownerDocument?: Document, signal?: AbortSignal) => Promise<boolean>;
type SaveExit = (message: string, save: () => Promise<void>, ownerDocument?: Document, action?: '切换工作区') => Promise<boolean>;

const ConfirmContext = createContext<{ confirm: Confirm; exit: SaveExit; }>({
  confirm: async () => false,
  exit: async () => false,
});

export function useConfirm(): Confirm {
  const { confirm } = useContext(ConfirmContext);
  const scope = useWorkspaceDocumentScope();
  return useCallback((message, ownerDocument, signal) => confirm(message, ownerDocument ?? scope, signal), [confirm, scope]);
}

export function useSaveExitConfirm(): SaveExit {
  const { exit } = useContext(ConfirmContext);
  const scope = useWorkspaceDocumentScope();
  return useCallback((message, save, ownerDocument, action) => exit(message, save, ownerDocument ?? scope, action), [exit, scope]);
}

export default function ConfirmProvider({ children }: { children: ReactNode; }) {
  const [message, setMessage] = useState('');
  const [exit, setExit] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [requestDocument, setRequestDocument] = useState<Document>();
  const resolve = useRef<((accepted: boolean) => void) | null>(null);
  const saveRef = useRef<() => Promise<void>>(async () => { });

  function ask(text: string, ownerDocument?: Document, save?: () => Promise<void>, signal?: AbortSignal) {
    if (signal?.aborted) return Promise.resolve(false);
    resolve.current?.(false);
    setMessage(text);
    setRequestDocument(ownerDocument && isWorkspaceDocumentOpen(ownerDocument) ? ownerDocument : focusedWorkspaceDocument());
    setExit(Boolean(save));
    setError('');
    saveRef.current = save || (async () => { });
    return new Promise<boolean>(done => {
      const settle = (accepted: boolean) => {
        signal?.removeEventListener('abort', abort);
        done(accepted);
      };
      const abort = () => {
        if (resolve.current !== settle) return;
        resolve.current = null;
        setMessage('');
        setError('');
        settle(false);
      };
      resolve.current = settle;
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  function finish(accepted: boolean) {
    if (saving) return;
    resolve.current?.(accepted);
    resolve.current = null;
    setMessage('');
    setError('');
  }

  async function save() {
    if (saving) return;
    const complete = resolve.current;
    setSaving(true);
    setError('');
    try {
      await saveRef.current();
      if (resolve.current === complete) {
        complete?.(true);
        resolve.current = null;
        setMessage('');
      }
    } catch (error) {
      if (resolve.current === complete) setError(safeMessage(error) || '保存失败，修改仍保留');
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => () => resolve.current?.(false), []);
  useEffect(() => {
    if (!requestDocument || requestDocument === document || !message) return;
    const restoreDocument = () => {
      if (!isWorkspaceDocumentOpen(requestDocument)) setRequestDocument(document);
    };
    restoreDocument();
    return observeWorkspaceDocuments(restoreDocument);
  }, [message, requestDocument]);
  return <ConfirmContext value={{ confirm: (text, ownerDocument, signal) => ask(text, ownerDocument, undefined, signal), exit: (text, save, ownerDocument, action) => { setSwitching(action === '切换工作区'); return ask(text, ownerDocument, save); } }}>
    {children}
    {message && <FormDialog title={exit ? switching ? '切换工作区' : '退出应用' : '请确认'}
      className={exit ? 'ui-confirm-dialog ui-exit-dialog' : 'ui-confirm-dialog'}
      size="compact" role="alertdialog" ownerDocument={requestDocument} closeDisabled={saving}
      onClose={() => finish(false)} feedback={error} actions={<>
        <Button label="取消" disabled={saving} onClick={() => finish(false)} />
        <Button label={exit && switching ? '放弃修改并继续' : '确认'} variant={exit ? 'secondary' : 'primary'} disabled={saving} onClick={() => finish(true)} />
        {exit && <Button label={switching ? '保存并继续' : '保存退出'} variant="primary" loading={saving} onClick={() => void save()} />}
      </>}>
      <p className="ui-confirm-message">{message}</p>
    </FormDialog>}
  </ConfirmContext>;
}
