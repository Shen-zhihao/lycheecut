// 组标题始终保留，折叠时也能识别已修改的效果并按组复制、粘贴或恢复默认值。
import { useId, useState, type ReactNode } from 'react';
import { Button, Icon, IconButton } from '@/components/ui';
import type { ClipEffects, TimelineClip } from '@/domain/timeline';
import {
  effectGroups,
  groupValues,
  pasteProblem,
  type EffectCopy,
  type EffectGroup,
} from '@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups';

export function InspectorSection({
  title,
  children,
  actions,
  marked,
  expanded = false,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  marked?: boolean;
  expanded?: boolean;
}) {
  const [open, setOpen] = useState(expanded);
  const id = useId();
  return (
    <section className="clip-section" aria-label={title}>
      <div className="clip-section-heading">
        <Button
          className="clip-fold"
          aria-label={title}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <Icon name={open ? 'chevD' : 'chevR'} size={14} />
          {title}
          {marked && (
            <span className="clip-mark" aria-label="已调整" title="已调整">
              <Icon name="check" size={12} />
            </span>
          )}
        </Button>
        {actions}
      </div>
      <div id={id} className="clip-fields" hidden={!open}>
        {open && children}
      </div>
    </section>
  );
}

export type EffectEditor = {
  clip: TimelineClip;
  disabled: boolean;
  change: (changes: ClipEffects) => void;
  copied?: EffectCopy;
  copy: (copy: EffectCopy) => void;
};

export function EffectSection({
  editor,
  group,
  children,
  expanded,
}: {
  editor: EffectEditor;
  group: EffectGroup;
  children: ReactNode;
  expanded?: boolean;
}) {
  const { clip, change, disabled, copied, copy } = editor;
  const { label, keys } = effectGroups[group];
  const marked = keys.some((key) => clip.effects?.[key] !== undefined);
  const matching = copied?.group === group ? copied : undefined;
  const problem = matching ? pasteProblem(clip, matching) : '';
  return (
    <InspectorSection
      title={label}
      marked={marked}
      expanded={expanded}
      actions={
        <>
          {matching && (
            <Button
              size="sm"
              variant="ghost"
              className="clip-paste"
              disabled={disabled || !!problem}
              title={problem || '粘贴' + label}
              aria-label={'粘贴' + label}
              onClick={() => change(structuredClone(matching.values))}
            >
              粘贴
            </Button>
          )}
          <IconButton
            size="sm"
            variant="ghost"
            label={'复制' + label}
            icon={<Icon name="copy" />}
            disabled={disabled}
            onClick={() => copy({ group, values: structuredClone(groupValues(group, clip.effects)) })}
          />
          <IconButton
            size="sm"
            variant="ghost"
            label={'重置' + label}
            icon={<Icon name="undo" />}
            disabled={disabled || !marked}
            onClick={() => change(groupValues(group))}
          />
        </>
      }
    >
      {problem && (
        <p className="clip-warning" role="status">
          {problem}
        </p>
      )}
      <fieldset disabled={disabled}>{children}</fieldset>
    </InspectorSection>
  );
}
