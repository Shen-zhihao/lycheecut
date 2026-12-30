// 在工程源帧编辑通道自动化，定位时由外层按时间映射换算回成片帧。
import { Button, Icon, IconButton, Switch } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { MixPoint, TimelineFps } from '@/domain/timeline';
import MixControl from '@/pages/smartEdit/components/AudioMixer/components/MixControl';
import {
  sampleMix,
  writePoint,
  type Channel,
  type MixChange,
} from '@/pages/smartEdit/components/AudioMixer/lib/mixer';

type Props = {
  channel: Channel;
  frame: number;
  duration: number;
  fps: TimelineFps;
  disabled: boolean;
  seek: (frame: number) => void;
  change: (patch: MixChange) => void;
};
export default function Automation({ channel, frame, duration, fps, disabled, seek, change }: Props) {
  const { mix, label } = channel;
  const points = mix.mixAutomation ?? [];
  const current = points.find((point) => point.frame === frame);
  const values = sampleMix(mix, frame);
  const full = points.length >= 64 && !current;
  function save(patch: Partial<MixPoint>) {
    change(writePoint(mix, { ...values, ...current, ...patch, frame }));
  }
  const x = (at: number) => (240 * at) / Math.max(1, duration - 1);
  const y = (gain: number) => 5 + (72 * (12 - gain)) / 72;
  const path = points.flatMap((point, i) => [
    ...(i > 0 && points[i - 1].curve === 'hold' ? [x(point.frame) + ',' + y(points[i - 1].gainDb)] : []),
    x(point.frame) + ',' + y(point.gainDb),
  ]);
  return (
    <div className="mix-tool">
      <div className="mix-tool-line">
        <strong>增益与声像</strong>
        <span>{points.length} / 64</span>
      </div>
      <svg className="mix-plot" viewBox="0 0 240 84" role="img" aria-label="通道增益自动化">
        {[0, -12, -24, -48].map((db) => (
          <line key={db} x1={0} x2={240} y1={y(db)} y2={y(db)} />
        ))}
        <polyline
          points={[
            '0,' + y(points[0]?.gainDb ?? values.gainDb),
            ...path,
            '240,' + y(points.at(-1)?.gainDb ?? values.gainDb),
          ].join(' ')}
        />
        {points.map((point) => (
          <circle
            key={point.frame}
            cx={x(point.frame)}
            cy={y(point.gainDb)}
            r={point === current ? 4 : 2.5}
          />
        ))}
        <line className="mix-cursor" x1={x(frame)} x2={x(frame)} y1={0} y2={84} />
      </svg>
      <div className="mix-tool-line">
        <time>{frameTime(frame, fps)}</time>
        <Button
          variant="ghost"
          size="sm"
          icon={<Icon name={current ? 'trash' : 'plus'} size={14} />}
          disabled={disabled || full}
          onClick={() =>
            current
              ? change({
                  mixAutomation:
                    points.length === 1 ? undefined : points.filter((point) => point !== current),
                })
              : save({})
          }
        >
          {current ? '删除关键帧' : '写入关键帧'}
        </Button>
      </div>
      {full && <p role="status">已达 64 个关键帧</p>}
      <MixControl
        label="自动化增益"
        channel={label}
        unit="dB"
        value={Number(values.gainDb.toFixed(2))}
        min={-60}
        max={12}
        step={0.1}
        disabled={disabled || full}
        change={(gainDb) => save({ gainDb })}
      />
      <MixControl
        label="自动化声像"
        channel={label}
        value={Number(values.pan.toFixed(1))}
        min={-100}
        max={100}
        step={1}
        disabled={disabled || full}
        change={(pan) => save({ pan })}
      />
      <Switch
        label="保持至下一点"
        value={current?.curve === 'hold'}
        disabled={disabled || !current}
        onChange={(on) => save({ curve: on ? 'hold' : 'linear' })}
      />
      {points.map((point) => (
        <div className="mix-tool-line" key={point.frame}>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={current === point}
            disabled={point.frame >= duration}
            onClick={() => seek(point.frame)}
          >
            {frameTime(point.frame, fps)}
          </Button>
          <small>
            {Number(point.gainDb.toFixed(1))} dB · {Math.round(point.pan)}
          </small>
          <IconButton
            label={'移除第 ' + point.frame + ' 帧'}
            variant="ghost"
            size="sm"
            icon={<Icon name="x" size={12} />}
            disabled={disabled}
            onClick={() =>
              change({
                mixAutomation: points.length === 1 ? undefined : points.filter((item) => item !== point),
              })
            }
          />
        </div>
      ))}
    </div>
  );
}
