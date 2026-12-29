// 数字在回车或失焦时提交，滑块将一次拖动或连续按键合并为一次写回。
import { useLayoutEffect, useState } from 'react';
import { Input } from '@/components/ui';

interface GraphicNumberProps {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  integer?: boolean;
  slider?: boolean;
  onCommit: (value: number) => void;
}

export default function GraphicNumber({
  label,
  value,
  min,
  max,
  disabled,
  integer,
  slider,
  onCommit,
}: GraphicNumberProps) {
  const [draft, setDraft] = useState<string>();
  useLayoutEffect(() => setDraft(undefined), [value]);
  const number = draft === undefined ? value : Number(draft);
  const invalid =
    draft === '' ||
    !Number.isFinite(number) ||
    number < min ||
    number > max ||
    (integer && !Number.isSafeInteger(number));
  function commit() {
    if (disabled || draft === undefined || invalid) return;
    setDraft(undefined);
    if (number !== value) onCommit(number);
  }
  const name = integer ? label : label + '（%）';
  return (
    <div className="graphic-number" data-slider={slider || undefined}>
      {slider && (
        <Input
          type="range"
          min={min}
          max={max}
          step={1}
          aria-label={label}
          aria-valuetext={(invalid ? value : number) + '%'}
          disabled={disabled}
          value={invalid ? value : number}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onPointerUp={commit}
          onPointerCancel={() => setDraft(undefined)}
          onKeyUp={commit}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(undefined);
            }
          }}
          onBlur={commit}
        />
      )}
      <label>
        <span>{name}</span>
        <Input
          type="number"
          required
          min={min}
          max={max}
          step={integer ? 1 : 'any'}
          disabled={disabled}
          value={draft ?? value}
          aria-label={name}
          aria-invalid={invalid || undefined}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(undefined);
            }
          }}
          onBlur={commit}
        />
      </label>
      {invalid && (
        <small role="alert">
          请输入 {min} 至 {max} 的{integer ? '整数' : '数值'}。
        </small>
      )}
    </div>
  );
}
