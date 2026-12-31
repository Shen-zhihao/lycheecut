// 为启动、任务和导出提供加载状态与进度反馈。
import { Button, BusyRegion, ProgressBar as UiProgressBar } from '@/components/ui';
import { useEffect, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import Icon from '@/components/Icon';
import type { Job } from '@/api';

export const processingStates = ['submitting', 'submitted', 'running'];
export function latestJob(local: Job | null, jobs: Job[]) {
  if (!local) return undefined;
  const polled = jobs.find((job) => job.id === local.id);
  if (!polled) return local;
  return Date.parse(local.updated_at || '') > Date.parse(polled.updated_at || '') ? local : polled;
}
export function percent(value?: number | null) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : undefined;
}
export function jobPercent(value?: number | null) {
  return value == null ? undefined : percent(value <= 1 ? value * 100 : value);
}
export function useDelayed(active: boolean, delay = 300) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(false);
    if (!active) return;
    const timer = setTimeout(() => setVisible(true), delay);
    return () => clearTimeout(timer);
  }, [active, delay]);
  return active && visible;
}

export function Spinner({ size = 18 }: { size?: 14 | 18 | 28 }) {
  return <span className={`loading-spinner spinner-${size}`} aria-hidden="true" />;
}
export function SoundWave() {
  return (
    <span className="loading-wave" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <i key={i} />
      ))}
    </span>
  );
}
export function PulseDot({ muted = false }: { muted?: boolean }) {
  return <span className={`loading-pulse${muted ? ' muted' : ''}`} aria-hidden="true" />;
}
export function BackgroundDot({ active }: { active: boolean }) {
  return useDelayed(active) ? <PulseDot /> : null;
}
export function Skeleton({
  shape = 'text',
}: {
  shape?: 'text' | 'short' | 'thumb' | 'asset' | 'tag' | 'title';
}) {
  return <span className={`loading-skeleton skeleton-${shape}`} aria-hidden="true" />;
}
export function SkeletonList({
  loading,
  kind = 'list',
}: {
  loading: boolean;
  kind?: 'list' | 'assets' | 'table' | 'stats';
}) {
  const visible = useDelayed(loading);
  if (!visible) return null;
  return (
    <div className={`loading-placeholder skeleton-layout-${kind}`} role="status" aria-label="正在读取内容">
      {Array.from({ length: kind === 'stats' || kind === 'assets' ? 4 : 3 }, (_, i) =>
        kind === 'assets' ? (
          <div key={i}>
            <Skeleton shape="asset" />
            <Skeleton />
            <Skeleton shape="short" />
          </div>
        ) : (
          <div className="skeleton-row" key={i}>
            {kind === 'list' && <Skeleton shape="thumb" />}
            <div>
              <Skeleton shape="title" />
              <Skeleton />
              <Skeleton shape="short" />
            </div>
            {kind === 'table' && <Skeleton shape="tag" />}
          </div>
        )
      )}
    </div>
  );
}
export function ProgressBar({
  value,
  active = true,
  label = false,
}: {
  value?: number | null;
  active?: boolean;
  tone?: 'primary' | 'run';
  label?: boolean;
}) {
  const current = percent(value);
  return (
    <UiProgressBar
      label={label ? (current == null ? '处理中' : Math.round(current) + '%') : ''}
      value={current}
      isIndeterminate={current == null}
      active={active}
    />
  );
}

export function FlowFrame({
  active,
  variant = 'card',
  className = '',
  children,
}: {
  active: boolean;
  variant?: 'card' | 'ai' | 'preview' | 'version';
  className?: string;
  children: ReactNode;
}) {
  const visible = useDelayed(active);
  return (
    <BusyRegion active={visible} className={`loading-flow flow-${variant} ${className}`}>
      <div className="flow-content">{children}</div>
    </BusyRegion>
  );
}

type BusyButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  busy?: boolean;
  showLoadingLabel?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void | Promise<unknown>;
};
export function BusyButton({
  busy = false,
  showLoadingLabel = false,
  onClick,
  disabled,
  children,
  className = '',
  ...props
}: BusyButtonProps) {
  const [pending, setPending] = useState(false);
  const working = busy || pending;
  const visible = useDelayed(working);
  return (
    <Button
      {...props}
      className={className}
      disabled={disabled || working}
      loading={visible}
      showLoadingLabel={showLoadingLabel}
      aria-busy={working}
      onClick={(event) => {
        const result = onClick?.(event);
        if (result && typeof result.then === 'function') {
          setPending(true);
          void result
            .finally(() => setPending(false))
            .catch(() => {
              /* app.run 展示业务错误。 */
            });
        }
      }}
    >
      {children}
    </Button>
  );
}
export function TaskIndicator({ status }: { status: string }) {
  const animated = useDelayed(status === 'queued' || processingStates.includes(status));
  if (status === 'queued') return animated ? <PulseDot muted /> : null;
  if (processingStates.includes(status)) return animated ? <Spinner /> : null;
  return (
    <Icon
      name={['failed', 'unknown', 'uncertain', 'needs_review', 'paused'].includes(status) ? 'alert' : 'video'}
    />
  );
}
export function BootScreen() {
  const visible = useDelayed(true);
  return (
    <div className="loading-boot" role="status" aria-label="正在启动 LycheeCut（荔剪）">
      {visible && (
        <div className="loading-boot-sequence">
          <div className="loading-boot-film" aria-hidden="true">
            <span className="loading-boot-sprockets loading-boot-sprockets-top" />
            <span className="loading-boot-sprockets loading-boot-sprockets-bottom" />
            <div className="loading-boot-film-frames">
              {Array.from({ length: 5 }, (_, frameIndex) => (
                <span className="loading-boot-film-frame" key={frameIndex} />
              ))}
            </div>
          </div>
          <img className="loading-boot-mark" src="/lycheecut.png" alt="" />
          <div className="loading-boot-copy">
            <strong>LycheeCut（荔剪）</strong>
            <span>LOCAL EDITING STUDIO</span>
          </div>
        </div>
      )}
    </div>
  );
}
