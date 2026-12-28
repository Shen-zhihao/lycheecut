// 滚动数字：数值出现时从 0 滚动到目标值，数值变化时从当前值滚动到新值；显示沿用调用方的格式化，偏好减少动态效果时直接显示结果。
import { useEffect, useRef, useState } from 'react';
import './style.css';

export interface RollingNumberProps {
  /** 目标数值；缺失或非有限数时直接显示 format 的占位结果，不做动画。 */
  value: number | null | undefined;
  /** 把当前帧的数值转换成文本，例如「1.3万」。 */
  format: (value: number | null | undefined) => string;
  /** 动画时长，毫秒。 */
  duration?: number;
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export default function RollingNumber({ value, format, duration = 700 }: RollingNumberProps) {
  const animate = typeof value === 'number' && Number.isFinite(value) && value > 0 && !reducedMotion();
  const [shown, setShown] = useState(() => animate ? 0 : value);
  const frame = useRef(0);
  // 从上一个显示值继续滚动：数值更新时不必回到 0，中途重渲染也不会重新开始。
  const current = useRef(typeof shown === 'number' ? shown : 0);
  useEffect(() => {
    if (!animate) {
      cancelAnimationFrame(frame.current);
      current.current = typeof value === 'number' && Number.isFinite(value) ? value : 0;
      setShown(value);
      return;
    }
    const target = value as number, from = current.current;
    if (from === target) {
      setShown(target);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = from + (target - from) * eased;
      // 目标为整数时逐帧取整，避免出现「1,234.5」这类小数。
      const rounded = progress >= 1 ? target : Number.isInteger(target) ? Math.round(next) : next;
      current.current = rounded;
      setShown(rounded);
      if (progress < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
  }, [animate, value, duration]);
  // 读屏只读最终值，不播报滚动中的中间数字。
  return <span className="ui-rolling-number" aria-label={format(value)}><span aria-hidden="true">{format(shown)}</span></span>;
}
