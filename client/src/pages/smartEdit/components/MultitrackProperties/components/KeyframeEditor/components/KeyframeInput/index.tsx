// 编辑中的负号、小数和空值仅保存在输入框，回车或失焦才提交合法数值。
import { useEffect, useId, useState } from 'react';
import { Input } from '@/components/ui';

interface KeyframeInputProps {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  integer?: boolean;
  occupied?: (value: number) => boolean;
  change: (value: number) => void;
}

export default function KeyframeInput({
  label,
  value,
  min,
  max,
  disabled,
  integer,
  occupied,
  change,
}: KeyframeInputProps) {
  const id = useId();
  const [draft, setDraft] = useState<string>();
  useEffect(() => setDraft(undefined), [disabled, value]);
  const number = Number(draft);
  const error =
    draft === undefined
      ? ''
      : !draft.trim() ||
          !Number.isFinite(number) ||
          number < min ||
          number > max ||
          (integer && !Number.isInteger(number))
        ? `请输入 ${min} 至 ${max} 的${integer ? '整数' : '数值'}。`
        : occupied?.(number)
          ? '该帧已有关键帧。'
          : '';
  return (
    <label className="keyframe-input">
      {label}
      <Input
        type="number"
        aria-label={label}
        aria-invalid={!!error || undefined}
        aria-describedby={error ? id : undefined}
        min={min}
        max={max}
        step={integer ? 1 : 'any'}
        value={draft ?? Number(value.toFixed(4))}
        disabled={disabled}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            if (!error) event.currentTarget.blur();
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setDraft(undefined);
          }
        }}
        onBlur={() => {
          if (draft === undefined || disabled || error) return;
          setDraft(undefined);
          if (number !== value) change(number);
        }}
      />
      {error && (
        <small className="clip-warning" id={id} role="alert">
          {error}
        </small>
      )}
    </label>
  );
}
