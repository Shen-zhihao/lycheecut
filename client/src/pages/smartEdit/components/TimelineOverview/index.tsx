// 按实际片段时间绘制简览，拖动时复用当前播放器定位。
import { useMemo, useState, type CSSProperties } from 'react';
import { frameTime, type EditorPlayback } from '@/hooks/useEditorPlayback';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { timelineRows } from '@/pages/smartEdit/lib/timelineRows';
import MediaVisuals from '@/pages/smartEdit/components/MediaVisuals';
import './style.css';

type OverviewProps = { app: EditorController; playback: EditorPlayback; script: boolean; enabled: boolean };
export default function TimelineOverview({ app, playback, script, enabled }: OverviewProps) {
  const timeline = app.timeline;
  const fps = timeline?.fps ?? 30;
  const [scrub, setScrub] = useState<number>();
  const rows = useMemo(
    () => (timeline ? timelineRows(timeline, app.assets, app.timeMap, '') : []),
    [timeline, app.assets, app.timeMap]
  );
  const video = rows.filter((row) => row.kind === 'video' && !row.track?.hidden && row.items.length).at(-1);
  const sound = rows.filter((row) => row.kind === 'audio' && row.items.length && !row.track?.muted);
  const solo = rows.some((row) => row.track?.solo);
  const audible = timeline?.master?.muted
    ? []
    : sound
        .filter((row) => !solo || row.track?.solo)
        .map((row) => ({
          ...row,
          items: row.items.filter((item) => !item.clip?.disabled && !item.clip?.audioMuted),
        }))
        .filter((row) => row.items.length);
  const voice = audible.find((row) => row.linked && row.track === video?.track) ?? audible[0];
  const duration = app.timeMap.duration;
  const end = Math.max(0, Math.ceil(duration * fps) - 1);
  const frame = Math.min(end, scrub ?? playback.state.target ?? playback.state.frame);
  const lanes = [...((!script || !voice) && video ? [video] : []), ...(voice ? [voice] : [])];
  if (
    !timeline ||
    !(timeline.clips.length || timeline.nested?.length || timeline.graphics?.length) ||
    !duration
  )
    return null;
  function commit(value: number) {
    setScrub(undefined);
    if (playback.state.ready) playback.seek(value);
  }
  return (
    <div
      className="overview"
      data-wave={!!voice}
      data-script={script}
      style={{ '--at': (100 * frame) / Math.max(1, end) + '%' } as CSSProperties}
    >
      {lanes.map((row) => (
        <div key={row.id} className={'overview-' + row.kind} aria-hidden="true">
          {row.items.map((item) => {
            const length = item.end - item.start;
            if (length <= 0 || item.clip?.disabled) return null;
            const sourceStart = app.timeMap.toSource(item.start);
            const span = app.timeMap.toSource(item.end) - sourceStart;
            const slices = Math.max(1, Math.ceil(span / 590));
            return (
              <div
                className="overview-fragment"
                data-motion-clip={item.id}
                data-motion-lane={row.kind}
                key={item.id}
                style={{ left: (100 * item.start) / duration + '%', width: (100 * length) / duration + '%' }}
              >
                {Array.from({ length: slices }, (_, idx) => {
                  const first = app.timeMap.toOutput(sourceStart + (span * idx) / slices);
                  const last = app.timeMap.toOutput(sourceStart + (span * (idx + 1)) / slices);
                  return (
                    <div
                      key={idx}
                      className="overview-piece"
                      style={{ width: (100 * (last - first)) / length + '%' }}
                    >
                      <MediaVisuals
                        item={item}
                        kind={row.kind}
                        px={Math.min(1800 / duration, 600)}
                        start={first}
                        end={last}
                        enabled={enabled}
                        paused={playback.state.playing || scrub !== undefined}
                        compact
                      />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      ))}
      {timeline.nested?.map((instance) => {
        if (instance.disabled) return null;
        const start = app.timeMap.toOutput(instance.start / fps);
        const end = app.timeMap.toOutput((instance.start + instance.duration) / fps);
        return (
          <span
            key={'sequence-' + instance.id}
            className="overview-fragment overview-sequence"
            style={{ left: (100 * start) / duration + '%', width: (100 * (end - start)) / duration + '%' }}
          >
            {app.timelineBook.tabs.find((tab) => tab.id === instance.sourceId)?.name}
          </span>
        );
      })}
      {script &&
        app.editing.captions.map((c) => (
          <i
            key={c.id}
            className="overview-break"
            data-motion-clip={c.id}
            data-motion-lane="caption"
            style={{ left: (100 * app.timeMap.toOutput(c.start)) / duration + '%' }}
          />
        ))}
      {timeline.markers?.map((marker) => (
        <i
          key={marker.id}
          className="overview-marker"
          style={{
            left: (100 * app.timeMap.toOutput(marker.frame / fps)) / duration + '%',
            backgroundColor: marker.color,
          }}
        />
      ))}
      <div className="overview-head" aria-hidden="true" />
      {scrub !== undefined && (
        <span className="overview-time" data-before={frame > end / 2 || undefined} aria-hidden="true">
          {frameTime(frame, fps)}
        </span>
      )}
      <input
        type="range"
        aria-label="简览播放头"
        aria-valuetext={frameTime(frame, fps)}
        value={frame}
        min={0}
        max={end}
        step={1}
        disabled={!playback.state.ready}
        onPointerDown={(event) => {
          playback.command('pause');
          event.currentTarget.setPointerCapture(event.pointerId);
          setScrub(frame);
        }}
        onChange={(event) => {
          if (scrub === undefined) commit(event.currentTarget.valueAsNumber);
          else setScrub(event.currentTarget.valueAsNumber);
        }}
        onPointerUp={(event) => commit(event.currentTarget.valueAsNumber)}
        onPointerCancel={() => setScrub(undefined)}
        onLostPointerCapture={() => setScrub(undefined)}
        onKeyDown={(e) => e.stopPropagation()}
      />
    </div>
  );
}
