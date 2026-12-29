// 当前工程的多时间线切换器。每条时间线共享素材库，切换时重新使用当前快照预览。
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, FormDialog, Icon, IconButton, Input } from '@/components/ui';
import './style.css';

export type TimelineTabItem = { id: string; name: string; purpose: string };

export default function TimelineTabs({
  tabs,
  activeId,
  disabled,
  onSelect,
  onCreate,
  onBlank,
  onRename,
  parent,
  onReturn,
}: {
  tabs: TimelineTabItem[];
  activeId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onBlank?: () => void;
  onRename?: (name: string) => void;
  parent?: string;
  onReturn?: () => void;
}) {
  const current = tabs.find((tab) => tab.id === activeId);
  const active = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<string>();
  const id = useId();
  const name = draft?.trim();
  const duplicate = tabs.some((tab) => tab.id !== activeId && tab.name === name);
  useLayoutEffect(() => {
    setDraft(undefined);
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);
  return (
    <>
      <div className="timeline-tabs" role="tablist" aria-label="工程时间线">
        {parent && (
          <IconButton
            size="sm"
            variant="ghost"
            label={'返回父时间线 ' + parent}
            icon={<Icon name="back" size={15} />}
            disabled={disabled}
            onClick={onReturn}
          />
        )}
        {tabs.map((tab) => (
          <button
            ref={tab.id === activeId ? active : undefined}
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={tab.id === activeId}
            className={tab.id === activeId ? 'is-active' : ''}
            disabled={disabled}
            onClick={() => onSelect(tab.id)}
            onDoubleClick={() => {
              if (onRename && tab.id === activeId && !disabled) setDraft(tab.name);
            }}
            title={tab.name + ' · ' + tab.purpose}
          >
            <span>{tab.name}</span>
          </button>
        ))}
        {onRename && current && (
          <IconButton
            size="sm"
            variant="ghost"
            label="重命名时间线"
            icon={<Icon name="more" size={15} />}
            disabled={disabled}
            onClick={() => setDraft(current.name)}
          />
        )}
        <Button
          size="sm"
          variant="ghost"
          label="+ 新时间线"
          title="复制当前时间线"
          disabled={disabled}
          onClick={onCreate}
        />
        {onBlank && (
          <IconButton
            size="sm"
            variant="ghost"
            label="新建空白时间线"
            icon={<Icon name="file" size={15} />}
            disabled={disabled}
            onClick={onBlank}
          />
        )}
      </div>
      {draft !== undefined && (
        <FormDialog
          title="重命名时间线"
          onClose={() => setDraft(undefined)}
          size="compact"
          height="content"
          trackChanges={false}
          actions={
            <Button
              variant="primary"
              type="submit"
              form={id}
              label="确定"
              disabled={disabled || !name || duplicate}
            />
          }
        >
          <form
            id={id}
            data-editor-shortcuts="off"
            className="ui-field"
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled && name && !duplicate) {
                onRename?.(name);
                setDraft(undefined);
              }
            }}
          >
            <label htmlFor={id + '-name'}>时间线名称</label>
            <Input
              id={id + '-name'}
              autoFocus
              value={draft}
              maxLength={60}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
            {duplicate && <span role="alert">工程中已有同名时间线。</span>}
          </form>
        </FormDialog>
      )}
    </>
  );
}
