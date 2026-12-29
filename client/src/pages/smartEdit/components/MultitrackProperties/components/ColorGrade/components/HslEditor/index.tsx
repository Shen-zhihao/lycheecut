// 分区调色按色相环排序，滑块拖动只更新本地读数，结束时整区提交。
import { useLayoutEffect, useState } from 'react';
import { Button } from '@/components/ui';
import type { AdvancedGrade } from '@/domain/timeline';
import { Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';

type Hsl = NonNullable<AdvancedGrade['hsl']>;
type Band = keyof Hsl;
type Adjustment = NonNullable<Hsl[Band]>;
type Drag = { id: number; values: Adjustment; cancelled?: boolean };
type HslEditorProps = { hsl?: Hsl; disabled: boolean; change: (hsl: Hsl) => void };

const bands = [
  ['red', '红色', '--err'],
  ['orange', '橙色', '--control-orange'],
  ['yellow', '黄色', '--control-gold'],
  ['green', '绿色', '--ok'],
  ['cyan', '青色', '--control-cyan'],
  ['blue', '蓝色', '--control-blue'],
  ['purple', '紫色', '--control-violet'],
  ['magenta', '洋红', '--grade-magenta'],
] as const;

export default function HslEditor({ hsl, disabled, change }: HslEditorProps) {
  const [band, setBand] = useState<Band>('red');
  const [drag, setDrag] = useState<Drag>();
  useLayoutEffect(() => setDrag(undefined), [disabled, hsl, band]);
  const current = hsl?.[band];
  const adjustment = drag && !drag.cancelled ? drag.values : current;
  function commit(values: Adjustment) {
    if (disabled) return;
    const next = { ...hsl };
    if (Object.values(values).some(Boolean)) next[band] = values;
    else delete next[band];
    change(next);
  }
  return (
    <div className="grade-hsl">
      <div className="grade-options" role="group" aria-label="色相分区">
        {bands.map(([key, label, token]) => (
          <Button
            key={key}
            variant="bare"
            aria-pressed={band === key}
            aria-description={hsl?.[key] ? '已设置' : undefined}
            data-changed={!!hsl?.[key]}
            title={hsl?.[key] ? label + ' · 已设置' : label}
            onClick={() => setBand(key)}
          >
            <span aria-hidden="true" style={{ backgroundColor: `var(${token})` }} />
            {label}
          </Button>
        ))}
      </div>
      <div
        key={band}
        className="grade-sliders"
        onPointerDownCapture={(event) => {
          const target = event.target;
          if (
            disabled ||
            !event.isPrimary ||
            event.button !== 0 ||
            !(target instanceof HTMLInputElement) ||
            target.type !== 'range'
          )
            return;
          target.setPointerCapture(event.pointerId);
          setDrag({ id: event.pointerId, values: current ?? {} });
        }}
        onPointerUp={(event) => {
          if (!drag || event.pointerId !== drag.id) return;
          setDrag(undefined);
          if (!drag.cancelled && drag.values !== current && (current || Object.keys(drag.values).length))
            commit(drag.values);
        }}
        onPointerCancel={() => setDrag(undefined)}
        onLostPointerCapture={() => setDrag(undefined)}
        onKeyDownCapture={(event) => {
          if (!drag) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === 'Escape') setDrag({ ...drag, cancelled: true });
        }}
      >
        {(
          [
            ['hue', '色相', 180, '°'],
            ['saturation', '饱和度', 100, '%'],
            ['lightness', '明度', 100, '%'],
          ] as const
        ).map(([key, label, max, unit]) => (
          <Parameter
            key={key}
            label={label}
            value={adjustment?.[key] ?? 0}
            min={-max}
            max={max}
            unit={unit}
            disabled={disabled}
            change={(value) => {
              if (drag?.cancelled) return;
              const values = { ...adjustment, [key]: value };
              if (drag) setDrag({ ...drag, values });
              else commit(values);
            }}
          />
        ))}
      </div>
      <div className="clip-actions">
        <Button size="sm" disabled={disabled || !current || !!drag} onClick={() => commit({})}>
          重置当前色区
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled || !hsl || !!drag} onClick={() => change({})}>
          重置全部色区
        </Button>
      </div>
    </div>
  );
}
