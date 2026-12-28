import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, Icon } from '@/components/ui/primitives';
import { useFloating, useFloatingDismiss } from '@/hooks/useFloating';
import '@/components/ui/controls.css';
import '@/components/ui/layout.css';
import '@/components/ui/structure.css';
import './style.css';

export function HelpTip({ label, children }: { label: string; children: ReactNode; }) {
  const [open, setOpen] = useState(false), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), timer = useRef<number | undefined>(undefined), id = useId();
  function clearClose() { if (timer.current !== undefined) { window.clearTimeout(timer.current); timer.current = undefined; } }
  function show() { clearClose(); setOpen(true); }
  function hide() { clearClose(); setOpen(false); }
  function scheduleClose() {
    clearClose();
    timer.current = window.setTimeout(() => {
      if (document.activeElement !== trigger.current && !trigger.current?.matches(':hover') && !panel.current?.matches(':hover')) setOpen(false);
    }, 120);
  }
  useEffect(() => () => clearClose(), []);
  const { rect, host } = useFloating(open, trigger, panel, children, 300);
  // A tooltip never moves focus, including when Escape dismisses a mouse hover.
  useFloatingDismiss(open, trigger, panel, hide);
  return <>
    <Button ref={trigger} aria-label={label} aria-describedby={open ? id : undefined} variant="ghost" size="sm" className="ui-icon-button ui-help-trigger" icon={<Icon name="help" size={16} />} onPointerEnter={show} onPointerLeave={scheduleClose} onFocus={show} onBlur={scheduleClose} />
    {open && host && createPortal(<div id={id} ref={panel} role="tooltip" className="ui-help-panel" data-popup-layer style={rect} onPointerEnter={show} onPointerLeave={scheduleClose}><strong>{label}</strong><div>{children}</div></div>, host)}
  </>;
}
