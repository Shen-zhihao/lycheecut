// 开关：原生复选框加 role="switch"，用于立即生效或随表单保存的启停设置；与 CheckboxInput 参数一致。
import './style.css';

export interface SwitchProps {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  description?: string;
  disabled?: boolean;
}

export default function Switch({ label, value, onChange, description, disabled = false }: SwitchProps) {
  return <label className="ui-switch" data-disabled={disabled || undefined}>
    <input type="checkbox" role="switch" checked={value} disabled={disabled} onChange={event => onChange(event.target.checked)} />
    <span className="ui-switch-track" aria-hidden="true"><span className="ui-switch-thumb" /></span>
    <span className="ui-switch-text">
      <span className="ui-switch-label">{label}</span>
      {description && <span className="ui-switch-description">{description}</span>}
    </span>
  </label>;
}
