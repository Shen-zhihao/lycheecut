// 图层名称、区间和调色只改本地草稿，保存或确认删除后再交给时间线。
import { useState } from 'react';
import { Button, Input, Switch } from '@/components/ui';
import type { Timeline, TimelineAdjustment } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  adjustmentParameters,
  adjustmentProblem,
  affectedClips,
  layerEnabled,
  outputRange,
  setLayerEnabled,
  timelineFrames,
  type AdjustmentChange,
  type AdjustmentDraft,
} from '@/pages/smartEdit/components/AdjustmentLayers/lib/adjustments';
import { Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import type { TimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import './style.css';

interface AdjustmentFormProps {
  timeline: Timeline;
  map: TimeMap;
  original?: TimelineAdjustment;
  draft: AdjustmentDraft;
  onChange: (draft: AdjustmentDraft) => void;
  onApply: (change: AdjustmentChange) => void;
  onClose: () => void;
}

export default function AdjustmentForm({
  timeline,
  map,
  original,
  draft,
  onChange,
  onApply,
  onClose,
}: AdjustmentFormProps) {
  const [deleting, setDeleting] = useState(false);
  const { start, duration, effects } = draft;
  const total = timelineFrames(timeline);
  const problem = adjustmentProblem(timeline, draft);
  const output = problem ? undefined : outputRange(draft, map);
  const enabled = layerEnabled(draft);
  if (original && deleting) {
    return (
      <div className="adjustment-form">
        <strong>删除「{original.name}」？</strong>
        <p>只移除此图层的调色和颗粒。原片段与其他图层保留，可撤销。</p>
        <footer>
          <Button variant="ghost" size="sm" onClick={() => setDeleting(false)}>
            返回编辑
          </Button>
          <Button variant="destructive" size="sm" onClick={() => onApply({ kind: 'remove', original })}>
            确认删除
          </Button>
        </footer>
      </div>
    );
  }

  return (
    <form
      className="adjustment-form clip-inspector"
      onSubmit={(event) => {
        event.preventDefault();
        if (!problem) onApply({ kind: 'save', original, draft });
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT')
          event.preventDefault();
      }}
    >
      <header>
        <strong>{original ? '编辑调整图层' : '新建调整图层'}</strong>
        <Switch
          label="启用图层"
          value={enabled}
          onChange={(value) => onChange(setLayerEnabled(draft, value))}
        />
      </header>
      <label>
        图层名称
        <Input
          required
          value={draft.name}
          onChange={(event) => onChange({ ...draft, name: event.currentTarget.value })}
        />
      </label>
      <div className="adjustment-interval">
        <label>
          起点（源帧）
          <Input
            type="number"
            required
            min={0}
            max={total - 1}
            step={1}
            value={Number.isFinite(start) ? start : ''}
            onChange={(event) => onChange({ ...draft, start: event.currentTarget.valueAsNumber })}
          />
        </label>
        <label>
          时长（帧）
          <Input
            type="number"
            required
            min={1}
            max={Number.isSafeInteger(start) ? total - start : total}
            step={1}
            value={Number.isFinite(duration) ? duration : ''}
            onChange={(event) => onChange({ ...draft, duration: event.currentTarget.valueAsNumber })}
          />
        </label>
      </div>
      {output ? (
        <div className="adjustment-impact" role="status">
          {output.end > output.start ? (
            <>
              <div>
                输出范围 <time>{frameTime(output.start, timeline.fps)}</time> 至{' '}
                <time>{frameTime(output.end - 1, timeline.fps)}</time>（含）
              </div>
              <div>
                {enabled
                  ? '作用于所有视频轨的合成画面，区间内有 ' + affectedClips(timeline, draft) + ' 个可见片段。'
                  : '图层已停用，保留参数，不改变画面。'}
              </div>
            </>
          ) : (
            '当前变速下，此区间没有输出帧。请延长区间。'
          )}
        </div>
      ) : (
        <p role="alert">{problem}</p>
      )}
      <div className="adjustment-grade">
        {adjustmentParameters.map(({ channel, ...parameter }) => (
          <Parameter
            key={channel}
            {...parameter}
            value={effects[channel] ?? 0}
            change={(value) => onChange({ ...draft, effects: { ...effects, [channel]: value } })}
          />
        ))}
      </div>
      <footer>
        {original && (
          <Button variant="destructive" size="sm" onClick={() => setDeleting(true)}>
            删除图层
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={Boolean(problem)}>
          保存图层
        </Button>
      </footer>
    </form>
  );
}
