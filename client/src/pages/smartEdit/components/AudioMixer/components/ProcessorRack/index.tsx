// 当前通道的处理器按信号顺序排列，旁通保留所有已设置的参数。
import { Button, Icon, IconButton, Switch } from '@/components/ui';
import { orderedProcessors, type ProcessorId } from '@/domain/timeline';
import MixControl from '@/pages/smartEdit/components/AudioMixer/components/MixControl';
import { canReset, type Channel, type MixChange } from '@/pages/smartEdit/components/AudioMixer/lib/mixer';
import './style.css';

interface ProcessorRackProps {
  channel: Channel;
  disabled: boolean;
  change: (change: MixChange) => void;
  openEq: () => void;
}

const labels: Record<ProcessorId, string> = {
  equalizer: '参数均衡',
  noiseReduction: '频谱降噪',
  dereverb: '去混响',
  deEss: '齿音抑制',
  compressor: '压缩器',
  reverb: '混响',
};
export default function ProcessorRack({ channel, disabled, change, openEq }: ProcessorRackProps) {
  const { label, mix } = channel;
  const { compressor, limiterDb, bypass } = mix;
  const inactive = disabled || !!bypass;
  const order = orderedProcessors(mix);
  function move(index: number, delta: number) {
    const next = order.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    change({ processorOrder: next });
  }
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
      {order.map((key, index) => {
        const label = labels[key];
        const off = !!mix.disabledProcessors?.includes(key);
        const blocked = inactive || off;
        return (
          <div className="mix-processor" key={key} data-off={off || undefined}>
            <div className="mix-tool-line mix-order">
              <span>{String(index + 1).padStart(2, '0')}</span>
              <IconButton
                size="sm"
                variant="ghost"
                label={'旁通' + label}
                aria-pressed={off}
                icon={<Icon name={off ? 'volumeMuted' : 'volume'} size={14} />}
                disabled={inactive}
                onClick={() => {
                  const changes = (mix.disabledProcessors ?? []).filter((item) => item !== key);
                  if (!off) changes.push(key);
                  change({ disabledProcessors: changes.length ? changes : undefined });
                }}
              />
              <IconButton
                size="sm"
                variant="ghost"
                label={'上移' + label}
                className="mix-up"
                icon={<Icon name="chevD" size={13} />}
                disabled={inactive || index === 0}
                onClick={() => move(index, -1)}
              />
              <IconButton
                size="sm"
                variant="ghost"
                label={'下移' + label}
                icon={<Icon name="chevD" size={13} />}
                disabled={inactive || index === order.length - 1}
                onClick={() => move(index, 1)}
              />
            </div>
            {key === 'equalizer' && (
              <Button
                variant="ghost"
                size="sm"
                className="mix-eq-open"
                label={mix.equalizer ? '参数均衡 · ' + mix.equalizer.bands.length + ' 段' : '参数均衡'}
                icon={<Icon name="chart" size={15} />}
                onClick={openEq}
              />
            )}
            {(key === 'noiseReduction' || key === 'dereverb') && (
              <MixControl
                channel={channel.label}
                label={label}
                value={mix[key] ?? 0}
                min={0}
                max={100}
                step={1}
                unit="%"
                disabled={blocked}
                change={(value) => change({ [key]: value })}
              />
            )}
            {key === 'deEss' && (
              <MixControl
                channel={channel.label}
                label="齿音抑制"
                value={mix.deEss ?? 0}
                min={0}
                max={100}
                step={1}
                unit="%"
                disabled={blocked}
                change={(deEss) => change({ deEss })}
              />
            )}
            {key === 'compressor' && (
              <>
                <Switch
                  label="压缩器"
                  value={!!compressor}
                  disabled={blocked}
                  onChange={(enabled) =>
                    change({ compressor: enabled ? { thresholdDb: -18, ratio: 3 } : undefined })
                  }
                />
                {compressor && (
                  <>
                    <MixControl
                      channel={channel.label}
                      label="压缩阈值"
                      value={compressor.thresholdDb}
                      min={-48}
                      max={0}
                      step={0.1}
                      unit="dB"
                      disabled={blocked}
                      change={(thresholdDb) => change({ compressor: { ...compressor, thresholdDb } })}
                    />
                    <MixControl
                      channel={channel.label}
                      label="压缩比"
                      value={compressor.ratio}
                      min={1}
                      max={20}
                      step={0.1}
                      unit="∶1"
                      disabled={blocked}
                      change={(ratio) => change({ compressor: { ...compressor, ratio } })}
                    />
                  </>
                )}
              </>
            )}
            {key === 'reverb' && (
              <MixControl
                channel={channel.label}
                label="混响"
                value={mix.reverb ?? 0}
                min={0}
                max={100}
                step={1}
                unit="%"
                disabled={blocked}
                change={(reverb) => change({ reverb })}
              />
            )}
          </div>
        );
      })}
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
