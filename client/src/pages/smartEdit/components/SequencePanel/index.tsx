// 在独立弹窗内插入、修整和排列当前时间线的子序列引用。
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, EmptyState, FormDialog, Icon, IconButton, Input, Selector, Switch } from '@/components/ui';
import { timelineLimits, type SequenceInstance, type TimelineFps } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  choiceProblem,
  sequenceProblem,
} from '@/pages/smartEdit/components/SequencePanel/lib/sequenceEditing';
import './style.css';

export type SequenceChoice = { id: string; name: string; frames: number; problem?: string };

interface SequencePanelProps {
  choices: SequenceChoice[];
  instances: SequenceInstance[];
  fps: TimelineFps;
  frame: number;
  selected?: string;
  locked: boolean;
  onClose: () => void;
  onChange: (next: SequenceInstance[]) => void;
  onEnter: (sourceId: string) => void;
}

const instanceLimit = 64;

export default function SequencePanel({
  choices,
  instances,
  fps,
  frame,
  selected,
  locked,
  onClose,
  onChange,
  onEnter,
}: SequencePanelProps) {
  const formId = useId();
  const selectedRow = useRef<HTMLButtonElement>(null);
  const [activeId, setActiveId] = useState(selected);
  const [changes, setChanges] = useState<Partial<Omit<SequenceInstance, 'id'>>>({});
  const first = choices.find((item) => !choiceProblem(item));
  const canAdd = Boolean(first) && instances.length < instanceLimit;
  const active = instances.find((item) => item.id === activeId) ?? (canAdd ? undefined : instances.at(-1));
  const index = active ? instances.indexOf(active) : -1;
  const draft = {
    ...(active ?? {
      sourceId: first?.id ?? '',
      start: frame,
      in: 0,
      duration: first?.frames ?? 0,
      transparent: true,
    }),
    ...changes,
  };
  const source = choices.find((item) => item.id === draft.sourceId);
  const problem =
    !active && !first
      ? (choices[0] && choiceProblem(choices[0])) || '当前工程没有其他时间线'
      : sequenceProblem(draft, source, fps);
  const unchanged =
    active &&
    active.start === draft.start &&
    active.in === draft.in &&
    active.duration === draft.duration &&
    (active.volumeDb ?? 0) === (draft.volumeDb ?? 0) &&
    Boolean(active.muted) === Boolean(draft.muted) &&
    active.transparent === draft.transparent &&
    Boolean(active.disabled) === Boolean(draft.disabled);
  const readOnly = locked || !source || Boolean(choiceProblem(source));
  const saveDisabled = readOnly || Boolean(problem || unchanged) || (!active && !canAdd);
  const maximum = fps * timelineLimits.projectSeconds;
  const sourceEnd = Math.min(source?.frames ?? 0, maximum);
  const remaining = Math.min(sourceEnd - draft.in, maximum - draft.start);

  function select(id?: string) {
    setActiveId(id);
    setChanges({});
  }
  useLayoutEffect(() => select(selected), [selected]);
  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [active?.id, index]);

  function reorder(offset: 1 | -1) {
    if (locked || !active || !instances[index + offset]) return;
    const next = [...instances];
    next.splice(index, 1);
    next.splice(index + offset, 0, active);
    setActiveId(active.id);
    onChange(next);
  }

  return (
    <FormDialog
      title="嵌套序列"
      className="sequence-panel"
      height="content"
      trackChanges={false}
      onClose={onClose}
      actions={
        <>
          {active && (
            <Button
              variant="ghost"
              className="sequence-remove"
              disabled={locked}
              icon={<Icon name="trash" size={16} />}
              onClick={() => {
                const next = instances.filter((item) => item !== active);
                onChange(next);
                select((next[index] ?? next.at(-1))?.id);
              }}
            >
              移除引用
            </Button>
          )}
          <Button onClick={onClose}>关闭</Button>
          <Button variant="primary" type="submit" form={formId} disabled={saveDisabled}>
            {active ? '应用' : '插入'}
          </Button>
        </>
      }
    >
      <div className="sequence-workbench" data-editor-shortcuts="off">
        <section className="sequence-list" aria-label="序列引用">
          <header>
            <strong>
              引用 {instances.length} / {instanceLimit}
            </strong>
            <Button
              size="sm"
              icon={<Icon name="plus" size={14} />}
              disabled={locked || !canAdd}
              aria-pressed={!active}
              onClick={() => select()}
            >
              新增引用
            </Button>
          </header>
          <div className="sequence-rows">
            {!instances.length && <EmptyState message="暂无引用" />}
            {[...instances].reverse().map((item, row) => {
              const choice = choices.find((entry) => entry.id === item.sourceId);
              const issue = sequenceProblem(item, choice, fps);
              const name = choice?.name ?? item.sourceId;
              const number = instances.length - row;
              return (
                <Button
                  key={item.id}
                  variant="bare"
                  className="sequence-row"
                  ref={item === active ? selectedRow : undefined}
                  title={issue ? name + ' · ' + issue : name}
                  aria-pressed={item === active}
                  onClick={() => select(item.id)}
                >
                  <strong>S{number}</strong>
                  <span>
                    <b>{name}</b>
                    <small>
                      {frameTime(item.start, fps)} · {item.duration} 帧
                    </small>
                  </span>
                  {item.disabled && (
                    <span aria-label="已停用">
                      <Icon name="eyeOff" size={14} />
                    </span>
                  )}
                  {item.muted && (
                    <span aria-label="已静音">
                      <Icon name="volumeMuted" size={14} />
                    </span>
                  )}
                  {issue && (
                    <span className="sequence-issue" aria-label={issue}>
                      <Icon name="alert" size={15} />
                    </span>
                  )}
                </Button>
              );
            })}
          </div>
        </section>
        <form
          id={formId}
          className="sequence-editor"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (saveDisabled) return;
            const updated = { ...draft, id: active?.id ?? crypto.randomUUID() };
            onChange(
              active ? instances.map((item) => (item === active ? updated : item)) : [...instances, updated]
            );
            select(updated.id);
          }}
        >
          <header>
            <strong>
              {active ? 'S' + (index + 1) + ' · ' + (source?.name ?? active.sourceId) : '插入子序列'}
            </strong>
            {active && (
              <>
                <IconButton
                  variant="ghost"
                  label="上移一层"
                  size="sm"
                  disabled={locked || index === instances.length - 1}
                  icon={<Icon name="send" size={16} />}
                  onClick={() => reorder(1)}
                />
                <IconButton
                  variant="ghost"
                  label="下移一层"
                  size="sm"
                  disabled={locked || index === 0}
                  className="sequence-down"
                  icon={<Icon name="send" size={16} />}
                  onClick={() => reorder(-1)}
                />
              </>
            )}
            <IconButton
              variant="ghost"
              label="进入子序列"
              size="sm"
              disabled={locked || !source}
              icon={<Icon name="expand" size={16} />}
              onClick={() => source && onEnter(source.id)}
            />
          </header>
          {!active && (
            <Selector
              label="子序列"
              hideLabel
              placeholder="没有可用子序列"
              disabled={locked || !choices.length}
              value={draft.sourceId}
              searchable={choices.length > 8}
              options={choices.map((item) => {
                const issue = choiceProblem(item);
                return {
                  value: item.id,
                  label: item.name,
                  disabled: Boolean(issue),
                  description: issue || item.frames + ' 帧',
                };
              })}
              onChange={(id) => {
                const choice = choices.find((item) => item.id === id);
                if (choice && !choiceProblem(choice))
                  setChanges({ ...changes, sourceId: id, in: 0, duration: choice.frames });
              }}
            />
          )}
          <div className="sequence-fields">
            {(
              [
                ['start', '起点（帧）', 0, maximum - 1],
                ['in', '源起点（帧）', 0, sourceEnd - 1],
                ['duration', '时长（帧）', 1, remaining],
                ['volumeDb', '音量（dB）', -60, 12],
              ] as const
            ).map(([field, label, min, max]) => {
              const value = draft[field] ?? 0;
              return (
                <div className="ui-field" key={field}>
                  <label className="ui-field-label" htmlFor={formId + field}>
                    {label}
                  </label>
                  <div className="sequence-input">
                    <Input
                      type="number"
                      id={formId + field}
                      disabled={readOnly}
                      min={min}
                      max={Number.isFinite(max) ? max : undefined}
                      step={field === 'volumeDb' ? 0.1 : 1}
                      value={Number.isFinite(value) ? value : ''}
                      onChange={(event) =>
                        setChanges({ ...changes, [field]: event.currentTarget.valueAsNumber })
                      }
                    />
                    {field === 'start' && (
                      <IconButton
                        label="使用播放头"
                        variant="ghost"
                        size="sm"
                        disabled={readOnly}
                        icon={<Icon name="magnet" size={16} />}
                        onClick={() => setChanges({ ...changes, start: frame })}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="sequence-switches">
            <Switch
              label="启用"
              disabled={readOnly}
              value={!draft.disabled}
              onChange={(value) => setChanges({ ...changes, disabled: !value })}
            />
            <Switch
              label="静音"
              disabled={readOnly}
              value={Boolean(draft.muted)}
              onChange={(value) => setChanges({ ...changes, muted: value })}
            />
            <Switch
              label="透明背景"
              disabled={readOnly}
              value={draft.transparent === true}
              onChange={(transparent) => setChanges({ ...changes, transparent })}
            />
          </div>
          {problem ? (
            <div className="sequence-issue" role="alert">
              {problem}
              {!readOnly &&
                remaining > 0 &&
                draft.duration > remaining &&
                Number.isInteger(remaining) &&
                draft.in >= 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setChanges({ ...changes, duration: remaining })}
                  >
                    缩至 {remaining} 帧
                  </Button>
                )}
            </div>
          ) : (
            <div className="sequence-summary">
              {frameTime(draft.start, fps)} – {frameTime(draft.start + draft.duration - 1, fps)} · 源长{' '}
              {source?.frames} 帧
            </div>
          )}
        </form>
      </div>
    </FormDialog>
  );
}
