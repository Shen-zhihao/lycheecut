// 滑杆与精调数值框共享参数范围。回车或失焦提交数字，Esc 还原。
import { useEffect, useState } from 'react';
import { Input } from '@/components/ui';
import { usePointerDraft } from '@/pages/smartEdit/components/CameraPalette/hooks/usePointerDraft';
import './style.css';

interface QuickSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled: boolean;
  change: (value: number) => void;
}

export default function QuickSlider({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  disabled,
  change,
}: QuickSliderProps) {
  const [draft, setDraft] = useState<string>();
  const { display, dragging, handlers } = usePointerDraft(
    value,
    disabled,
    (bounds, x) => {
      const fraction = Math.max(0, Math.min(1, (x - bounds.left - 6) / Math.max(1, bounds.width - 12)));
      return Number((min + Math.round(((max - min) * fraction) / step) * step).toFixed(2));
    },
    change
  );
  useEffect(() => setDraft(undefined), [disabled, value, dragging]);
  const parsed = Number(draft);
  const invalid =
    draft !== undefined &&
    (!draft.trim() ||
      !Number.isFinite(parsed) ||
      parsed < min ||
      parsed > max ||
      Math.abs(parsed / step - Math.round(parsed / step)) > 1e-7);
  return (
    <div className="camera-slider">
      <span>{label}</span>
      <Input
        {...handlers}
        type="range"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-label={'快捷' + label}
        aria-valuetext={Number(display.toFixed(2)) + (unit ?? '')}
        value={display}
        style={{ backgroundSize: ((display - min) / (max - min)) * 100 + '% 2px, 100% 2px' }}
        onChange={(event) => {
          const number = event.currentTarget.valueAsNumber;
          if (!disabled && !dragging && number !== value) change(number);
        }}
      />
      <label className="camera-number">
        <Input
          type="number"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-label={label + '数值'}
          aria-invalid={invalid || undefined}
          value={draft ?? (step === 0.05 ? display.toFixed(2) : Number(display.toFixed(2)))}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              if (!invalid) event.currentTarget.blur();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setDraft(undefined);
            }
          }}
          onBlur={() => {
            if (disabled || invalid || draft === undefined) return;
            setDraft(undefined);
            if (value !== parsed) change(parsed);
          }}
        />
        {unit}
      </label>
      {invalid && (
        <small role="alert">
          请输入 {min} 至 {max} 的数值，步长 {step}。
        </small>
      )}
    </div>
  );
}
