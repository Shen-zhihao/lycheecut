// 当前通道的处理器按信号顺序排列，旁通保留所有已设置的参数。
import { Icon, IconButton, Switch } from '@/components/ui';
import MixControl from '@/pages/smartEdit/components/AudioMixer/components/MixControl';
import { canReset, type Channel, type MixChange } from '@/pages/smartEdit/components/AudioMixer/lib/mixer';
import './style.css';

interface ProcessorRackProps {
  channel: Channel;
  disabled: boolean;
  change: (change: MixChange) => void;
}

export default function ProcessorRack({ channel, disabled, change }: ProcessorRackProps) {
  const { label, mix } = channel;
  const { compressor, limiterDb, bypass } = mix;
  const inactive = disabled || !!bypass;
  return (
    <section className="mix-rack" aria-label={label + ' 处理器设置'}>
      <div className="mix-rack-heading">
        <div>
          <span>通道处理器</span>
          <strong title={label}>{label}</strong>
        </div>
        <IconButton
          label={label + ' 复位增益、声像和处理器'}
          icon={<Icon name="undo" />}
          size="sm"
          variant="ghost"
          disabled={disabled || !canReset(mix)}
          onClick={() => change('reset')}
        />
      </div>
      <Switch
        label="旁通处理器"
        value={!!bypass}
        disabled={disabled}
        onChange={(bypass) => change({ bypass })}
      />
      {bypass && <p>增益、声像和静音仍生效。</p>}
      <div className="mix-processor">
        <MixControl
          channel={label}
          label="齿音抑制"
          value={mix.deEss ?? 0}
          min={0}
          max={100}
          step={1}
          unit="%"
          disabled={inactive}
          change={(deEss) => change({ deEss })}
        />
      </div>
      <div className="mix-processor">
        <Switch
          label="压缩器"
          value={!!compressor}
          disabled={inactive}
          onChange={(enabled) => change({ compressor: enabled ? { thresholdDb: -18, ratio: 3 } : undefined })}
        />
        {compressor && (
          <>
            <MixControl
              channel={label}
              label="压缩阈值"
              value={compressor.thresholdDb}
              min={-48}
              max={0}
              step={0.1}
              unit="dB"
              disabled={inactive}
              change={(thresholdDb) => change({ compressor: { ...compressor, thresholdDb } })}
            />
            <MixControl
              channel={label}
              label="压缩比"
              value={compressor.ratio}
              min={1}
              max={20}
              step={0.1}
              unit="∶1"
              disabled={inactive}
              change={(ratio) => change({ compressor: { ...compressor, ratio } })}
            />
          </>
        )}
      </div>
      <div className="mix-processor">
        <MixControl
          channel={label}
          label="混响"
          value={mix.reverb ?? 0}
          min={0}
          max={100}
          step={1}
          unit="%"
          disabled={inactive}
          change={(reverb) => change({ reverb })}
        />
      </div>
      <div className="mix-processor">
        <Switch
          label="限幅器"
          value={limiterDb !== undefined}
          disabled={inactive}
          onChange={(enabled) => change({ limiterDb: enabled ? -1 : undefined })}
        />
        {limiterDb !== undefined && (
          <MixControl
            channel={label}
            label="限幅上限"
            value={limiterDb}
            min={-18}
            max={0}
            step={0.1}
            unit="dB"
            disabled={inactive}
            change={(limiterDb) => change({ limiterDb })}
          />
        )}
      </div>
    </section>
  );
}
