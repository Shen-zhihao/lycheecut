// 标尺下方的调整图层行使用输出时间定位，用户确认时才写入源帧区间。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Icon, IconButton, Popover } from '@/components/ui';
import type { TimelineAdjustment } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { FloatingPoint } from '@/lib/floatingLayout';
import { navigateOptions } from '@/lib/optionNavigation';
import AdjustmentForm from '@/pages/smartEdit/components/AdjustmentLayers/components/AdjustmentForm';
import {
  adjustmentBars,
  adjustmentBounds,
  adjustmentLimit,
  adjustmentProblem,
  applyAdjustment,
  layerEnabled,
  newAdjustment,
  outputRange,
  type AdjustmentChange,
  type AdjustmentDraft,
} from '@/pages/smartEdit/components/AdjustmentLayers/lib/adjustments';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import { contextKey } from '@/pages/smartEdit/lib/contextTarget';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { useBindings } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';
import './style.css';

interface AdjustmentLayersProps {
  app: EditorController;
  editing: MultitrackEditing;
  locked: boolean;
  pxSec: number;
  request?: { id: string; frame: number };
}

type Panel =
  | { kind: 'list' }
  | {
      kind: 'form';
      anchor: 'add' | 'bar' | 'list' | 'request';
      original?: TimelineAdjustment;
      draft?: AdjustmentDraft;
      point?: FloatingPoint;
      request?: AdjustmentLayersProps['request'];
    };

export default function AdjustmentLayers({ app, editing, locked, pxSec, request }: AdjustmentLayersProps) {
  const bindings = useBindings();
  const list = useRef<HTMLButtonElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  const requested = useRef<HTMLSpanElement>(null);
  const [panel, setPanel] = useState<Panel>();
  const [handled, setHandled] = useState<string>();
  const { t, selectedIds } = editing;
  const layers = t.adjustments ?? [];
  const full = layers.length >= adjustmentLimit;
  const blocked =
    locked || !app.timelineActive || Boolean(editing.draft || editing.ripple) || app.timeline !== t;
  const requestedForm = panel?.kind === 'form' && panel.anchor === 'request';

  useLayoutEffect(() => {
    setPanel(undefined);
  }, [
    app.editorProject.workspaceId,
    app.editorProject.generation,
    app.timelineBook.activeId,
    app.editorRevision,
    t,
    blocked,
  ]);

  // 请求仅消费一次。播放头移动、取消、保存和解除锁定都不应重新打开。
  useLayoutEffect(() => {
    if (!request) {
      if (requestedForm) setPanel(undefined);
      return;
    }
    if (request.id === handled) return;
    setHandled(request.id);
    if (!blocked) {
      setPanel({
        kind: 'form',
        anchor: 'request',
        request,
        draft: newAdjustment(t, selectedIds, request.frame),
      });
    }
  }, [request, handled, blocked, t, selectedIds, requestedForm]);

  if (!app.timelineActive || (!layers.length && !panel)) return null;
  const form = panel?.kind === 'form' ? panel : undefined;
  const bars = adjustmentBars(t, app.timeMap, pxSec);
  const selected = bars.find(({ layer }) => layer === form?.original);
  const rows = 1 + Math.max(0, ...bars.map(({ row }) => row));
  const anchors = { add, bar, list, request: requested };
  const anchor = form ? anchors[form.anchor] : list;
  const problem =
    full && !form?.original
      ? '最多可添加 8 个调整图层。'
      : !form?.draft
        ? '请先在时间线内选择片段或指定起始帧。'
        : '';
  const close = () => setPanel(undefined);

  function edit(original: TimelineAdjustment, point?: FloatingPoint) {
    if (blocked) return;
    setPanel({
      kind: 'form',
      anchor: panel?.kind === 'list' ? 'list' : 'bar',
      original,
      draft: original,
      point,
    });
  }

  function apply(change: AdjustmentChange) {
    if (blocked || !form || change.original !== form.original) return;
    try {
      const next = applyAdjustment(t, change);
      if (next !== t) {
        app.setTimeline(next);
        app.setNotice(change.kind === 'remove' ? '调整图层已删除，可撤销。' : '调整图层已保存，可撤销。');
      }
      close();
    } catch (error) {
      app.setError(error instanceof Error ? error.message : '未能更新调整图层，请核对区间和参数。');
    }
  }

  return (
    <>
      <div
        className="editor-track-row adjustment-row"
        aria-label="调整图层"
        role="group"
        style={{ height: `calc(var(--control-small) * ${rows} + var(--space-1))` }}
        onKeyDown={(event) => {
          if (matchesKey(bindings.remove, event) || matchesKey(bindings.split, event))
            event.stopPropagation();
        }}
      >
        <div className="track-label">
          <Button
            ref={list}
            variant="bare"
            className="adjustment-list-trigger"
            aria-label={'调整图层列表，共 ' + layers.length + ' 层'}
            aria-haspopup="menu"
            aria-expanded={panel?.kind === 'list'}
            disabled={blocked || !layers.length}
            onClick={() => setPanel(panel?.kind === 'list' ? undefined : { kind: 'list' })}
          >
            <Icon name="layers" size={14} />
            调整图层 {layers.length}/{adjustmentLimit}
            <Icon name="chevD" size={12} />
          </Button>
          <IconButton
            ref={add}
            variant="bare"
            label={full ? '最多可添加 8 个调整图层' : '新建调整图层'}
            icon={<Icon name="plus" size={15} />}
            aria-haspopup="dialog"
            aria-expanded={form?.anchor === 'add'}
            disabled={blocked || full}
            onClick={() =>
              setPanel(
                form?.anchor === 'add'
                  ? undefined
                  : {
                      kind: 'form',
                      anchor: 'add',
                      draft: newAdjustment(t, selectedIds, editing.frame),
                    }
              )
            }
          />
        </div>
        <div className="adjustment-lane">
          {bars.map(({ layer, left, width, row }) => {
            const active = form?.original === layer;
            const enabled = layerEnabled(layer);
            const output = outputRange(layer, app.timeMap);
            const title = layer.name + (enabled ? '' : '（已停用）') + ' · ' + frameTime(output.start, t.fps);
            return (
              <Button
                ref={active ? bar : undefined}
                key={layer.id}
                variant="bare"
                className="adjustment-bar"
                aria-label={'编辑调整图层 ' + title}
                title={title}
                data-disabled={!enabled || undefined}
                disabled={blocked}
                aria-haspopup="dialog"
                aria-expanded={active}
                style={{ left, width, top: `calc(var(--space-1) + var(--control-small) * ${row})` }}
                onClick={() => (active ? close() : edit(layer))}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const { clientX: x, clientY: y } = event;
                  edit(layer, x || y ? { x, y } : undefined);
                }}
                onKeyDown={(event) => {
                  if (!contextKey(event)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  edit(layer);
                }}
              >
                <span>
                  {!enabled && '已停用 · '}
                  {layer.name}
                </span>
              </Button>
            );
          })}
          {form?.request && (
            <span
              ref={requested}
              aria-hidden
              className="adjustment-origin"
              style={{
                left: Number.isSafeInteger(form.request.frame)
                  ? app.timeMap.toOutput(form.request.frame / t.fps) * pxSec
                  : 0,
              }}
            />
          )}
          {form?.draft && !problem && !adjustmentProblem(t, form.draft) && (
            <span
              aria-hidden
              className="adjustment-outline"
              style={{
                ...adjustmentBounds(form.draft, app.timeMap, pxSec),
                top: `calc(var(--space-1) + var(--control-small) * ${selected?.row ?? 0})`,
              }}
            />
          )}
        </div>
      </div>
      {panel?.kind === 'list' && (
        <Popover open={!blocked} anchor={list} onClose={close} label="调整图层列表" role="menu" width={310}>
          <div className="adjustment-list" onKeyDown={(event) => navigateOptions(event, event.currentTarget)}>
            {layers.map((layer) => (
              <Button
                key={layer.id}
                variant="ghost"
                size="sm"
                role="menuitem"
                title={layer.name}
                onClick={() => edit(layer)}
              >
                <Icon name={layerEnabled(layer) ? 'eye' : 'eyeOff'} size={14} />
                <span>
                  {!layerEnabled(layer) && '已停用 · '}
                  {layer.name}
                </span>
                <time>{frameTime(outputRange(layer, app.timeMap).start, t.fps)}</time>
              </Button>
            ))}
          </div>
        </Popover>
      )}
      {form && (
        <Popover
          key={form.original?.id ?? form.request?.id ?? 'add'}
          open={!blocked}
          anchor={anchor}
          anchorPoint={form.point}
          label={form.original ? '编辑调整图层' : '新建调整图层'}
          onClose={close}
          initialFocus={form.request ? false : undefined}
          width={364}
          maxHeight={520}
        >
          {problem || !form.draft ? (
            <p role="status">{problem}</p>
          ) : (
            <AdjustmentForm
              timeline={t}
              map={app.timeMap}
              original={form.original}
              draft={form.draft}
              onChange={(draft) => setPanel({ ...form, draft })}
              onApply={apply}
              onClose={close}
            />
          )}
        </Popover>
      )}
    </>
  );
}
