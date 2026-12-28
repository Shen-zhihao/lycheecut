// 色轮与完整属性共用十六进制颜色，中心的中灰不改变渲染结果。
import { Button, Icon } from '@/components/ui';
import { usePointerDraft } from '@/pages/smartEdit/components/CameraPalette/hooks/usePointerDraft';
import { colorAt, neutralTone, wheelPoint } from '@/pages/smartEdit/components/CameraPalette/lib/colorWheel';
import './style.css';

interface ToneWheelProps {
  label: string;
  value?: string;
  disabled: boolean;
  change: (value?: string) => void;
}

export default function ToneWheel({ label, value, disabled, change }: ToneWheelProps) {
  const color = value?.toUpperCase() ?? neutralTone;
  const { lightness } = wheelPoint(color);
  const { display, dragging, handlers } = usePointerDraft(
    color,
    disabled,
    (bounds, x, y) => {
      const radius = bounds.width * 0.4;
      return colorAt(
        (x - bounds.left - bounds.width / 2) / radius,
        (y - bounds.top - bounds.height / 2) / radius,
        lightness
      );
    },
    (hex) => change(hex === neutralTone ? undefined : hex)
  );
  const point = wheelPoint(display);
  const adjusted = display !== neutralTone;
  return (
    <div className="camera-tone">
      <div
        {...handlers}
        className="camera-wheel"
        role="group"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        aria-label={label + '色轮'}
        aria-description={display + '，方向键微调，Shift 加速，Home 重置，Esc 取消拖动'}
        data-dragging={dragging || undefined}
        title={label + ' ' + display + ' · 方向键微调，Home 重置'}
        onKeyDown={(event) => {
          if (disabled || event.nativeEvent.isComposing) return;
          if (event.key === 'Home' || event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            event.stopPropagation();
            if (value !== undefined) change();
            return;
          }
          const step = event.shiftKey ? 0.1 : 0.02;
          const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
          const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
          if (!dx && !dy) return;
          event.preventDefault();
          const next = colorAt(point.x + dx, point.y + dy, lightness);
          if (next !== color) change(next === neutralTone ? undefined : next);
        }}
      >
        <span
          className="camera-wheel-point"
          style={{
            left: 50 + point.x * 40 + '%',
            top: 50 + point.y * 40 + '%',
            backgroundColor: adjusted ? display : undefined,
          }}
        />
      </div>
      <Button
        className="camera-tone-label"
        variant="bare"
        aria-label={'重置' + label}
        title={adjusted ? '重置' + label + ' ' + display : label}
        disabled={disabled || value === undefined || dragging}
        onClick={() => change()}
      >
        {dragging ? display : label}
        {value !== undefined && !dragging && <Icon name="undo" size={11} />}
      </Button>
    </div>
  );
}
