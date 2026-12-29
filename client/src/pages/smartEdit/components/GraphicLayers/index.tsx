// 用源帧存储图文，拖动时按实际播放时钟定位，松开才一次性提交。
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Icon } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import { timelineLimits, sliceMotion, type TimelineGraphic } from '@/domain/timeline';
import { extendedOutput, extendedSource } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { useBindings } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';
import './style.css';

interface GraphicLayersProps {
  app: EditorController;
  pxSec: number;
  selected?: string;
  select: (id: string, focusFrame?: number) => void;
  locked: boolean;
}
type Drag = { pointer: number; x: number; layer: TimelineGraphic; edge: 'left' | 'right' | 'move' };

export default function GraphicLayers({ app, pxSec, selected, select, locked }: GraphicLayersProps) {
  const bindings = useBindings();
  const timeline = app.timeline;
  const [draft, setDraft] = useState<TimelineGraphic>();
  const drag = useRef<Drag | undefined>(undefined);
  function cancel() {
    drag.current = undefined;
    setDraft(undefined);
  }
  useLayoutEffect(cancel, [timeline, locked, app.timeMap, app.timelineBook.activeId]);
  if (!timeline?.graphics?.length) return null;
  const { graphics, fps } = timeline;
  const xAt = (frame: number) => extendedOutput(app.timeMap, frame / fps) * pxSec;
  function calculate({ layer, x, edge }: Drag, clientX: number) {
    const point = edge === 'right' ? layer.start + layer.duration : layer.start;
    const frame = Math.round(
      extendedSource(app.timeMap, Math.max(0, (xAt(point) + clientX - x) / pxSec)) * fps
    );
    const end = layer.start + layer.duration;
    const maximum = fps * timelineLimits.projectSeconds;
    const minimum = Math.max(
      1,
      (layer.motionFrames ?? 1) * (Number(Boolean(layer.entrance)) + Number(Boolean(layer.exit)))
    );
    if (edge === 'move') return { ...layer, start: Math.min(maximum - layer.duration, Math.max(0, frame)) };
    if (edge === 'right')
      return { ...layer, duration: Math.min(maximum - layer.start, Math.max(minimum, frame - layer.start)) };
    const start = Math.min(end - minimum, Math.max(0, frame));
    return { ...layer, start, duration: end - start };
  }
  function finish(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (locked || !timeline || !current || current.pointer !== event.pointerId) return;
    cancel();
    if (Math.abs(current.x - event.clientX) < 2) return;
    const updated = calculate(current, event.clientX);
    if (updated.start !== current.layer.start || updated.duration !== current.layer.duration) {
      if (current.layer.motionPath && current.edge !== 'move') {
        updated.motionPath = sliceMotion(
          current.layer.motionPath,
          updated.start - current.layer.start,
          updated.duration
        );
        if (updated.motionPath.length > 32) {
          app.setError('修剪后图文跟踪超过 32 个位置，请先解除跟踪。');
          return;
        }
      }
      app.setTimeline({
        ...timeline,
        graphics: graphics.map((layer) => (layer === current.layer ? updated : layer)),
      });
      select(updated.id);
    }
  }
  return (
    <div
      className="graphic-layers"
      role="group"
      aria-label="独立图文轨"
      onKeyDown={(event) => {
        if (event.key === 'Escape') cancel();
        if (matchesKey(bindings.remove, event) || matchesKey(bindings.split, event)) event.stopPropagation();
      }}
    >
      {[...graphics].reverse().map((layer, index) => {
        const active = selected === layer.id;
        const visible = draft?.id === layer.id ? draft : layer;
        const label =
          layer.kind === 'text'
            ? layer.text.replaceAll('\n', ' ')
            : layer.kind === 'image'
              ? app.assets[layer.asset]?.name || '图片'
              : layer.shape === 'ellipse'
                ? '椭圆'
                : '矩形';
        const start = xAt(visible.start);
        const width = xAt(visible.start + visible.duration) - start;
        const number = graphics.length - index;
        return (
          <div className="editor-track-row graphic-lane" key={layer.id} data-selected={active}>
            <div className="track-label">
              <strong className="track-badge">G{number}</strong>
              <button
                type="button"
                className="graphic-track-title"
                disabled={locked}
                title={label}
                onClick={() => select(layer.id, layer.start)}
              >
                {label}
              </button>
              {layer.disabled && <Icon name="eyeOff" size={13} />}
            </div>
            <div className="graphic-lane-body">
              <button
                type="button"
                disabled={locked}
                aria-label={'图文 G' + number + ' · ' + label}
                title={
                  label +
                  ' · ' +
                  frameTime(visible.start, fps) +
                  ' – ' +
                  frameTime(visible.start + visible.duration - 1, fps)
                }
                aria-pressed={active}
                data-disabled={layer.disabled || undefined}
                className="graphic-lane-item"
                style={{ left: start, width: Math.max(5, width) }}
                onPointerDown={(event) => {
                  if (locked || event.button !== 0 || !event.isPrimary) return;
                  event.stopPropagation();
                  const handle = event.target instanceof HTMLElement ? event.target.dataset.edge : undefined;
                  const edge = handle === 'left' || handle === 'right' ? handle : 'move';
                  drag.current = { pointer: event.pointerId, x: event.clientX, layer, edge };
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={(event) => {
                  const current = drag.current;
                  if (current && current.pointer === event.pointerId && !locked)
                    setDraft(calculate(current, event.clientX));
                }}
                onClick={() => select(layer.id, layer.start)}
                onPointerUp={finish}
                onLostPointerCapture={cancel}
                onPointerCancel={cancel}
              >
                {width >= 24 && <i data-edge="left" title="拖动调整图文入点" />}
                <span>
                  {layer.disabled ? '隐藏 · ' : ''}
                  {draft?.id === layer.id
                    ? frameTime(visible.start, fps) + ' · ' + visible.duration + ' 帧'
                    : label}
                </span>
                {width >= 24 && <i data-edge="right" title="拖动调整图文出点" />}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
