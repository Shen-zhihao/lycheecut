// 任务列表与清空确认共用原生模态窗口，遮罩点击只关闭当前层。
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Icon, IconButton } from '@/components/ui';

type QueueDialogProps = {
  title: string;
  onClose: () => void;
  controls?: ReactNode;
  confirm?: boolean;
  children: ReactNode;
};

export function QueueDialog({ title, onClose, controls, confirm, children }: QueueDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pressedBackdrop = useRef(false);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    element
      .querySelector<HTMLElement>(confirm ? 'footer button' : '[role="tab"][aria-selected="true"]')
      ?.focus();
    return () => element.close();
  }, [confirm]);

  return (
    <dialog
      ref={dialog}
      className="ui-dialog export-queue"
      role={confirm ? 'alertdialog' : 'dialog'}
      aria-modal="true"
      aria-labelledby={titleId}
      data-editor-shortcuts="off"
      data-size={confirm ? 'compact' : 'normal'}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget && event.button === 0;
      }}
      onClick={(event) => {
        if (!pressedBackdrop.current || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose();
      }}
    >
      <header className="ui-dialog-header">
        <div className="ui-dialog-titles">
          <h2 id={titleId}>{title}</h2>
        </div>
        {controls}
        <IconButton
          variant="ghost"
          size="sm"
          label={'关闭' + title}
          icon={<Icon name="x" />}
          onClick={onClose}
        />
      </header>
      {children}
    </dialog>
  );
}
