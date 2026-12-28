// 多轨导出面板选择一次性画幅、时间范围与响度，并在预览中调整构图。
import { Button, Input, Selector } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  deliverySizes,
  loudnessTargets,
} from '@/pages/smartEdit/components/DeliveryControls/data/deliveryPresets';
import { useDelivery } from '@/pages/smartEdit/components/DeliveryControls/hooks/useDelivery';
import './style.css';

export { useDelivery };
export { DeliveryOverlay } from '@/pages/smartEdit/components/DeliveryControls/components/DeliveryOverlay';

export type DeliveryProps = {
  state: ReturnType<typeof useDelivery>;
  disabled: boolean;
};

export function DeliveryControls({ state, disabled }: DeliveryProps) {
  const { options, source, range, crop, update, frames, problem, width, height } = state;
  const sizes = deliverySizes.filter(
    (size) => size === options.size || size.width !== source.width || size.height !== source.height
  );
  const cropped = crop.width < 1 || crop.height < 1;
  const original = !options.size && !options.rangeOnly && options.loudness === undefined;

  return (
    <fieldset className="delivery-controls" disabled={disabled} aria-label="本次导出">
      <div className="delivery-heading">
        <strong>仅本次导出</strong>
        <Button variant="ghost" size="sm" disabled={disabled || original} onClick={state.reset}>
          重置
        </Button>
      </div>
      <div className="delivery-row">
        <span>画幅</span>
        <Selector
          label="导出画幅"
          hideLabel
          size="sm"
          disabled={disabled}
          value={options.size ? options.size.width + 'x' + options.size.height : 'original'}
          options={[
            { value: 'original', label: '原画幅', description: source.width + ' × ' + source.height },
            ...sizes.map((size) => ({
              value: size.width + 'x' + size.height,
              label: size.label,
              description: size.width + ' × ' + size.height,
            })),
          ]}
          onChange={(value) => {
            const size = sizes.find((item) => item.width + 'x' + item.height === value);
            if (value === 'original' || size) update({ size, offset: 0.5 });
          }}
        />
      </div>
      {cropped && (
        <div className="delivery-position">
          <span>{crop.width < 1 ? '左右' : '上下'}取景</span>
          <Input
            type="range"
            min={0}
            max={100}
            step={1}
            aria-label={crop.width < 1 ? '从左向右调整取景' : '从上向下调整取景'}
            title="也可直接拖动预览中的取景框"
            value={Math.round(options.offset * 100)}
            disabled={disabled}
            onChange={(event) => update({ offset: event.currentTarget.valueAsNumber / 100 })}
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || options.offset === 0.5}
            onClick={() => update({ offset: 0.5 })}
          >
            居中
          </Button>
        </div>
      )}
      {cropped && state.subtitles && <p>虚线为字幕安全区，导出时字幕按新画幅排版。</p>}
      <div className="delivery-row">
        <span>范围</span>
        <Selector
          label="导出范围"
          hideLabel
          size="sm"
          disabled={disabled}
          value={options.rangeOnly ? 'range' : 'full'}
          options={[
            { value: 'full', label: '全片' },
            {
              value: 'range',
              label: '入点到出点',
              disabled: !range,
              description: range
                ? frameTime(range.end - range.start, source.fps)
                : '先在时间线上按 I、O 标记',
            },
          ]}
          onChange={(value) => {
            if (value === 'full' || (value === 'range' && range)) update({ rangeOnly: value === 'range' });
          }}
        />
      </div>
      {options.rangeOnly && range && (
        <p className="delivery-time">
          I {frameTime(range.start, source.fps)} – O {frameTime(range.end - 1, source.fps)}
        </p>
      )}
      <div className="delivery-row">
        <span>响度</span>
        <Selector
          label="响度目标"
          hideLabel
          size="sm"
          disabled={disabled}
          value={String(options.loudness ?? 'mix')}
          options={[
            { value: 'mix', label: '保留原混音' },
            ...loudnessTargets.map((target) => ({ value: String(target.value), label: target.label })),
          ]}
          onChange={(value) => {
            const loudness = loudnessTargets.find((target) => String(target.value) === value)?.value;
            if (value === 'mix' || loudness !== undefined) update({ loudness });
          }}
        />
      </div>
      {problem ? (
        <p role="alert">{problem}</p>
      ) : (
        frames && (
          <div className="delivery-summary" role="status">
            <span>
              {width} × {height}
            </span>
            <span>时长 {frameTime(frames.end - frames.start, source.fps)}</span>
          </div>
        )
      )}
    </fieldset>
  );
}
