// 画面和联动原声共用轨道锁，原声菜单仅提供声音操作和画面定位。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Icon, IconButton, Popover, type SelectOption } from '@/components/ui';
import type { FloatingPoint } from '@/lib/floatingLayout';
import { navigateOptions } from '@/lib/optionNavigation';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import { trackAudible } from '@/pages/smartEdit/lib/timelineInteraction';
import type { TrackRow } from '@/pages/smartEdit/lib/timelineRows';
import TrackSettings from '@/pages/smartEdit/components/TrackHeader/components/TrackSettings';
import {
  audioSources,
  hasTrackAudio,
  trackMenu,
  type TrackDraft,
} from '@/pages/smartEdit/components/TrackHeader/lib/trackMenu';
import { useBindings } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';
import './style.css';

interface TrackHeaderProps {
  row: TrackRow;
  editing: MultitrackEditing;
  locked: boolean;
  visible: string[];
  onVoiceover?: (id: string) => void;
  onMixer?: (id: string) => void;
}

export default function TrackHeader({
  row,
  editing,
  locked,
  visible,
  onMixer,
  onVoiceover,
}: TrackHeaderProps) {
  const bindings = useBindings();
  const anchor = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{
    point?: FloatingPoint;
    panel?: TrackDraft['panel'];
    sources?: SelectOption[];
  }>();
  const { track, linked, badge } = row;
  const { t } = editing;
  useLayoutEffect(() => setMenu(undefined), [t, locked, track, row.id]);
  if (!track)
    return (
      <div className="track-label">
        <strong>{row.name}</strong>
      </div>
    );

  const video = row.kind === 'video';
  const name = linked ? '原声' : track.name.replace(/^(视频|音频) \d+$/, '$1');
  const label = `${badge} ${linked ? track.name + '原声' : track.name}`;
  const inactive = video ? track.hidden : !trackAudible(t, track);
  const headers = (selector: string) =>
    Array.from(anchor.current?.closest('.editor-tracks')?.querySelectorAll<HTMLElement>(selector) ?? []);
  // 片段只保存素材引用。打开和保存时从当前时间线的有声行读取真实轨道 ID。
  const readSources = () =>
    audioSources(
      t,
      track.id,
      headers('[data-audio-source]').map((header) => header.dataset)
    );
  const { lock, action, solo, sync, items, blocked } = trackMenu({
    track,
    linked,
    visible,
    editing,
    locked,
    onVoiceover,
    onMixer,
    configure: (panel) =>
      setMenu({ point: menu?.point, panel, sources: panel === 'sound' ? readSources() : undefined }),
    locate: () => {
      const target = headers('[data-video-header]').find((header) => header.dataset.videoHeader === track.id);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    },
  });
  function close() {
    setMenu(undefined);
    anchor.current?.focus({ preventScroll: true });
  }
  return (
    <>
      <div
        className="track-label timeline-channel"
        data-video-header={video ? track.id : undefined}
        data-audio-source={hasTrackAudio(t, row) ? track.id : undefined}
        data-badge={badge}
        title={label}
        role="group"
        tabIndex={0}
        aria-label={label}
        aria-haspopup="menu"
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const { clientX: x, clientY: y } = event;
          setMenu(x || y ? { point: { x, y } } : {});
        }}
        onKeyDown={(event) => {
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            event.preventDefault();
            event.stopPropagation();
            setMenu({});
          } else if (matchesKey(bindings.remove, event) || matchesKey(bindings.split, event)) {
            // 焦点在轨头时不对先前选中的片段动刀，保留撤销和保存快捷键。
            event.stopPropagation();
          }
        }}
      >
        <Button
          variant="bare"
          className="track-badge channel-sync"
          aria-label={label + ' · ' + sync.label}
          aria-pressed={track.syncLocked ?? 'mixed'}
          disabled={!sync.run}
          title={
            sync.reason ||
            (track.syncLocked === undefined
              ? '自动随动 · 主轨波纹时跟随空闲轨，点击开启同步锁'
              : track.syncLocked
                ? '同步锁开启 · 插入和波纹时随动，点击关闭'
                : '同步锁关闭 · 不跟随其他轨道，右键可恢复自动')
          }
          onClick={sync.run}
        >
          {badge}
          {track.syncLocked && <Icon name="link" size={11} />}
        </Button>
        <span className="timeline-track-name">{name}</span>
        <Button
          variant="bare"
          className="channel-toggle channel-lock"
          aria-label={label + ' · ' + lock.label}
          aria-pressed={Boolean(track.locked)}
          disabled={!lock.run}
          title={lock.reason || lock.label}
          onClick={lock.run}
        >
          <Icon name={track.locked ? 'trackLocked' : 'trackUnlocked'} size={14} />
        </Button>
        {!video && (
          <Button
            variant="bare"
            className="channel-toggle"
            aria-label={label + ' · ' + solo.label}
            aria-pressed={Boolean(track.solo)}
            disabled={!solo.run}
            title={solo.reason || solo.label}
            onClick={solo.run}
          >
            S
          </Button>
        )}
        <IconButton
          variant="bare"
          label={
            label + ' · ' + action.label + (!video && inactive && !track.muted ? '（其他轨道独奏中）' : '')
          }
          aria-pressed={video ? track.hidden : track.muted}
          icon={
            <Icon
              name={video ? (inactive ? 'eyeOff' : 'eye') : inactive ? 'volumeMuted' : 'volume'}
              size={15}
            />
          }
          disabled={!action.run}
          onClick={action.run}
        />
        <IconButton
          variant="bare"
          label={label + (linked ? ' · 联动原声轨道操作' : ' · 轨道操作')}
          ref={anchor}
          aria-expanded={Boolean(menu)}
          aria-haspopup="menu"
          icon={<Icon name={linked ? 'link' : 'more'} size={linked ? 13 : 16} />}
          onClick={() => setMenu(menu ? undefined : {})}
        />
      </div>
      <Popover
        key={menu?.panel ?? 'menu'}
        open={Boolean(menu)}
        anchor={anchor}
        anchorPoint={menu?.point}
        onClose={() => setMenu(undefined)}
        label={label + (menu?.panel ? '轨道设置' : '轨道操作')}
        width={menu?.panel ? 280 : 248}
        maxHeight={480}
        initialFocus={menu?.panel ? 'input' : undefined}
        className={menu?.panel ? undefined : 'timeline-menu track-menu'}
        role={menu?.panel ? 'dialog' : 'menu'}
      >
        {menu && (
          <>
            <div className="track-menu-title" title={label}>
              <strong>{label}</strong>
              {blocked && <span>{blocked}</span>}
            </div>
            {menu.panel ? (
              <TrackSettings
                panel={menu.panel}
                track={track}
                sources={menu.sources ?? []}
                onCancel={close}
                onSave={(changes) => {
                  if (blocked) return;
                  const trigger = 'duckUnder' in changes ? changes.duckUnder : track.duckUnder;
                  if (menu.panel === 'sound' && trigger) {
                    const sources = readSources();
                    if (!sources.some(({ value }) => value === trigger)) {
                      setMenu({ ...menu, sources });
                      return;
                    }
                  }
                  editing.updateTrack(track.id, changes);
                  close();
                }}
              />
            ) : (
              <div onKeyDown={(event) => navigateOptions(event, event.currentTarget)}>
                {items.map(({ label, reason, run }) => (
                  <Button
                    key={label}
                    role="menuitem"
                    variant="ghost"
                    size="sm"
                    disabled={!run}
                    aria-label={label}
                    aria-description={reason || undefined}
                    title={reason || undefined}
                    onClick={() => {
                      close();
                      run?.();
                    }}
                  >
                    {label}
                    {reason && reason !== blocked && <small>{reason}</small>}
                  </Button>
                ))}
              </div>
            )}
          </>
        )}
      </Popover>
    </>
  );
}
