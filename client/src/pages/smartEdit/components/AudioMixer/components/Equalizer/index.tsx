// 以 48 kHz 双二阶滤波器的幅频响应显示当前均衡曲线。
import { useState } from 'react';
import { Button, Icon, IconButton, Switch } from '@/components/ui';
import type { ChannelEqualizer, EqualizerBand } from '@/domain/timeline';
import MixControl from '@/pages/smartEdit/components/AudioMixer/components/MixControl';
import { responseCurve } from '@/pages/smartEdit/components/AudioMixer/lib/equalizer';

const frequencies = [100, 400, 1600, 6000, 9000, 14000];
const flat = (): ChannelEqualizer => ({
  bands: frequencies.slice(0, 4).map((frequencyHz) => ({ frequencyHz, gainDb: 0, q: 1 })),
});
type Props = { value?: ChannelEqualizer; disabled: boolean; onChange: (next?: ChannelEqualizer) => void };
export default function Equalizer({ value, disabled, onChange }: Props) {
  const [selected, setSelected] = useState(0);
  const eq = value ?? flat();
  const index = Math.min(selected, Math.max(0, eq.bands.length - 1));
  const band = eq.bands[index];
  function update(changes: Partial<EqualizerBand>) {
    onChange({ ...eq, bands: eq.bands.map((item, i) => (i === index ? { ...item, ...changes } : item)) });
  }
  return (
    <div className="mix-tool">
      <div className="mix-tool-line">
        <strong>参数均衡器</strong>
        <IconButton
          size="sm"
          label="均衡器复位"
          icon={<Icon name="undo" size={14} />}
          disabled={disabled || !value}
          variant="ghost"
          onClick={() => {
            onChange();
            setSelected(0);
          }}
        />
      </div>
      <svg className="mix-plot" viewBox="0 0 240 104" role="img" aria-label="均衡器频响曲线">
        {[12, 32, 52, 72, 92].map((y) => (
          <line key={y} x1="0" x2="240" y1={y} y2={y} />
        ))}
        {[20, 100, 1000, 10000, 20000].map((hz) => (
          <line key={hz} x1={80 * Math.log10(hz / 20)} x2={80 * Math.log10(hz / 20)} y1="0" y2="104" />
        ))}
        <polyline points={responseCurve(eq)} />
        {eq.bands.map((item, i) => (
          <circle
            key={i}
            cx={80 * Math.log10(item.frequencyHz / 20)}
            cy={52 - 2 * item.gainDb}
            r={i === index ? 4 : 2.5}
            data-on={!item.disabled}
          />
        ))}
      </svg>
      <div className="mix-scale">
        <span>20 Hz</span>
        <span>1 kHz</span>
        <span>20 kHz</span>
      </div>
      <div className="mix-band-list">
        {eq.bands.map((_, i) => (
          <Button
            variant="bare"
            aria-pressed={i === index}
            aria-label={'频段 ' + (i + 1)}
            key={i}
            onClick={() => setSelected(i)}
          >
            {i + 1}
          </Button>
        ))}
        <IconButton
          label="添加频段"
          variant="ghost"
          size="sm"
          icon={<Icon name="plus" size={14} />}
          disabled={disabled || eq.bands.length >= 6}
          onClick={() => {
            onChange({
              ...eq,
              bands: [...eq.bands, { frequencyHz: frequencies[eq.bands.length], gainDb: 0, q: 1 }],
            });
            setSelected(eq.bands.length);
          }}
        />
        <IconButton
          label="删除频段"
          size="sm"
          variant="ghost"
          icon={<Icon name="trash" size={14} />}
          disabled={disabled || !band}
          onClick={() => {
            onChange({ ...eq, bands: eq.bands.filter((_, i) => i !== index) });
            setSelected(Math.max(0, index - 1));
          }}
        />
      </div>
      {band && (
        <div className="mix-processor" key={index}>
          <Switch
            label={'频段 ' + (index + 1)}
            disabled={disabled}
            value={!band.disabled}
            onChange={(enabled) => update({ disabled: !enabled })}
          />
          <MixControl
            label="频率"
            channel="均衡"
            unit="Hz"
            min={20}
            max={20000}
            step={1}
            value={band.frequencyHz}
            disabled={disabled || !!band.disabled}
            change={(frequencyHz) => update({ frequencyHz })}
          />
          <MixControl
            label="增益"
            channel="均衡"
            unit="dB"
            min={-18}
            max={18}
            step={0.1}
            value={band.gainDb}
            disabled={disabled || !!band.disabled}
            change={(gainDb) => update({ gainDb })}
          />
          <MixControl
            label="带宽 Q"
            channel="均衡"
            unit="Q"
            min={0.1}
            max={18}
            step={0.1}
            value={band.q}
            disabled={disabled || !!band.disabled}
            change={(q) => update({ q })}
          />
        </div>
      )}
      {(['highPassHz', 'lowPassHz'] as const).map((key) => {
        const low = key === 'highPassHz';
        const label = low ? '高通' : '低通';
        const freq = eq[key];
        return (
          <div className="mix-processor" key={key}>
            <Switch
              label={label}
              disabled={disabled}
              value={freq !== undefined}
              onChange={(on) => onChange({ ...eq, [key]: on ? (low ? 80 : 16000) : undefined })}
            />
            {freq !== undefined && (
              <MixControl
                label={label + '频率'}
                channel="均衡"
                unit="Hz"
                min={low ? 20 : Math.max(1000, (eq.highPassHz ?? 0) + 1)}
                max={low ? Math.min(1000, (eq.lowPassHz ?? 20000) - 1) : 20000}
                step={1}
                value={freq}
                disabled={disabled}
                change={(next) => onChange({ ...eq, [key]: next })}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
