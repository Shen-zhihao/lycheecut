// 曲线与渲染共用插值，拖拽期间仅绘制草稿，松手才写入一次时间线。
import { useLayoutEffect, useState, type PointerEvent } from 'react';
import { Button } from '@/components/ui';
import { gradeCurve, maxGradePoints, type AdvancedGrade } from '@/domain/timeline';
import KeyframeInput from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/KeyframeInput';
import './style.css';

type Curves = NonNullable<AdvancedGrade['curves']>;
type Channel = keyof Curves;
type Point = NonNullable<Curves[Channel]>[number];
type CurveEditorProps = { curves?: Curves; disabled: boolean; change: (curves: Curves) => void };

const identity = [
  { x: 0, y: 0 },
  { x: 255, y: 255 },
];
const channels = [
  ['master', '主曲线'],
  ['red', '红'],
  ['green', '绿'],
  ['blue', '蓝'],
] as const;

export default function CurveEditor({ curves, disabled, change }: CurveEditorProps) {
  const [channel, setChannel] = useState<Channel>('master');
  return (
    <div className="grade-curves" data-channel={channel}>
      <div className="grade-options" role="group" aria-label="曲线通道">
        {channels.map(([key, label]) => (
          <Button
            key={key}
            variant="bare"
            aria-label={key === 'master' ? label : label + '通道'}
            title={curves?.[key] ? label + ' · 已设置' : label}
            aria-pressed={key === channel}
            aria-description={curves?.[key] ? '已设置' : undefined}
            data-changed={!!curves?.[key]}
            onClick={() => setChannel(key)}
          >
            {label}
          </Button>
        ))}
      </div>
      <CurvePlot
        key={channel}
        curve={curves?.[channel]}
        disabled={disabled}
        change={(points) => {
          const next = { ...curves };
          if (points) next[channel] = points;
          else delete next[channel];
          change(next);
        }}
      />
    </div>
  );
}

interface Drag {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  preview: Point[];
}

function CurvePlot({
  curve,
  disabled,
  change,
}: {
  curve?: Point[];
  disabled: boolean;
  change: (points?: Point[]) => void;
}) {
  const points = curve ?? identity;
  const [selection, setSelection] = useState(0);
  const [drag, setDrag] = useState<Drag>();
  useLayoutEffect(() => setDrag(undefined), [points, disabled]);
  const selected = Math.min(selection, points.length - 1);
  const view = drag?.preview ?? points;
  const point = view[selected];
  const fixed = selected === 0 || selected === points.length - 1;
  const min = fixed ? point.x : points[selected - 1].x + 1;
  const max = fixed ? point.x : points[selected + 1].x - 1;
  const sample = gradeCurve(view);
  const full = points.length >= maxGradePoints;

  function add(x: number, y: number) {
    if (disabled || full || drag || x <= 0 || x >= 255) return;
    const index = points.findIndex((item) => item.x >= x);
    setSelection(index);
    if (points[index].x !== x) change([...points.slice(0, index), { x, y }, ...points.slice(index)]);
  }
  function remove() {
    if (disabled || fixed || drag) return;
    setSelection(selected - 1);
    change(points.filter((_, index) => index !== selected));
  }
  function move(x: number, y: number, preview = false) {
    const next = {
      x: Math.max(min, Math.min(max, Math.round(x))),
      y: Math.max(0, Math.min(255, Math.round(y))),
    };
    const updated = points.map((item, index) => (index === selected ? next : item));
    if (preview && drag) setDrag({ ...drag, preview: updated });
    else if (next.x !== points[selected].x || next.y !== points[selected].y) change(updated);
  }
  function dragPoint(event: PointerEvent<HTMLButtonElement>, finish: boolean) {
    if (disabled || !drag || event.pointerId !== drag.id) return;
    const start = points[selected];
    move(
      start.x + ((event.clientX - drag.x) * 255) / drag.width,
      start.y - ((event.clientY - drag.y) * 255) / drag.height,
      !finish
    );
    if (finish) setDrag(undefined);
  }

  return (
    <>
      <div className="grade-heading">
        <span>输出 ↑</span>
        <strong>
          {point.x} → {point.y}
        </strong>
        <span>
          {points.length} / {maxGradePoints}
        </span>
      </div>
      <div
        className="grade-plot"
        role="group"
        aria-label="曲线控制点"
        aria-disabled={disabled}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (rect.width && rect.height)
            add(
              Math.round((255 * (event.clientX - rect.left)) / rect.width),
              Math.round((255 * (rect.bottom - event.clientY)) / rect.height)
            );
        }}
      >
        <svg viewBox="0 0 255 255" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 255 L255 0" />
          <path className="grade-guides" d={`M0 ${255 - point.y} H${point.x} V255`} />
          <polyline points={Array.from({ length: 256 }, (_, x) => `${x},${255 - sample(x)}`).join(' ')} />
        </svg>
        {view.map(({ x, y }, index) => (
          <Button
            key={index}
            variant="bare"
            className="grade-point"
            aria-pressed={selected === index}
            disabled={disabled}
            data-editor-shortcuts="off"
            aria-label={`控制点 ${index + 1}，输入 ${x}，输出 ${y}`}
            title="拖动或用方向键微调，Shift 加速，Esc 取消，Delete 删除"
            style={{ left: (100 * x) / 255 + '%', top: 100 * (1 - y / 255) + '%' }}
            onFocus={() => setSelection(index)}
            onClick={() => setSelection(index)}
            onPointerDown={(event) => {
              if (disabled || drag || !event.isPrimary || event.button !== 0) return;
              const rect = event.currentTarget.parentElement?.getBoundingClientRect();
              if (!rect?.width || !rect.height) return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              setSelection(index);
              setDrag({
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                width: rect.width,
                height: rect.height,
                preview: points,
              });
            }}
            onPointerMove={(event) => dragPoint(event, false)}
            onPointerUp={(event) => dragPoint(event, true)}
            onLostPointerCapture={() => setDrag(undefined)}
            onPointerCancel={() => setDrag(undefined)}
            onBlur={() => setDrag(undefined)}
            onKeyDown={(event) => {
              if (disabled || event.nativeEvent.isComposing) return;
              if (drag) {
                event.preventDefault();
                event.stopPropagation();
                // 保持捕获到松手，避免取消后的 click 落到下方网格另加一个控制点。
                if (event.key === 'Escape') setDrag(undefined);
                return;
              }
              const step = event.shiftKey ? 10 : 1;
              if (event.key === 'Delete' || event.key === 'Backspace') remove();
              else if (event.key === 'ArrowLeft') move(x - step, y);
              else if (event.key === 'ArrowRight') move(x + step, y);
              else if (event.key === 'ArrowUp') move(x, y + step);
              else if (event.key === 'ArrowDown') move(x, y - step);
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          />
        ))}
      </div>
      <div className="grade-coordinates" key={selected}>
        <KeyframeInput
          label="输入色阶"
          value={point.x}
          min={min}
          max={max}
          disabled={disabled || !!drag || min === max}
          integer
          change={(x) => move(x, point.y)}
        />
        <KeyframeInput
          label="输出色阶"
          value={point.y}
          min={0}
          max={255}
          disabled={disabled || !!drag}
          integer
          change={(y) => move(point.x, y)}
        />
      </div>
      <div className="clip-actions">
        <Button
          size="sm"
          disabled={disabled || !!drag || full}
          onClick={() => {
            let widest = 0;
            for (let index = 1; index < points.length - 1; index++) {
              if (points[index + 1].x - points[index].x > points[widest + 1].x - points[widest].x)
                widest = index;
            }
            const x = Math.round((points[widest].x + points[widest + 1].x) / 2);
            add(x, Math.round(sample(x)));
          }}
        >
          添加控制点
        </Button>
        <Button size="sm" disabled={disabled || !!drag || fixed} onClick={remove}>
          删除控制点
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !!drag || !curve}
          onClick={() => {
            setSelection(0);
            change();
          }}
        >
          重置曲线
        </Button>
      </div>
      <p className="clip-note">点击网格加点，拖动或按方向键微调。两端仅可调输出。</p>
    </>
  );
}
