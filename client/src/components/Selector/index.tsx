import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Field, Icon } from '@/components/ui/primitives';
import { useFloating, useFloatingDismiss } from '@/hooks/useFloating';
import { navigateOptions } from '@/lib/optionNavigation';
import '@/components/ui/controls.css';
import '@/components/ui/layout.css';
import '@/components/ui/structure.css';
export type SelectOption = {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
};
export type SelectorProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  hideLabel?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  placeholder?: string;
  width?: CSSProperties['width'];
  size?: 'sm' | 'md';
  disabled?: boolean;
  error?: string;
  className?: string;
  id?: string;
  title?: string;
  required?: boolean;
};
export function Selector({ label, value, onChange, options, hideLabel = false, searchable = false, searchPlaceholder = '搜索', placeholder = '请选择', width, size = 'md', disabled = false, error, className = '', id: providedId, title, required }: SelectorProps) {
  const generatedId = useId(), id = providedId || generatedId, listId = `${id}-list`, trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [invalid, setInvalid] = useState(false);
  const visible = options.filter(o => (o.label + ' ' + (o.description || '')).toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const chosen = options.find(o => o.value === value), { rect, host } = useFloating(open, trigger, panel, `${query}:${visible.map(o => o.value + o.label + (o.description || '')).join('\0')}`, 'content');
  function close(returnFocus = false) {
    setOpen(false); if (returnFocus)
      trigger.current?.focus({ preventScroll: true });
  }
  function pick(v: string) {
    setInvalid(false); if (v !== value)
      onChange(v); close(true);
  }
  // WebKit 在鼠标按下时会把焦点移回弹窗，导致菜单先于 click 被关闭。
  function keepOptionFocus(event: MouseEvent<HTMLButtonElement>) { if (event.button === 0) event.preventDefault(); }
  useFloatingDismiss(open, trigger, panel, close);
  useLayoutEffect(() => {
    if (open) {
      if (searchable)
        search.current?.focus({ preventScroll: true });
      else
        (panel.current?.querySelector<HTMLButtonElement>('[role=option][aria-selected=true]:not(:disabled)') || panel.current?.querySelector<HTMLButtonElement>('[role=option]:not(:disabled)'))?.focus({ preventScroll: true });
    }
  }, [open, searchable]);
  useEffect(() => {
    if (disabled)
      setOpen(false);
  }, [disabled]);
  return <Field {...{ id, label, hideLabel, width }} error={error || (invalid ? '请选择一个选项' : '')}><button id={id} ref={trigger} type="button" role="combobox" className={`ui-select-trigger ${className}`} title={title} aria-required={required || undefined} data-size={size} aria-expanded={open} aria-controls={listId} aria-haspopup="listbox" aria-invalid={!!error || invalid || undefined} disabled={disabled} onClick={() => { setQuery(''); setOpen(v => !v); }} onKeyDown={e => {
    if (!open && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      setQuery('');
      setOpen(true);
    }
  }}><span>{chosen?.label ?? (value ? value : placeholder)}</span><Icon name="chev" size={16} /></button>
    {required && <input className="ui-sr-only" aria-hidden="true" tabIndex={-1} required disabled={disabled} value={value} onChange={() => { }} onInvalid={e => { e.preventDefault(); setInvalid(true); trigger.current?.focus(); }} />}
    {open && host && createPortal(<div ref={panel} className="ui-select-panel" data-popup-layer style={rect} onKeyDown={e => navigateOptions(e, panel.current)}>{searchable && <div className="ui-select-search"><input ref={search} value={query} onChange={e => setQuery(e.target.value)} placeholder={searchPlaceholder} aria-label={`搜索${label}`} className="ui-input" /></div>}<div id={listId} role="listbox" aria-label={label} className="ui-select-options">{visible.map(o => <button type="button" role="option" key={o.value} aria-selected={o.value === value} disabled={o.disabled} onMouseDown={keepOptionFocus} onClick={() => pick(o.value)}><span className="ui-select-option-copy"><strong>{o.label}</strong>{o.description && <small>{o.description}</small>}</span><span className="ui-select-check" aria-hidden="true">{o.value === value && <Icon name="check" size={16} />}</span></button>)}{!visible.length && <p className="ui-select-empty" role="status">没有匹配的选项</p>}</div></div>, host)}</Field>;
}
