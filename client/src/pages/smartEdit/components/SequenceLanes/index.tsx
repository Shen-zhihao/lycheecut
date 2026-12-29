// 按叠放顺序展示嵌套序列轨道，拖动时预览源帧区间，松开后一次写回。
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Button, Icon, IconButton } from '@/components/ui';
import type { SequenceInstance, TimelineFps } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { SequenceChoice } from '@/pages/smartEdit/components/SequencePanel';
import {
  dragSequence,
  sequenceProblem,
  type SequenceEdge,
} from '@/pages/smartEdit/components/SequencePanel/lib/sequenceEditing';
import { extendedOutput, type TimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import './style.css';

interface SequenceLanesProps {
  instances: SequenceInstance[];
  choices: SequenceChoice[];
  map: TimeMap;
  fps: TimelineFps;
  pxSec: number;
  locked: boolean;
  onChange: (next: SequenceInstance[]) => void;
  onSelect: (id: string) => void;
  onEnter: (sourceId: string) => void;
}

type Drag = { pointer: number; x: number; instance: SequenceInstance; edge: SequenceEdge };

export default function SequenceLanes({
  instances,
  choices,
  map,
  fps,
  pxSec,
  locked,
  onChange,
  onSelect,
  onEnter,
}: SequenceLanesProps) {
  const drag = useRef<Drag | undefined>(undefined);
  const ignoreClick = useRef(false);
  const pendingSelect = useRef<number | undefined>(undefined);
  const [draft, setDraft] = useState<SequenceInstance>();

  function clearSelectionTimer() {
    window.clearTimeout(pendingSelect.current);
    pendingSelect.current = undefined;
  }
  function cancel() {
    clearSelectionTimer();
    if (drag.current) ignoreClick.current = true;
    drag.current = undefined;
    setDraft(undefined);
  }
  useLayoutEffect(() => {
    cancel();
    return clearSelectionTimer;
  }, [instances, locked, map, fps, pxSec]);

  function update(event: PointerEvent<HTMLButtonElement>, finish: boolean) {
    const current = drag.current;
    if (locked || !current || current.pointer !== event.pointerId) return;
    const delta = event.clientX - current.x;
    if (Math.abs(delta) >= 2) ignoreClick.current = true;
    const { instance, edge } = current;
    const source = choices.find((item) => item.id === instance.sourceId);
    const next = ignoreClick.current
      ? dragSequence(instance, source, edge, delta, map, fps, pxSec)
      : instance;
    if (finish) {
      drag.current = undefined;
      setDraft(undefined);
      if (next !== instance) onChange(instances.map((item) => (item === instance ? next : item)));
    } else if (ignoreClick.current) setDraft(next);
  }

  if (!instances.length) return null;
  const xAt = (frame: number) => extendedOutput(map, frame / fps) * pxSec;
  return (
    <div
      role="group"
      aria-label="嵌套序列轨"
      data-editor-shortcuts="off"
      onKeyDown={(event) => {
        if (event.key === 'Escape') cancel();
      }}
    >
      {[...instances].reverse().map((item, index) => {
        const choice = choices.find((entry) => entry.id === item.sourceId);
        const name = choice?.name ?? item.sourceId;
        const number = instances.length - index;
        const visible = draft?.id === item.id ? draft : item;
        const issue = sequenceProblem(visible, choice, fps);
        const left = xAt(visible.start);
        const width = xAt(visible.start + visible.duration) - left;
        const status = [issue, item.disabled && '停用', item.muted && '静音'].filter(Boolean).join(' · ');
        const label = 'S' + number + ' · ' + name + (status ? ' · ' + status : '');
        const title =
          label +
          ' · ' +
          frameTime(visible.start, fps) +
          ' – ' +
          frameTime(visible.start + visible.duration - 1, fps);
        return (
          <div
            className="editor-track-row sequence-lane"
            key={item.id}
            data-problem={Boolean(issue) || undefined}
          >
            <div className="track-label">
              <strong className="track-badge">S{number}</strong>
              <Button
                variant="bare"
                className="sequence-title"
                disabled={locked}
                title={title}
                aria-label={'定位 ' + label}
                onClick={(event) => {
                  clearSelectionTimer();
                  event.currentTarget
                    .closest('.sequence-lane')
                    ?.querySelector('.sequence-strip')
                    ?.scrollIntoView({ block: 'nearest', inline: 'center' });
                  onSelect(item.id);
                }}
              >
                {name}
              </Button>
              {issue && <Icon name="alert" size={13} />}
              {item.disabled && <Icon name="eyeOff" size={13} />}
              {item.muted && <Icon name="volumeMuted" size={13} />}
              <IconButton
                label={'进入子序列 ' + name}
                variant="bare"
                disabled={locked || !choice}
                icon={<Icon name="expand" size={14} />}
                onClick={() => {
                  clearSelectionTimer();
                  onEnter(item.sourceId);
                }}
              />
            </div>
            <div className="sequence-track">
              <Button
                variant="bare"
                className="sequence-strip"
                disabled={locked}
                title={title}
                aria-label={'嵌套序列 ' + label}
                data-disabled={item.disabled || undefined}
                data-dragging={visible !== item || undefined}
                style={{ left, width: Math.max(5, width) }}
                onPointerDown={(event) => {
                  if (locked || !event.isPrimary || event.button !== 0) return;
                  event.stopPropagation();
                  clearSelectionTimer();
                  ignoreClick.current = false;
                  const target = event.target instanceof HTMLElement ? event.target.dataset.edge : undefined;
                  const edge = target === 'left' || target === 'right' ? target : 'move';
                  drag.current = { pointer: event.pointerId, x: event.clientX, instance: item, edge };
                  event.currentTarget.focus({ preventScroll: true });
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={(event) => update(event, false)}
                onPointerUp={(event) => update(event, true)}
                onPointerCancel={cancel}
                onLostPointerCapture={(event) => {
                  if (drag.current?.pointer === event.pointerId) cancel();
                }}
                onClick={(event) => {
                  if (locked || (event.detail && ignoreClick.current)) return;
                  clearSelectionTimer();
                  if (!event.detail || !choice) onSelect(item.id);
                  else if (event.detail === 1)
                    pendingSelect.current = window.setTimeout(() => onSelect(item.id), 280);
                }}
                onDoubleClick={() => {
                  clearSelectionTimer();
                  if (!locked && choice && !ignoreClick.current) onEnter(item.sourceId);
                }}
              >
                {width >= 24 && <i data-edge="left" title="修剪子序列入点" />}
                <span>
                  {visible !== item
                    ? frameTime(visible.start, fps) + ' · ' + visible.duration + ' 帧'
                    : (status ? status + ' · ' : '') + name}
                </span>
                {width >= 24 && <i data-edge="right" title="修剪子序列出点" />}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
