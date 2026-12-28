import { Children, isValidElement, createContext, useContext, useId, useRef, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Selector, type SelectOption } from '@/components/Selector';
import { navigateOptions } from '@/lib/optionNavigation';
export { Selector } from '@/components/Selector';
export type { SelectorProps, SelectOption } from '@/components/Selector';
type TabItem<T extends string = string> = {
  value: T;
  label: string;
};
export function Tabs<T extends string>({ value, onChange, items, panelId, label = '标签页', size = 'md', disabled = false }: {
  value: T;
  onChange: (v: T) => void;
  items: TabItem<T>[];
  panelId: string;
  label?: string;
  size?: 'sm' | 'md';
  disabled?: boolean;
}) {
  const id = useId(), refs = useRef(new Map<string, HTMLButtonElement>());
  return <div className="ui-tabs" role="tablist" data-size={size} aria-label={label}>{items.map((item, i) => <button ref={el => {
    if (el)
      refs.current.set(item.value, el);
    else
      refs.current.delete(item.value);
  }} id={`${id}-${item.value}`} key={item.value} type="button" role="tab" disabled={disabled} tabIndex={value === item.value ? 0 : -1} aria-selected={value === item.value} aria-controls={panelId} onClick={() => onChange(item.value)} onKeyDown={e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key))
      return; e.preventDefault(); const n = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length; onChange(items[n].value); refs.current.get(items[n].value)?.focus();
  }}>{item.label}</button>)}</div>;
}
type RadioValue = {
  value: string;
  onChange: (value: string) => void;
  name: string;
  disabled: boolean;
};
const RadioContext = createContext<RadioValue | null>(null);
export function RadioGroup({ label, value, onChange, children, hideLabel = false, orientation = 'vertical', disabled = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  hideLabel?: boolean;
  orientation?: 'vertical' | 'horizontal';
  disabled?: boolean;
}) {
  const id = useId();
  return <RadioContext.Provider value={{ value, onChange, name: id, disabled }}><div role="radiogroup" aria-label={label} className="ui-radio-group" data-orientation={orientation}>{!hideLabel && <div className="ui-field-label">{label}</div>}<div className="ui-radio-items">{children}</div></div></RadioContext.Provider>;
}
export function RadioChoice({ value, label, disabled = false, startContent, endContent }: {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  startContent?: ReactNode;
  endContent?: ReactNode;
}) {
  const group = useContext(RadioContext), id = useId();
  if (!group)
    throw new Error('RadioChoice must be inside RadioGroup');
  return <div className="ui-radio-row" data-selected={group.value === value} data-disabled={disabled || group.disabled || undefined}><input id={id} className="ui-radio-input" type="radio" name={group.name} checked={group.value === value} value={value} disabled={disabled || group.disabled} onChange={() => group.onChange(value)} />{startContent}<label htmlFor={id}>{label}</label>{endContent && <div className="ui-radio-end">{endContent}</div>}</div>;
}
// 旧表单的 option 声明保留，但展示、定位和键盘均交给同一个 Selector。
function optionText(node: ReactNode): string {
  return Children.toArray(node).map(child => isValidElement<{
    children?: ReactNode;
  }>(child) ? optionText(child.props.children) : typeof child === 'string' || typeof child === 'number' ? String(child) : '').join('');
}
function readOptions(children: ReactNode, disabled = false): SelectOption[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement<{
      value?: string | number;
      children?: ReactNode;
      disabled?: boolean;
      hidden?: boolean;
    }>(child))
      return [];
    const p = child.props;
    if (child.type === 'option')
      return p.hidden ? [] : [{ value: String(p.value ?? optionText(p.children)), label: optionText(p.children), disabled: disabled || p.disabled }];
    return readOptions(p.children, disabled || Boolean(p.disabled));
  });
}
export type OptionSelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange' | 'multiple' | 'size' | 'ref'> & {
  value?: string | number;
  onChange?: (value: string) => void;
};
export function OptionSelect({ children, value = '', onChange, disabled, id, title, className, name, required, 'aria-label': label }: OptionSelectProps) {
  return <><Selector label={label || ''} hideLabel value={String(value)} options={readOptions(children)} onChange={v => onChange?.(v)} disabled={disabled} id={id} title={title} className={className} required={required} />{name && <input type="hidden" name={name} value={String(value)} disabled={disabled} />}</>;
}
export function OptionList({ label, children, className = '', id, role = 'listbox' }: {
  label: string;
  children: ReactNode;
  className?: string;
  id?: string;
  role?: 'listbox' | 'menu';
}) { return <div id={id} role={role} aria-label={label} className={className} onKeyDown={e => navigateOptions(e, e.currentTarget)}>{children}</div>; }
