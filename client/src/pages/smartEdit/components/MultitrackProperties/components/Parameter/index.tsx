// 滑块即时反馈，数字允许输入中间状态，在回车或失焦后按范围提交。
import { useEffect, useState } from 'react';
import { Input, OptionSelect } from '@/components/ui';

type ParameterProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  change: (value: number) => void;
};

export function Parameter({ label, value, min, max, step = 1, unit, disabled, change }: ParameterProps) {
  const [draft, setDraft] = useState<string>();
  useEffect(() => setDraft(undefined), [value]);
  const invalid =
    draft !== undefined &&
    (!draft.trim() ||
      !Number.isFinite(Number(draft)) ||
      Number(draft) < min ||
      Number(draft) > max ||
      Math.abs((Number(draft) - min) / step - Math.round((Number(draft) - min) / step)) > 1e-7);
  return (
    <div className="clip-parameter">
      <span>{label}</span>
      <Input
        type="range"
        aria-label={label}
        aria-valuetext={unit ? value + ' ' + unit : undefined}
        min={min}
        max={max}
        step={step}
        disabled={disabled || min === max}
        value={value}
        onChange={(event) => {
          setDraft(undefined);
          change(event.currentTarget.valueAsNumber);
        }}
      />
      <div className="clip-value">
        <Input
          type="number"
          required
          aria-label={label + '数值'}
          min={min}
          max={max}
          step={step}
          disabled={disabled || min === max}
          value={draft ?? value}
          aria-invalid={invalid || undefined}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(undefined);
            }
          }}
          onBlur={() => {
            if (draft === undefined || invalid || disabled) return;
            setDraft(undefined);
            if (Number(draft) !== value) change(Number(draft));
          }}
        />
        {unit && <span>{unit}</span>}
      </div>
      {invalid && (
        <small className="clip-warning" role="alert">
          请输入 {min} 至 {max} 的数值，步长 {step}。
        </small>
      )}
    </div>
  );
}

export function Choice<Value extends string>({
  label,
  value,
  options,
  disabled,
  change,
}: {
  label: string;
  value: Value;
  options: readonly (readonly [Value, string])[];
  disabled?: boolean;
  change: (value: Value) => void;
}) {
  return (
    <div className="clip-choice">
      <span>{label}</span>
      <OptionSelect
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(selected) => {
          const option = options.find(([id]) => id === selected);
          if (option) change(option[0]);
        }}
      >
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </OptionSelect>
    </div>
  );
}
