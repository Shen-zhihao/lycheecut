// 标尺标记可按名称定位，在原位编辑名称和颜色；密集时仍可用列表逐个选择。
import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Input, Popover } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import { markerColors, type TimelineMarker } from '@/pages/smartEdit/lib/timelineInteraction';
import './style.css';

interface TimelineMarkersProps {
  editing: MultitrackEditing;
  markers: { marker: TimelineMarker; x: number; outputFrame: number }[];
  locked: boolean;
  activeId?: string;
  choose: (marker?: TimelineMarker) => void;
}

function MarkerForm({
  marker,
  save,
  remove,
  close,
}: {
  marker: TimelineMarker;
  save: (label: string, color: string) => void;
  remove: () => void;
  close: () => void;
}) {
  const [label, setLabel] = useState(marker.label);
  const [color, setColor] = useState(marker.color);
  return (
    <form
      className="timeline-marker-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (label.trim()) save(label.trim(), color);
      }}
    >
      <label>
        标记名称
        <Input value={label} onChange={(event) => setLabel(event.target.value)} required maxLength={80} />
      </label>
      <div role="group" aria-label="标记颜色">
        {markerColors.map((item) => (
          <Button
            key={item.color}
            variant="bare"
            aria-label={item.name + '色'}
            style={{ backgroundColor: item.color }}
            aria-pressed={item.color === color}
            onClick={() => setColor(item.color)}
          >
            {item.color === color && <Icon name="check" size={14} />}
          </Button>
        ))}
      </div>
      <footer>
        <Button variant="destructive" size="sm" onClick={remove}>
          删除标记
        </Button>
        <Button variant="ghost" size="sm" onClick={close}>
          取消
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={!label.trim()}>
          保存
        </Button>
      </footer>
    </form>
  );
}

export default function TimelineMarkers({
  editing,
  markers,
  locked,
  activeId,
  choose,
}: TimelineMarkersProps) {
  const list = useRef<HTMLButtonElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (locked || !markers.length) setOpen(false);
  }, [locked, markers.length]);
  const active = markers.find((item) => item.marker.id === activeId)?.marker;
  const close = () => {
    choose();
    anchor.current?.focus({ preventScroll: true });
  };
  const fps = editing.t.fps;
  return (
    <>
      <div className="track-label ruler-label">
        <span>{fps} fps</span>
        {markers.length > 0 && (
          <Button
            variant="bare"
            ref={list}
            aria-label="标记列表"
            aria-expanded={open}
            disabled={locked}
            onClick={() => setOpen(!open)}
          >
            标记 {markers.length}
            <Icon name="chevD" size={12} />
          </Button>
        )}
      </div>
      <Popover
        anchor={list}
        open={open && !locked && markers.length > 0}
        onClose={() => setOpen(false)}
        label="标记列表"
        role="menu"
        className="timeline-menu"
        width={264}
      >
        {markers.map(({ marker, outputFrame }) => (
          <Button
            key={marker.id}
            role="menuitem"
            variant="ghost"
            size="sm"
            className="timeline-marker-link"
            onClick={() => {
              setOpen(false);
              choose(marker);
            }}
          >
            <span style={{ color: marker.color }}>
              <Icon name="bookmark" size={13} />
            </span>
            <span>{marker.label}</span>
            <small>{frameTime(outputFrame, fps)}</small>
          </Button>
        ))}
      </Popover>
      <div className="timeline-marker-flags">
        {markers.map(({ marker, x, outputFrame }, index) => {
          const title = marker.label + ' · ' + frameTime(outputFrame, fps);
          const next = markers[index + 1];
          return (
            <Button
              variant="bare"
              key={marker.id}
              ref={active === marker ? anchor : undefined}
              className="timeline-marker-flag"
              disabled={locked}
              aria-label={'定位并编辑标记 · ' + title}
              aria-expanded={active === marker}
              title={title}
              style={{
                left: x,
                color: marker.color,
                maxWidth: next ? Math.max(10, Math.min(148, next.x - x - 2)) : 148,
              }}
              onClick={() => choose(active === marker ? undefined : marker)}
            >
              <span>{marker.label}</span>
            </Button>
          );
        })}
      </div>
      <Popover
        open={Boolean(active) && !locked}
        anchor={anchor}
        onClose={() => choose()}
        label="编辑标记"
        initialFocus="input"
        width={256}
      >
        {active && (
          <MarkerForm
            key={active.id}
            marker={active}
            close={close}
            remove={() => {
              editing.editMarker(active.id);
              choose();
              list.current?.focus();
            }}
            save={(label, color) => {
              editing.editMarker(active.id, { label, color });
              close();
            }}
          />
        )}
      </Popover>
    </>
  );
}
