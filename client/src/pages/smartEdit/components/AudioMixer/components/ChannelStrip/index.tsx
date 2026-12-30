// 轨道和主输出共用声像、增益与实测电平表，联动原声只操作所属视频轨的声音。
import { Button, Icon } from '@/components/ui';
import type { TimelineFps } from '@/domain/timeline';
import MixControl from '@/pages/smartEdit/components/AudioMixer/components/MixControl';
import {
  decibels,
  meterAt,
  sampleMix,
  type Channel,
  type MeterData,
  type MixChange,
} from '@/pages/smartEdit/components/AudioMixer/lib/mixer';
import './style.css';

interface ChannelStripProps {
  channel: Channel;
  selected: boolean;
  disabled: boolean;
  frame: number;
  sourceFrame: number;
  fps: TimelineFps;
  data?: MeterData;
  loading: boolean;
  select: () => void;
  inspect: () => void;
  change: (change: MixChange) => void;
}

function dbText(value: number) {
  return value === -Infinity ? '−∞' : (value > 0 ? '+' : '') + value.toFixed(1);
}

function meterHeight(db: number) {
  return Math.max(0, Math.min(100, ((db + 60) * 100) / 66)) + '%';
}

export default function ChannelStrip({
  channel,
  selected,
  disabled,
  frame,
  sourceFrame,
  fps,
  data,
  loading,
  select,
  inspect,
  change,
}: ChannelStripProps) {
  const { id, name, label, badge, mix, track, inactive } = channel;
  const sample = meterAt(data, frame, fps);
  const overload = sample && Math.max(sample.holdLeft, sample.holdRight) > 1;
  const state = track?.locked
    ? '已锁定'
    : inactive ||
      (loading
        ? '测量中'
        : !sample
          ? '无电平数据'
          : !data?.signal
            ? '整段静音'
            : overload
              ? '峰值过载'
              : '峰值 dBFS');
  const automation = !!mix.mixAutomation?.length;
  const fader = sampleMix(mix, sourceFrame);
  const processors = [
    mix.equalizer,
    mix.noiseReduction,
    mix.dereverb,
    mix.compressor,
    mix.deEss,
    mix.reverb,
    mix.limiterDb !== undefined,
  ].filter(Boolean).length;
  return (
    <section
      className="mix-strip"
      aria-label={label + ' 通道'}
      data-master={id === null || undefined}
      data-bus={channel.bus ? true : undefined}
      data-selected={selected || undefined}
      data-channel-id={id ?? undefined}
      onFocusCapture={select}
      onClick={select}
    >
      <Button
        className="mix-name"
        variant="bare"
        aria-label={'选择通道 ' + label}
        title={label}
        aria-pressed={selected}
      >
        <strong>{badge}</strong>
        <span>{name}</span>
      </Button>
      <div className="mix-routing">
        <Button
          variant="bare"
          className="mix-mute"
          aria-label={label + ' 静音'}
          aria-pressed={!!mix.muted}
          disabled={disabled}
          onClick={() => change({ muted: !mix.muted })}
        >
          {mix.muted ? '已静音' : track || channel.bus ? '静音' : '全部静音'}
        </Button>
        {track && (
          <Button
            variant="bare"
            className="mix-solo"
            aria-label={label + ' 独奏'}
            aria-pressed={!!track.solo}
            disabled={disabled}
            onClick={() => change({ solo: !track.solo })}
          >
            {track.solo ? '独奏中' : '独奏'}
          </Button>
        )}
      </div>
      <MixControl
        channel={label}
        label="声像"
        value={Number(fader.pan.toFixed(1))}
        min={-100}
        max={100}
        step={1}
        disabled={disabled || automation}
        change={(pan) => change({ pan })}
      />
      <div className="mix-meter-state" data-overload={overload || undefined}>
        {state}
      </div>
      <MixControl
        channel={label}
        label="增益"
        unit="dB"
        value={Number(fader.gainDb.toFixed(2))}
        min={-60}
        max={12}
        step={0.1}
        disabled={disabled || automation}
        vertical
        change={(gainDb) => change({ gainDb })}
      >
        <div className="mix-meter-pair" aria-label={label + ' 立体声电平'} role="group">
          <div className="mix-db-scale" aria-hidden="true">
            {[0, -12, -24, -36, -48].map((db) => (
              <span key={db} style={{ bottom: meterHeight(db) }}>
                {db}
              </span>
            ))}
          </div>
          {(['L', 'R'] as const).map((side) => {
            const level = sample && decibels(side === 'L' ? sample.left : sample.right);
            const hold = sample && decibels(side === 'L' ? sample.holdLeft : sample.holdRight);
            const description =
              level === undefined || hold === undefined
                ? '无电平数据'
                : `${dbText(level)} dBFS，峰值保持 ${dbText(hold)} dBFS`;
            return (
              <div
                key={side}
                className="mix-meter"
                role={level === undefined ? 'group' : 'meter'}
                aria-label={label + ' ' + side + ' 电平'}
                aria-valuemin={level === undefined ? undefined : -60}
                aria-valuemax={level === undefined ? undefined : 6}
                aria-valuenow={level === undefined ? undefined : Math.max(-60, Math.min(6, level))}
                aria-valuetext={description}
                title={side + ' · ' + description}
              >
                <b>{side}</b>
                <div className="mix-meter-well">
                  {level !== undefined && <span style={{ height: meterHeight(level) }} />}
                  {hold !== undefined && hold > -60 && (
                    <i data-over={hold > 0 || undefined} style={{ bottom: meterHeight(hold) }} />
                  )}
                </div>
                <span data-over={(level !== undefined && level > 0) || undefined}>
                  {level === undefined ? '—' : dbText(level)}
                </span>
              </div>
            );
          })}
        </div>
      </MixControl>
      <Button
        size="sm"
        variant="ghost"
        className="mix-process"
        aria-label={label + ' 处理器'}
        aria-pressed={selected}
        icon={<Icon name="gear" size={14} />}
        onClick={inspect}
      >
        <span>
          {automation ? '自动化中' : mix.bypass ? '已旁通' : processors ? `处理器 · ${processors}` : '处理器'}
        </span>
      </Button>
    </section>
  );
}
