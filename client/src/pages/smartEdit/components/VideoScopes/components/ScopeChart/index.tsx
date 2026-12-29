// 随面板尺寸重绘当前图表，标注采样帧及黑白场阈值。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Icon } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  histogramChannels,
  scopeViews,
  type HistogramChannel,
  type ScopeView,
} from '@/pages/smartEdit/components/VideoScopes/data/scopeViews';
import { drawScope } from '@/pages/smartEdit/components/VideoScopes/lib/drawScope';
import { samples, type ScopeSignal } from '@/pages/smartEdit/components/VideoScopes/lib/scopeSignal';

function percentage(count: number) {
  const percent = (100 * count) / samples;
  return percent > 0 && percent < 0.1 ? '<0.1%' : percent.toFixed(1) + '%';
}

export function ScopeChart({
  id,
  view,
  fps,
  signal,
  message,
}: {
  id: string;
  view: ScopeView;
  fps: number;
  signal?: ScopeSignal;
  message: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [channel, setChannel] = useState<HistogramChannel>('RGB');
  const mode = scopeViews.find((item) => item.value === view);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(() => drawScope(element, view, channel, signal));
    observer.observe(element);
    return () => observer.disconnect();
  }, [signal, view, channel]);
  const channels = signal
    ? ['R', 'G', 'B'].filter((_, index) => signal.histogram[index * 256 + 255] > 0)
    : [];
  const warning = signal && (signal.white > 0 || channels.length > 0);
  return (
    <section id={id} role="tabpanel" aria-label={mode?.label} className="video-scope-chart">
      <div className="video-scope-plot">
        <div className="video-scope-scale">
          <span>{mode?.scale}</span>
          {signal && <time>取样 {frameTime(signal.frame, fps)}</time>}
        </div>
        <canvas ref={canvas} role="img" aria-label={mode?.scale} />
        {view === 'histogram' && (
          <div className="video-scope-channels" role="group" aria-label="直方图通道">
            {histogramChannels.map((name) => (
              <Button
                key={name}
                size="sm"
                variant="bare"
                label={name}
                aria-pressed={channel === name}
                onClick={() => setChannel(name)}
              />
            ))}
          </div>
        )}
        {!signal && <span role="status">{message}</span>}
      </div>
      <dl className="video-scope-readings">
        <div>
          <dt>亮度范围</dt>
          <dd>{signal ? signal.low + '–' + signal.high + ' IRE' : '—'}</dd>
        </div>
        <div>
          <dt>
            黑场 <span>≤ 1 IRE</span>
          </dt>
          <dd>{signal ? percentage(signal.black) : '—'}</dd>
        </div>
        <div>
          <dt>
            白场 <span>≥ 99 IRE</span>
          </dt>
          <dd>{signal ? percentage(signal.white) : '—'}</dd>
        </div>
      </dl>
      <p className="video-scope-warning" data-warning={warning}>
        {warning ? (
          <>
            <Icon name="alert" size={14} />
            {signal.white > 0 ? '亮部溢出风险' : '通道触顶'}
            {channels.length > 0 && ' · ' + channels.join(' / ') + ' 达到 255'}
          </>
        ) : signal ? (
          '亮部余量约 ' + (100 - signal.high) + ' IRE'
        ) : (
          '采样后显示亮部余量或触顶提醒'
        )}
      </p>
    </section>
  );
}
