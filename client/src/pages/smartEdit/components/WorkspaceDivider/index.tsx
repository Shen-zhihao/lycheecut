// 拖动或用方向键调整剪辑工作区分栏。
import { useRef } from 'react';

type Props = {
  side: 'left' | 'right' | 'bottom';
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
};
export default function WorkspaceDivider({ side, value, onChange, min, max }: Props) {
  const start = useRef<{ point: number; size: number } | undefined>(undefined);
  const horizontal = side === 'bottom';
  const labels = { left: '素材栏宽度', right: '检查器宽度', bottom: '时间线高度' };
  const resize = (size: number) => onChange(Math.max(min, Math.min(Math.round(size), max)));
  const direction = side === 'left' ? 1 : -1;
  return (
    <div
      className={'studio-divider studio-divider-' + side}
      role="separator"
      aria-label={labels[side]}
      tabIndex={0}
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        start.current = { point: horizontal ? event.clientY : event.clientX, size: value };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!start.current) return;
        const pointer = horizontal ? event.clientY : event.clientX;
        resize(start.current.size + direction * (pointer - start.current.point));
      }}
      onLostPointerCapture={() => {
        start.current = undefined;
      }}
      onKeyDown={(event) => {
        const keys = horizontal ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
        if (!keys.includes(event.key)) return;
        event.stopPropagation();
        event.preventDefault();
        resize(value + (event.key === keys[0] ? -12 : 12) * direction);
      }}
    />
  );
}
