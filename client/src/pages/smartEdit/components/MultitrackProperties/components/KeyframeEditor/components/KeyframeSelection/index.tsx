// 帧号列表只在片段内容或选区变化时更新，不随播放头逐帧重绘。
import { memo } from 'react';
import { Button, Icon } from '@/components/ui';
import { parameters } from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes';
import {
  keyframeId,
  type KeyframeRef,
} from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes/batch';
import './style.css';

interface KeyframeSelectionProps {
  points: KeyframeRef[];
  selection: KeyframeRef[];
  offset: number;
  disabled: boolean;
  setSelection: (selection: KeyframeRef[]) => void;
  onSelect: (point: KeyframeRef) => void;
}

function KeyframeSelection({
  points,
  selection,
  offset,
  disabled,
  setSelection,
  onSelect,
}: KeyframeSelectionProps) {
  const selected = new Set(selection.map(keyframeId));
  const isSelected = (item: KeyframeRef) => selected.has(keyframeId(item));
  const channels = [...new Set(points.map((point) => point.channel))];
  return (
    <>
      <div className="keyframe-batch-actions">
        <span role="status">
          已选 {selection.length} / {points.length} 点
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSelection(points)}
          disabled={disabled || points.every(isSelected)}
        >
          全选片内点
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSelection([])}
          disabled={disabled || !selection.length}
        >
          清空
        </Button>
      </div>
      <div className="keyframe-batch-list" role="group" aria-label="按通道选择片内帧">
        {channels.map((channel) => {
          const row = points.filter((point) => point.channel === channel);
          const label = parameters[channel].label;
          const full = row.every(isSelected);
          return (
            <div className="keyframe-batch-row" key={channel}>
              <Button
                variant="bare"
                size="sm"
                aria-label={`全选${label}关键帧`}
                aria-pressed={full}
                title={`选择或取消整行${label}关键帧`}
                onClick={() => {
                  const others = selection.filter((item) => item.channel !== channel);
                  setSelection(full ? others : [...others, ...row]);
                }}
              >
                {label}
              </Button>
              <div>
                {row.map((item) => {
                  const local = item.frame - offset;
                  const pressed = isSelected(item);
                  return (
                    <Button
                      key={item.frame}
                      variant="bare"
                      size="sm"
                      aria-label={`${label}第 ${local} 帧`}
                      aria-pressed={pressed}
                      onClick={() => {
                        setSelection(
                          pressed
                            ? selection.filter(
                                (other) => other.channel !== channel || other.frame !== item.frame
                              )
                            : [...selection, item]
                        );
                        if (!pressed) onSelect(item);
                      }}
                    >
                      {pressed && <Icon name="check" size={12} />}
                      {local}
                    </Button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

export default memo(KeyframeSelection);
