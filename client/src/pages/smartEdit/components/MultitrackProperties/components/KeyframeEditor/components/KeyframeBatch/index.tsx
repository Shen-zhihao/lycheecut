// 将片内帧按通道列出，独立选择后批量平移或复制为可重复使用的预设。
import { useId, useMemo, useState } from 'react';
import { Button, Icon, Input } from '@/components/ui';
import type { KeyframeChannel } from '@/domain/timeline';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import KeyframeSelection from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/KeyframeSelection';
import {
  keyframeBatch,
  keyframeId,
  visibleKeyframes,
  type KeyframePreset,
  type KeyframeRef,
} from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes/batch';
import './style.css';

interface KeyframeBatchProps {
  editor: EffectEditor;
  channels: KeyframeChannel[];
  frame: number;
  fps: number;
  disabled: boolean;
  preset?: KeyframePreset;
  onCopyPreset: (preset: KeyframePreset) => void;
  onSelect: (point: KeyframeRef) => void;
}

export default function KeyframeBatch({
  editor,
  channels,
  frame,
  fps,
  disabled,
  preset,
  onCopyPreset,
  onSelect,
}: KeyframeBatchProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [chosen, setSelection] = useState<KeyframeRef[]>([]);
  const [delta, setDelta] = useState('1');
  const { clip } = editor;
  const offset = clip.effects?.keyframeOffset ?? 0;
  const batch = open && keyframeBatch(editor, channels, fps);
  const points = useMemo(() => (open ? visibleKeyframes(clip, channels) : []), [open, clip, channels]);
  // 撤销、修剪或拆分音画后不沿用残缺选区，避免把上一组操作落到剩余的几个点。
  const selection = useMemo(() => {
    const available = new Set(points.map(keyframeId));
    return chosen.every((item) => available.has(keyframeId(item))) ? chosen : [];
  }, [chosen, points]);
  const move = batch && selection.length ? batch.move(selection, Number(delta)) : undefined;
  const apply = batch && preset ? batch.apply(preset, frame) : undefined;

  function commit(edit: typeof move) {
    if (disabled || !edit?.commit) return;
    edit.commit();
    setSelection(edit.selection);
    onSelect(edit.selection.reduce((first, item) => (item.frame < first.frame ? item : first)));
  }

  return (
    <div className="keyframe-batch">
      <Button
        variant="bare"
        size="sm"
        className="keyframe-batch-toggle"
        aria-label="多选与预设"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <Icon name={open ? 'chevD' : 'chevR'} size={14} />
        多选与预设
        {preset && <span>预设 · {preset.points.length} 点</span>}
      </Button>
      <div hidden={!open} id={id} className="keyframe-batch-body">
        {batch && (
          <>
            {points.length > 0 && (
              <>
                <KeyframeSelection
                  points={points}
                  selection={selection}
                  offset={offset}
                  disabled={disabled}
                  setSelection={setSelection}
                  onSelect={onSelect}
                />
                <div className="keyframe-batch-actions">
                  <label>
                    移动帧数
                    <Input
                      type="number"
                      step={1}
                      value={delta}
                      aria-label="移动帧数"
                      aria-invalid={!!move?.problem || undefined}
                      aria-describedby={move?.problem ? id + '-move' : undefined}
                      disabled={disabled || !selection.length}
                      onChange={(event) => setDelta(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          if (!event.repeat) commit(move);
                        } else if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          setDelta('1');
                        }
                      }}
                    />
                  </label>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!move?.commit || disabled}
                    onClick={() => commit(move)}
                  >
                    移动选中点
                  </Button>
                </div>
                {move?.problem && (
                  <p className="clip-warning" id={id + '-move'} role="status">
                    {move.problem}
                  </p>
                )}
              </>
            )}
            <div className="keyframe-batch-actions">
              {points.length > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={disabled || !selection.length}
                  onClick={() => {
                    const next = batch.copy(selection);
                    if (next) onCopyPreset(next);
                  }}
                >
                  复制为预设
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                disabled={disabled || !apply?.commit}
                onClick={() => commit(apply)}
              >
                应用到播放头
              </Button>
            </div>
            <p className="clip-note" role="status">
              {preset
                ? `预设含 ${preset.points.length} 点 · ${preset.fps} fps。首点对齐播放头，保留间隔和曲线。`
                : points.length
                  ? '点帧号多选，点参数名选整行。负数向前移动，正数向后移动。'
                  : '暂无片内点。可先添加关键帧，或从其他片段复制预设。'}
            </p>
            {apply?.problem && (
              <p className="clip-warning" role="status">
                {apply.problem}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
