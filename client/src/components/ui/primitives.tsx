import { forwardRef, useId, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type InputHTMLAttributes, type FormHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { Icon } from './Icon';
export type Size = 'sm' | 'md' | 'lg';
export type Variant = 'primary' | 'secondary' | 'ghost' | 'destructive' | 'bare';
export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
    label?: string;
    variant?: Variant;
    size?: Size;
    icon?: ReactNode;
    loading?: boolean;
    showLoadingLabel?: boolean;
    width?: CSSProperties['width'];
};
// 兼容既有业务的 children；专用卡片/时间轴点击面用 bare，不强套表单尺寸。
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ label, children, variant, size, icon, loading = false, showLoadingLabel = false, width, disabled, className, style, type = 'button', ...props }, ref) {
    const intent = variant || (/\bprimary\b/.test(className || '') ? 'primary' : /\b(danger|destructive)\b/.test(className || '') ? 'destructive' : /\b(ghost|text-button)\b/.test(className || '') ? 'ghost' : className !== undefined && !/\bbutton\b/.test(className) ? 'bare' : 'secondary');
    return <button {...props} ref={ref} type={type} className={`${intent === 'bare' ? 'ui-bare' : 'ui-button'} ${className || ''}`} data-variant={intent} data-size={size || (/\bsmall\b/.test(className || '') ? 'sm' : 'md')} data-show-loading-label={showLoadingLabel || undefined} disabled={disabled || loading} aria-busy={loading || props['aria-busy']} style={{ width, ...style }}>
    {loading ? <><span className="ui-button-label" aria-hidden="true">{icon}{label ?? children}</span><span className="ui-sr-only">{label ?? children}</span><span className="ui-button-wait" aria-hidden="true"><span className="ui-spinner"/>{showLoadingLabel && <span className="ui-button-loading-label">{label ?? children}</span>}</span></> : <>{icon}{label ?? children}</>}
  </button>;
});
export const IconButton = forwardRef<HTMLButtonElement, ButtonProps & {
    label: string;
}>(function IconButton({ label, icon, className = '', ...props }, ref) {
    return <Button {...props} ref={ref} aria-label={label} title={label} className={`ui-icon-button button ${className}`} icon={icon}/>;
});
export function Card({ padding = 'normal', className = '', ...props }: HTMLAttributes<HTMLDivElement> & {
    padding?: 'none' | 'normal';
}) {
    return <div {...props} className={`ui-card ${className}`} data-padding={padding}/>;
}
export function Toolbar({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) { return <div {...props} className={`ui-toolbar ${className}`}/>; }
export function ChoiceRow({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) { return <div {...props} className={`ui-choice-row ${className}`}/>; }
export const Form = forwardRef<HTMLFormElement, FormHTMLAttributes<HTMLFormElement>>(function Form({ className = '', ...props }, ref) { return <form {...props} ref={ref} className={`ui-form ${className}`}/>; });
export function Badge({ label, variant = 'neutral', className = '' }: {
    label: ReactNode;
    variant?: 'neutral' | 'info' | 'success' | 'warning' | 'error';
    className?: string;
}) {
    return <span className={`ui-badge ${className}`} data-variant={variant}>{label}</span>;
}
export type FieldProps = {
    label: string;
    hideLabel?: boolean;
    description?: ReactNode;
    error?: string;
    width?: CSSProperties['width'];
    disabled?: boolean;
};
export function Field({ id, label, hideLabel, description, error, width, children }: FieldProps & {
    id: string;
    children: ReactNode;
}) {
    return <div className="ui-field" style={{ width }}>{label && <label htmlFor={id} className={hideLabel ? 'ui-sr-only' : 'ui-field-label'}>{label}</label>}{description && <div className="ui-field-description" id={`${id}-description`}>{description}</div>}{children}{error && <div className="ui-field-error" role="alert" id={`${id}-error`}>{error}</div>}</div>;
}
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ type = 'text', className = '', ...props }, ref) {
    const kind = ['checkbox', 'radio'].includes(type) ? 'ui-check' : type === 'range' ? 'ui-range' : type === 'file' ? 'ui-file' : 'ui-input';
    return <input {...props} type={type} ref={ref} className={`${kind} ${className}`}/>;
});
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className = '', ...props }, ref) { return <textarea {...props} ref={ref} className={`ui-input ui-textarea ${className}`}/>; });
type TextFieldProps = FieldProps & {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    rows?: number;
    readOnly?: boolean;
    autoFocus?: boolean;
    maxLength?: number;
};
export function TextInput({ label, value, onChange, hideLabel, description, error, width, disabled, ...props }: TextFieldProps) {
    const id = useId();
    return <Field {...{ id, label, hideLabel, description, error, width }}><Input {...props} id={id} value={value} onChange={e => onChange(e.target.value)} disabled={disabled} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : description ? `${id}-description` : undefined}/></Field>;
}
export function TextArea({ label, value, onChange, hideLabel, description, error, width, disabled, rows = 3, ...props }: TextFieldProps) {
    const id = useId();
    return <Field {...{ id, label, hideLabel, description, error, width }}><Textarea {...props} id={id} value={value} onChange={e => onChange(e.target.value)} rows={rows} disabled={disabled} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : description ? `${id}-description` : undefined}/></Field>;
}
export function CheckboxInput({ label, value, onChange, disabled = false }: {
    label: string;
    value: boolean;
    onChange: (value: boolean) => void;
    disabled?: boolean;
}) {
    return <label className="ui-checkbox" data-disabled={disabled || undefined}><Input type="checkbox" checked={value} disabled={disabled} onChange={e => onChange(e.target.checked)}/><span>{label}</span></label>;
}
export function ProgressBar({ label, value, max = 100, hasValueLabel = false, isIndeterminate = false, active = true }: {
    label: string;
    value?: number;
    max?: number;
    hasValueLabel?: boolean;
    isIndeterminate?: boolean;
    active?: boolean;
}) {
    const id = useId(), known = !isIndeterminate && value != null && Number.isFinite(value);
    return <div className="ui-progress" data-active={active}>{(label || hasValueLabel) && <div className="ui-progress-caption"><span id={id}>{label}</span>{hasValueLabel && known && <span>{Math.round(Math.max(0, Math.min(max, value)) / max * 100)}%</span>}</div>}<progress value={known ? value : undefined} max={max} aria-labelledby={label ? id : undefined} aria-label={label ? undefined : '处理进度'}/></div>;
}
export function BusyRegion({ active, children, className = '', label = '处理中' }: {
    active: boolean;
    children: ReactNode;
    className?: string;
    label?: string;
}) {
    return <div className={`ui-busy-region ${className}`} aria-busy={active || undefined}>{children}{active && <div className="ui-busy-mask" role="status" aria-label={label}><span className="ui-spinner"/></div>}</div>;
}
export { Icon };
