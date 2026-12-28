import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, IconButton } from './primitives';
import { useDraftSave } from '@/hooks/useDraftSave';
import { useWorkspaceDocument, WorkspaceDocumentProvider } from '@/hooks/useWorkspaceDocument';
export type FormDialogProps = {
  title: string;
  subtitle?: string;
  children: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  onClose: () => void;
  onBack?: () => void;
  size?: 'normal' | 'wide' | 'compact' | 'fullscreen';
  height?: 'viewport' | 'content';
  viewKey?: string;
  feedback?: string;
  className?: string;
  role?: 'dialog' | 'alertdialog';
  returnFocus?: HTMLElement | null;
  closeDisabled?: boolean;
  trackChanges?: boolean;
  saveDraft?: () => Promise<unknown>;
  ownerDocument?: Document;
};
const focusable = 'button:not(:disabled),input:not(:disabled):not([hidden]),select:not(:disabled),textarea:not(:disabled),video[controls],audio[controls],a[href],[tabindex="0"]';
const modalStack: HTMLDialogElement[] = [];
function topModal(ownerDocument: Document) {
  return modalStack.filter(dialog => dialog.ownerDocument === ownerDocument && dialog.isConnected && dialog.open && dialog.matches(':modal')).at(-1);
}
export function notificationHost(ownerDocument = document): Element {
  return topModal(ownerDocument)?.querySelector(':scope > [data-ui-notification-host]') || ownerDocument.body;
}
function leaveStack(dialog: HTMLDialogElement) { for (let i = modalStack.length - 1; i >= 0; i--)if (modalStack[i] === dialog) modalStack.splice(i, 1); }
function trapDialogTab(e: React.KeyboardEvent<HTMLDialogElement>, root: HTMLDialogElement | null, initial: HTMLElement | null) {
  if (e.key !== 'Tab' || !root || topModal(root.ownerDocument) !== root)
    return;
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(focusable)).filter(node => node.getClientRects().length > 0 && !node.closest('[inert]'));
  const first = nodes[0], last = nodes.at(-1);
  if (!first) {
    e.preventDefault();
    initial?.focus();
    return;
  }
  const active = root.ownerDocument.activeElement;
  if (e.shiftKey && (active === first || active === initial)) {
    e.preventDefault();
    last?.focus();
  }
  else if (!e.shiftKey && (active === last || active === initial)) {
    e.preventDefault();
    first.focus();
  }
}
export function FormDialog({ title, subtitle, children, actions, tabs, onClose, onBack, size = 'normal', height, viewKey, feedback, className = '', role = 'dialog', returnFocus, closeDisabled = false, trackChanges = true, saveDraft, ownerDocument }: FormDialogProps) {
  const root = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null), body = useRef<HTMLDivElement>(null), close = useRef(onClose), id = useId();
  const workspaceDocument = useWorkspaceDocument();
  const dialogDocument = ownerDocument ?? workspaceDocument;
  const [portalHost] = useState(() => dialogDocument.createElement('div'));
  close.current = onClose;
  const [changed, setChanged] = useState(false);
  // 保存动作由业务显式提供；没有保存回调时只保护输入，绝不代为提交训练/审核。
  useDraftSave('dialog:' + id, trackChanges && changed, async () => {
    if (saveDraft)
      await saveDraft();
    else
      throw Error('此表单尚未提交，请先保存或取消编辑。');
  }, dialogDocument);
  useLayoutEffect(() => {
    const dialog = root.current!;
    const previous = returnFocus || dialogDocument.activeElement as HTMLElement | null;
    dialogDocument.body.appendChild(portalHost);
    if (!dialog.open)
      dialog.showModal();
    modalStack.push(dialog);
    heading.current?.focus({ preventScroll: true });
    return () => {
      leaveStack(dialog); dialog.close(); portalHost.remove(); if (previous?.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, [dialogDocument, portalHost]);
  // 标题可随输入变化；仅真正切换编辑视图时重置正文和焦点。
  useEffect(() => {
    heading.current?.focus({ preventScroll: true }); if (body.current)
      body.current.scrollTop = 0; setChanged(false);
  }, [viewKey]);
  function trap(e: React.KeyboardEvent<HTMLDialogElement>) {
    if (e.key === 'Escape' && !e.defaultPrevented && topModal(e.currentTarget.ownerDocument) === root.current) { e.preventDefault(); e.stopPropagation(); if (!closeDisabled) close.current(); return; }
    trapDialogTab(e, root.current, heading.current);
  }
  return createPortal(<WorkspaceDocumentProvider value={dialogDocument}><dialog ref={root} className={`ui-dialog ${className}`} data-size={size} data-height={height} role={role} aria-modal="true" aria-labelledby={id}
    onChangeCapture={trackChanges ? e => {
      if (!(e.target as HTMLElement).closest('[data-popup-layer]'))
        setChanged(true);
    } : undefined} onClickCapture={trackChanges ? e => {
      const option = (e.target as HTMLElement).closest('[role=option]'); if (option && option.getAttribute('aria-selected') !== 'true')
        setChanged(true);
    } : undefined} onCancel={e => {
    e.preventDefault(); e.stopPropagation(); if (!closeDisabled)
      close.current();
  }} onKeyDown={trap}>
    <header className="ui-dialog-header">{onBack && <IconButton label="返回" icon={<Icon name="back" />} variant="ghost" onClick={onBack} />}<div className="ui-dialog-titles"><h2 id={id} ref={heading} tabIndex={-1}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><IconButton label={`关闭${title}`} disabled={closeDisabled} icon={<Icon name="x" />} variant="ghost" onClick={() => close.current()} /></header>
    {tabs && <div className="ui-dialog-nav">{tabs}</div>}
    {feedback && <div className="ui-dialog-feedback" role="alert">{feedback}</div>}
    <div ref={body} className="ui-dialog-body dialog-body">{children}</div>
    {actions && <footer className="ui-dialog-footer"><div className="ui-dialog-actions">{actions}</div></footer>}
    <div className="ui-portal-host" data-ui-floating-host /><div className="ui-portal-host" data-ui-notification-host />
  </dialog></WorkspaceDocumentProvider>, portalHost);
}
export { HelpTip } from '@/components/HelpTip/index';
type ToastProps = {
  message: string;
  tone?: 'success' | 'error';
  onClose: () => void;
};

export function Toast(props: ToastProps) {
  return <ToastNotice key={JSON.stringify([props.message, props.tone ?? 'success'])} {...props} />;
}

function ToastNotice({ message, tone = 'success', onClose }: ToastProps) {
  const ownerDocument = useWorkspaceDocument();
  const [host, setHost] = useState<Element>(ownerDocument.body);
  const [closing, setClosing] = useState(false);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const timer = window.setTimeout(() => setClosing(true), 3000);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!closing) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => close.current(), reducedMotion ? 0 : 160);
    return () => window.clearTimeout(timer);
  }, [closing]);
  useLayoutEffect(() => {
    const update = () => setHost(notificationHost(ownerDocument));
    update();
    const observer = new MutationObserver(update);
    observer.observe(ownerDocument.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    return () => observer.disconnect();
  }, [ownerDocument]);
  return createPortal(<div className="ui-toast-layer">
    <div className="ui-toast" data-tone={tone} data-closing={closing || undefined} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={tone === 'error' ? 'alert' : 'check'} />
      <span>{message}</span>
      <IconButton label="关闭提示" icon={<Icon name="x" size={16} />} variant="ghost" size="sm"
        disabled={closing} onClick={() => setClosing(true)} />
    </div>
  </div>, host.ownerDocument === ownerDocument ? host : ownerDocument.body);
}
// 全屏切换改变同一个 dialog 的呈现状态，子播放器始终不卸载、不复制。
export function FullscreenSurface({ full, onClose, label, children, className = '' }: {
  full: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const root = useRef<HTMLDialogElement>(null);
  const ownerDocument = useWorkspaceDocument();
  useLayoutEffect(() => {
    const dialog = root.current!, previous = ownerDocument.activeElement as HTMLElement | null; if (dialog.open)
      dialog.close(); if (full) {
        dialog.showModal();
        modalStack.push(dialog);
        dialog.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
      }
    else
      dialog.show(); return () => {
        leaveStack(dialog); dialog.close(); if (full && previous?.isConnected)
          previous.focus({ preventScroll: true });
      };
  }, [full, ownerDocument]);
  return <dialog ref={root} className={`ui-fullscreen-surface ${className}`} data-full={full} role={full ? 'dialog' : 'group'} aria-modal={full || undefined} aria-label={label} onCancel={e => { e.preventDefault(); e.stopPropagation(); if (full) onClose(); else { const owner = topModal(e.currentTarget.ownerDocument); if (owner && owner !== root.current) owner.dispatchEvent(new Event('cancel', { cancelable: true })); } }} onKeyDown={e => {
    if (full && e.key === 'Escape' && !e.defaultPrevented && topModal(e.currentTarget.ownerDocument) === root.current) { e.preventDefault(); e.stopPropagation(); onClose(); return; } if (full)
      trapDialogTab(e, root.current, null);
  }}>{children}<div className="ui-portal-host" data-ui-floating-host /><div className="ui-portal-host" data-ui-notification-host /></dialog>;
}
