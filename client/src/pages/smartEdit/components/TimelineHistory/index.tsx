// 多轨撤销、重做与本机保留步数偏好。
import { useRef, useState } from 'react';
import { Button, Icon, IconButton, Input, Popover } from '@/components/ui';
import {
  defaultHistoryLimit,
  maxHistoryLimit,
  type useMultitrackHistory,
} from '@/pages/smartEdit/hooks/useMultitrackHistory';
import { useBindings } from '@/shortcuts/bindings';
import { formatCombo } from '@/shortcuts/keyCombo';
import './style.css';

export default function TimelineHistory({
  history,
  locked,
}: {
  history: ReturnType<typeof useMultitrackHistory>;
  locked: boolean;
}) {
  const bindings = useBindings();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const limit = Number(value);

  return (
    <div className="timeline-history" role="group" aria-label="编辑历史">
      <Button
        size="sm"
        variant="ghost"
        label="撤销"
        aria-label="撤销"
        icon={<Icon name="undo" />}
        title={`撤销（${formatCombo(bindings.undo)}）· 可撤销 ${history.undoCount} 步`}
        disabled={locked || !history.canUndo}
        onClick={history.undo}
      />
      <Button
        size="sm"
        variant="ghost"
        className="history-redo"
        label="重做"
        aria-label="重做"
        icon={<Icon name="undo" />}
        title={`重做（${formatCombo(bindings.redo)}）· 可重做 ${history.redoCount} 步`}
        disabled={locked || !history.canRedo}
        onClick={history.redo}
      />
      <IconButton
        ref={trigger}
        variant="bare"
        label="设置撤销步数"
        icon={<Icon name="chevD" />}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setValue(String(history.historyLimit));
          setError('');
          setOpen(!open);
        }}
      />
      <Popover
        open={open}
        anchor={trigger}
        onClose={() => setOpen(false)}
        label="编辑历史设置"
        initialFocus="input"
        width={270}
        placement="top"
      >
        <form
          className="timeline-history-form"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              history.saveLimit(limit);
              setOpen(false);
              trigger.current?.focus();
            } catch (reason) {
              setError(reason instanceof Error ? reason.message : '保存撤销步数失败。');
            }
          }}
        >
          <label>
            撤销步数
            <Input
              type="number"
              min={1}
              max={maxHistoryLimit}
              required
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                setError('');
              }}
            />
          </label>
          <p className="helper">可设 1～{maxHistoryLimit} 步。关闭工程后清空编辑历史。</p>
          {limit > 0 && limit < Math.max(history.undoCount, history.redoCount) && (
            <p className="notice warn">保存后将丢弃超出上限的历史记录。</p>
          )}
          {error && (
            <p className="notice err" role="alert">
              {error}
            </p>
          )}
          <div>
            <Button
              size="sm"
              variant="ghost"
              label={`恢复默认（${defaultHistoryLimit}）`}
              onClick={() => {
                setValue(String(defaultHistoryLimit));
                setError('');
              }}
            />
            <Button size="sm" type="submit" variant="primary" label="保存" />
          </div>
        </form>
      </Popover>
    </div>
  );
}
