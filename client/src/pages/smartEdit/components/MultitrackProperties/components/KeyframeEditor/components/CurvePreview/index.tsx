// 显示当前出段的数值或每秒速率，横轴使用工程时间，保持段在终点跳变。
import { memo, useMemo, useState } from 'react';
import { Button } from '@/components/ui';
import type { KeyframeChannel, KeyframePoint } from '@/domain/timeline';
import { parameters } from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes';
import { curveSamples } from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes/curveSamples';
import './style.css';

interface CurvePreviewProps {
  start: KeyframePoint;
  end: KeyframePoint;
  channel: KeyframeChannel;
  fps: number;
}

function CurvePreview({ start, end, channel, fps }: CurvePreviewProps) {
  const [speed, setSpeed] = useState(false);
  const { values, speeds } = useMemo(() => curveSamples(start, end, fps), [start, end, fps]);
  const samples = speed ? speeds : values;
  const { label, unit } = parameters[channel];
  const minimum = Math.min(...samples, speed ? 0 : start.value);
  const maximum = Math.max(...samples, speed ? 0 : start.value);
  const height = (value: number) =>
    maximum === minimum ? 50 : 95 - ((value - minimum) / (maximum - minimum)) * 90;
  const first = height(samples[0]);
  const last = height(samples[samples.length - 1]);
  const path =
    !speed && start.curve === 'hold'
      ? `M0 ${first} H100 V${last}`
      : samples.length === 1
        ? `M0 ${first} H100`
        : samples
            .map(
              (value, index) => `${index ? 'L' : 'M'}${(index * 100) / (samples.length - 1)} ${height(value)}`
            )
            .join(' ');
  const suffix = speed ? unit + '/秒' : unit;
  return (
    <div className="keyframe-graph">
      <div className="keyframe-graph-toolbar">
        <div role="group" aria-label="曲线显示">
          <Button variant="bare" size="sm" aria-pressed={!speed} onClick={() => setSpeed(false)}>
            数值图
          </Button>
          <Button variant="bare" size="sm" aria-pressed={speed} onClick={() => setSpeed(true)}>
            速度图
          </Button>
        </div>
        <span>
          {fps} fps · {Number(((end.frame - start.frame) / fps).toFixed(3))} 秒
        </span>
      </div>
      <svg
        role="img"
        aria-label={label + (speed ? '速度曲线' : '数值曲线')}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        {speed && <path className="keyframe-zero" d={`M0 ${height(0)} H100`} />}
        <path className="keyframe-graph-path" d={path} />
      </svg>
      <div className="keyframe-limits">
        {speed ? (
          <>
            <span>
              最低 {Number(Math.min(...speeds).toFixed(2))} {suffix}
            </span>
            <span>
              最高 {Number(Math.max(...speeds).toFixed(2))} {suffix}
            </span>
          </>
        ) : (
          <>
            <span>
              起点 {Number(start.value.toFixed(2))} {suffix}
            </span>
            <span>
              终点 {Number(end.value.toFixed(2))} {suffix}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

export default memo(CurvePreview);
