// 推子和数值框共用同一参数。指针拖动只更新本地读数，释放时提交一次。
import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Input } from '@/components/ui';
import { sliderValue } from '@/pages/smartEdit/components/AudioMixer/lib/mixer';
import './style.css';

interface MixControlProps {
  channel: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled: boolean;
  change: (value: number) => void;
  vertical?: boolean;
  children?: ReactNode;
}

export default function MixControl({
  channel,
  label,
  value,
  min,
  max,
  step,
  unit,
  disabled,
  change,
  vertical,
  children,
}: MixControlProps) {
  const pointer = useRef<number | null>(null);
  const [position, setPosition] = useState<number>();
  const [draft, setDraft] = useState<string>();
  const current = position ?? value;
  const name = channel + ' ' + label;
  const suffix = unit ?? (current === 0 ? '中' : current < 0 ? '左' : '右');
  const parsed = Number(draft);
  const invalid =
    draft !== undefined && (!draft.trim() || !Number.isFinite(parsed) || parsed < min || parsed > max);

  function cancel() {
    pointer.current = null;
    setPosition(undefined);
  }
  useLayoutEffect(() => {
    cancel();
    setDraft(undefined);
  }, [disabled, value, channel]);

  function drag(event: PointerEvent<HTMLInputElement>, finish = false) {
    if (disabled || pointer.current !== event.pointerId) return;
    const box = event.currentTarget.getBoundingClientRect();
    const length = vertical ? box.height : box.width;
    if (length <= 14) return cancel();
    const distance = vertical ? box.bottom - event.clientY : event.clientX - box.left;
    const next = sliderValue((distance - 7) / (length - 14), min, max, step);
    if (!finish) return setPosition(next);
    cancel();
    if (next !== value) change(next);
  }

  return (
    <div className="mix-control" data-vertical={vertical || undefined}>
      <label className="mix-control-label">
        <span>{label}</span>
        <Input
          type="number"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-label={name + '数值'}
          aria-invalid={invalid || undefined}
          value={draft ?? current}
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
              event.currentTarget.select();
            }
          }}
          onBlur={() => {
            if (draft === undefined || invalid || disabled) return;
            setDraft(undefined);
            if (value !== parsed) change(parsed);
          }}
        />
        <span>{suffix}</span>
      </label>
      {invalid && (
        <small className="mix-control-error" role="alert">
          请输入 {min} 至 {max}。
        </small>
      )}
      <div className="mix-control-rail">
        <Input
          type="range"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          value={current}
          aria-label={name + '推子'}
          aria-orientation={vertical ? 'vertical' : 'horizontal'}
          aria-valuetext={unit ? current + ' ' + unit : suffix + (current ? Math.abs(current) : '')}
          data-dragging={position !== undefined || undefined}
          onPointerDown={(event) => {
            if (disabled || !event.isPrimary || event.button !== 0 || pointer.current !== null) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            pointer.current = event.pointerId;
            setDraft(undefined);
            drag(event);
          }}
          onPointerMove={(event) => drag(event)}
          onPointerUp={(event) => drag(event, true)}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onBlur={cancel}
          onKeyDown={(event) => {
            if (pointer.current === null) return;
            event.preventDefault();
            if (event.key === 'Escape') {
              event.stopPropagation();
              const id = pointer.current;
              cancel();
              if (event.currentTarget.hasPointerCapture(id)) event.currentTarget.releasePointerCapture(id);
            }
          }}
          onChange={(event) => {
            if (!disabled && pointer.current === null && event.currentTarget.valueAsNumber !== value)
              change(event.currentTarget.valueAsNumber);
          }}
        />
        {children}
      </div>
    </div>
  );
}
