// 同步监看两至四路机位，实时记录画面剪点，保留主机位连续原声。
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Icon, IconButton, Input } from '@/components/ui';
import type { TimelineFps } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { LocalAsset } from '@/native';
import { useMulticamPlayback } from '@/pages/smartEdit/components/MulticamMonitor/hooks/useMulticamPlayback';
import {
  editCut,
  monitorSources,
  validCuts,
  type MonitorSource,
} from '@/pages/smartEdit/components/MulticamMonitor/lib/multicam';
import './style.css';

export type MulticamAngle = { slot: string; asset: LocalAsset; inFrame: number };
export type MulticamCut = { frame: number; slot: string };
type MulticamMonitorProps = {
  angles: MulticamAngle[];
  workspaceId: string;
  fps: TimelineFps;
  duration: number;
  master: string;
  cuts: MulticamCut[];
  onChange: (cuts: MulticamCut[]) => void;
  onReadyChange?: (ready: boolean) => void;
  locked: boolean;
};

export default function MulticamMonitor(props: MulticamMonitorProps) {
  const { angles, workspaceId, fps, duration, master, cuts } = props;
  const sources = useMemo(
    () => monitorSources({ angles, workspaceId, fps, duration, master }),
    [angles, workspaceId, fps, duration, master]
  );
  const invalid = typeof sources === 'string' || !validCuts(cuts, angles, duration);
  const unavailable = useEffectEvent(() => props.onReadyChange?.(false));
  useLayoutEffect(() => {
    if (invalid) unavailable();
  }, [invalid]);
  if (invalid)
    return <p role="alert">{typeof sources === 'string' ? sources : '剪点与当前机位或共同区间不匹配。'}</p>;
  const key = JSON.stringify([
    workspaceId,
    fps,
    duration,
    master,
    sources.map(({ slot, url, inFrame, muted }) => [slot, url, inFrame, muted]),
  ]);
  return <MonitorSession key={key} {...props} sources={sources} />;
}

function MonitorSession({
  sources,
  master,
  fps,
  duration,
  cuts,
  onChange,
  onReadyChange,
  locked,
}: Omit<MulticamMonitorProps, 'angles' | 'workspaceId'> & { sources: MonitorSource[] }) {
  const root = useRef<HTMLElement>(null);
  const [full, setFull] = useState(false);
  const playback = useMulticamPlayback({ sources, master, fps, duration, cuts, locked });
  const { active, frame, position, playing, status, primary } = playback;
  const silent = sources[primary].muted;
  const reportReady = useEffectEvent((ready: boolean) => onReadyChange?.(ready));
  const available = status === 'ready' && !playback.playError;
  useLayoutEffect(() => {
    reportReady(available);
    // 进入监看后原按钮禁用，浏览器可能将焦点移到弹窗外的 body。
    const monitor = root.current!;
    const document = monitor.ownerDocument;
    if (available && document.activeElement === document.body && monitor.closest('dialog:modal'))
      monitor.focus({ preventScroll: true });
  }, [available]);
  useLayoutEffect(() => () => reportReady(false), []);
  const disabled = locked || status !== 'ready';
  const current = cuts[position];
  const previous = frame === current.frame ? cuts[position - 1] : current;
  const next = cuts[position + 1];

  function change(slot?: string) {
    const at = playback.currentFrame();
    if (at === undefined || (slot === undefined && playing)) return;
    const edited = editCut(cuts, slot === undefined ? current.frame : at, slot);
    setFull(!edited);
    if (edited && edited !== cuts) onChange(edited);
  }

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      disabled ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      !/^[1-4]$/u.test(event.key)
    )
      return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        'input:not([type="range"]),select,textarea,[contenteditable="true"],[role="textbox"],[role="combobox"],[data-popup-layer]'
      ) ||
      target.ownerDocument.querySelector('[data-popup-layer]')
    )
      return;
    const selected = sources[Number(event.key) - 1];
    if (!selected) return;
    event.preventDefault();
    event.stopPropagation();
    change(selected.slot);
  });
  useLayoutEffect(() => {
    const container = root.current!.closest('dialog') ?? root.current!;
    container.addEventListener('keydown', keyDown);
    return () => container.removeEventListener('keydown', keyDown);
  }, []);
  const marks = useMemo(
    () =>
      cuts
        .slice(1)
        .map((cut) => <i key={cut.frame} style={{ left: (cut.frame / (duration - 1)) * 100 + '%' }} />),
    [cuts, duration]
  );
  return (
    <section
      className="multicam-monitor"
      aria-label="多机位监看"
      data-editor-shortcuts="off"
      ref={root}
      tabIndex={-1}
    >
      <div className="multicam-stage" data-count={sources.length}>
        <div className="multicam-grid" ref={playback.grid} role="group" aria-label="切换机位">
          {sources.map(({ slot, asset, muted }, index) => (
            <Button
              key={slot}
              className="multicam-angle"
              variant="bare"
              title={asset.name}
              aria-label={'切到机位 ' + (index + 1) + ' ' + asset.name}
              aria-keyshortcuts={String(index + 1)}
              aria-pressed={active === index}
              disabled={disabled}
              onClick={() => change(slot)}
            >
              <video
                {...playback.mediaEvents(index)}
                muted={muted}
                preload="auto"
                playsInline
                disablePictureInPicture
                disableRemotePlayback
                aria-hidden="true"
              />
              <span className="multicam-caption">
                <kbd>{index + 1}</kbd>
                <span>{asset.name}</span>
                {slot === master && <Icon name={silent ? 'volumeMuted' : 'volume'} size={14} />}
              </span>
            </Button>
          ))}
        </div>
        <div className="multicam-program" aria-busy={status === 'loading' || status === 'seeking'}>
          <canvas ref={playback.canvas} role="img" aria-label={'主画面 · 机位 ' + (active + 1)} />
          <span className="multicam-caption">
            <strong>主画面 {active + 1}</strong>
            <span>{sources[active].asset.name}</span>
          </span>
          {(status === 'error' || status === 'loading') && (
            <span className="multicam-status" role={status === 'error' ? 'alert' : 'status'}>
              {status === 'error' ? '机位视频无法播放，请检查素材或同步范围。' : '正在同步画面…'}
            </span>
          )}
        </div>
      </div>
      <div className="multicam-transport">
        <div className="multicam-controls">
          <IconButton
            size="sm"
            label="上一帧"
            icon={<Icon name="frameLeft" />}
            disabled={disabled || !frame}
            onClick={() => playback.seek(frame - 1)}
          />
          <IconButton
            size="sm"
            variant="primary"
            label={playing ? '暂停多机位' : '播放多机位'}
            icon={<Icon name={playing ? 'pause' : 'play'} />}
            disabled={!playing && disabled}
            onClick={playback.toggle}
          />
          <IconButton
            size="sm"
            label="下一帧"
            icon={<Icon name="frameRight" />}
            disabled={disabled || frame === duration - 1}
            onClick={() => playback.seek(frame + 1)}
          />
        </div>
        <div className="multicam-scrub">
          <Input
            type="range"
            min={0}
            step={1}
            max={duration - 1}
            value={frame}
            aria-label="多机位位置"
            aria-valuetext={frameTime(frame, fps)}
            disabled={locked || status === 'loading' || status === 'error' || duration === 1}
            onChange={(event) => playback.seek(event.currentTarget.valueAsNumber)}
          />
          <div aria-hidden="true">{marks}</div>
        </div>
        <time aria-label="监看时码" title={'总时长 ' + frameTime(duration, fps)}>
          {frameTime(frame, fps)}
          <span> / {frameTime(duration, fps)}</span>
        </time>
      </div>
      <div className="multicam-edit">
        <span className="multicam-sound">
          <Icon name={silent ? 'volumeMuted' : 'volume'} size={14} />
          {silent ? '全静音' : '主声 ' + (primary + 1)}
        </span>
        <div className="multicam-controls" role="group" aria-label="剪点">
          <span>
            剪点 {position + 1}/{cuts.length}
          </span>
          <IconButton
            size="sm"
            variant="ghost"
            label="上一个剪点"
            icon={<Icon name="prevEdit" />}
            disabled={disabled || !previous}
            onClick={() => playback.seek(previous.frame)}
          />
          <Button
            size="sm"
            aria-label="定位当前剪点"
            title="定位当前剪点"
            disabled={disabled}
            onClick={() => playback.seek(current.frame)}
          >
            <time>{frameTime(current.frame, fps)}</time>
          </Button>
          <IconButton
            size="sm"
            variant="ghost"
            label="下一个剪点"
            icon={<Icon name="nextEdit" />}
            disabled={disabled || !next}
            onClick={() => playback.seek(next.frame)}
          />
          <IconButton
            size="sm"
            variant="ghost"
            label="删除当前剪点"
            icon={<Icon name="trash" />}
            disabled={disabled || playing || position === 0}
            onClick={() => change()}
          />
        </div>
      </div>
      {full && <p role="status">已达 500 个剪点，请先删除剪点。</p>}
      {playback.playError && <p role="alert">播放中断，请重新播放。</p>}
    </section>
  );
}
