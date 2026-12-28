// 在时间线菜单内编辑剪辑点、转场、单端淡变和片段音量，输入草稿不写工程。
import { useRef, useState } from 'react';
import { Button, Icon, Input } from '@/components/ui';
import { editPoint, type EditPointTarget } from '@/pages/smartEdit/components/EditPointMenu/lib/editPoint';
import {
  readPresets,
  savePreset,
  transitionOptions,
} from '@/pages/smartEdit/components/EditPointMenu/lib/transitionPresets';
import { curveOptions } from '@/pages/smartEdit/components/MultitrackProperties/data/curves';
import type { TransitionMode } from '@/pages/smartEdit/components/MultitrackProperties/lib/clipTiming';
import './style.css';

interface EditPointMenuProps extends EditPointTarget {
  close: () => void;
  onJoin?: (leftId: string, rightId: string) => void;
}

function command(label: string, run: () => void, disabled = false, current = false) {
  return (
    <Button
      key={label}
      role="menuitem"
      className="context-command"
      title={label}
      variant="ghost"
      size="sm"
      aria-current={current || undefined}
      disabled={disabled}
      onClick={run}
    >
      <span>{label}</span>
      {current && <Icon name="check" size={14} />}
    </Button>
  );
}

export default function EditPointMenu(props: EditPointMenuProps) {
  // 在同一个浮层中换片段或命中行时，不能沿用上次的数字草稿和整段移动选项。
  const key = JSON.stringify([
    props.app.editorRevision,
    props.clip.id,
    props.part,
    props.audio,
    props.linked,
  ]);
  return <EditPointControls key={key} {...props} />;
}

function EditPointControls(props: EditPointMenuProps) {
  const { audio, linked, close, onJoin } = props;
  const input = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<TransitionMode>('extend');
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState('');
  const point = editPoint(props, mode);
  const [presets, setPresets] = useState(() => {
    if (audio || point.kind !== 'transition') return [];
    try {
      return readPresets(localStorage);
    } catch {
      return [];
    }
  });

  function finish(problem: string) {
    if (problem) setError(problem);
    else close();
  }

  const join =
    point.join &&
    onJoin &&
    command('合并相邻片段', () => {
      const current = editPoint(props, mode).join;
      if (!current || current[0] !== point.join?.[0] || current[1] !== point.join?.[1]) {
        setError('剪辑点已变化，请重新选择。');
        return;
      }
      // 父菜单在无损合并校验通过后关闭，失败时保留原因。
      onJoin(...current);
    });
  if (point.kind === 'unavailable') {
    return (
      <div className="edit-point-menu">
        <p role="status">{error || point.problem}</p>
        {join}
      </div>
    );
  }

  const gain = point.kind === 'gain';
  const cut = point.kind === 'transition';
  const fade = point.kind === 'fade' && (point.head ? '淡入' : '淡出');
  const label = gain
    ? linked
      ? '原声音量'
      : '片段音量'
    : cut
      ? audio
        ? '交叉淡化时长'
        : '转场时长'
      : (audio ? '声音' : '画面') + fade;
  const value = draft === undefined ? point.value : draft.trim() ? Number(draft) : NaN;
  const fixed = point.kind === 'fade' && point.fixed;
  const problem = cut
    ? point.durationProblem(value)
    : !Number.isFinite(value) ||
        value < point.min ||
        value > point.max ||
        (!gain && !Number.isSafeInteger(value))
      ? gain
        ? '请输入 −60 到 12 dB 之间的音量。'
        : `请输入 0–${point.max} 的整帧时长。`
      : '';
  const unchanged = cut ? value === point.range.overlap : value === point.value;
  const submit = () => {
    if (problem || unchanged || fixed) return;
    finish(cut ? point.apply(value, point.current) : point.apply(value));
  };

  return (
    <div className="edit-point-menu">
      <div className="edit-point-value">
        <Button
          variant="bare"
          role="menuitem"
          aria-label={'编辑' + label}
          disabled={fixed || point.max < point.min}
          onClick={() => {
            input.current?.focus();
            input.current?.select();
          }}
        >
          {label}
        </Button>
        <Input
          ref={input}
          type="number"
          aria-label={label}
          aria-invalid={Boolean(problem) || undefined}
          required
          min={point.min}
          max={point.max}
          step={gain ? 'any' : 1}
          disabled={fixed || point.max < point.min}
          value={draft ?? point.value}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            setError('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' || event.key === 'Tab') return;
            event.stopPropagation();
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        {gain ? 'dB' : '帧'}
      </div>
      {(error || problem) && <p role="alert">{error || problem}</p>}
      {gain && (
        <>
          {props.clip.audioMuted && <p>本段已静音，调整音量后仍保留静音。</p>}
          {command('应用音量', submit, !!problem || unchanged)}
          {command('恢复 0 dB', () => finish(point.apply(0)), point.value === 0)}
        </>
      )}
      {point.kind === 'fade' && (
        <>
          {linked && <p>只调整联动原声，画面不变。</p>}
          {fixed ? (
            <p>淡入时长由转场控制，请在转场上调整。</p>
          ) : (
            <>
              {command('应用' + fade, submit, !!problem || unchanged)}
              {command('重置' + fade, () => finish(point.apply(0)), point.value === 0)}
              {point.independent &&
                command('恢复跟随' + (linked ? '画面' : '片段'), () => finish(point.follow()))}
            </>
          )}
          <p className="edit-point-section">{audio ? '声音' : '画面'}曲线 · 本段淡入淡出共用</p>
          {curveOptions.map(([curve, name]) =>
            command(
              name,
              () => finish(point.changeCurve(curve)),
              point.curve === curve,
              point.curve === curve
            )
          )}
        </>
      )}
      {cut && (
        <>
          <p>
            前段可用 {point.leftFrames} 帧 · 后段可用 {point.range.right} 帧
          </p>
          <p>
            {mode === 'extend' ? (
              '只调整后段片头，片尾不动。'
            ) : (
              <>
                {problem || unchanged
                  ? '移动整个后段'
                  : `后段${value > point.range.overlap ? '前' : '后'}移 ${Math.abs(value - point.range.overlap)} 帧`}
                ，后续片段和字幕不动。
              </>
            )}
          </p>
          {audio ? (
            command(point.range.overlap ? '更新交叉淡化' : '添加交叉淡化', submit, !!problem || unchanged)
          ) : (
            <>
              {transitionOptions.map(([transition, name]) => {
                const active = point.range.overlap > 0 && transition === point.current;
                return command(
                  name,
                  () => finish(point.apply(value, transition)),
                  !!problem || active,
                  active
                );
              })}
              {point.range.overlap > 0 && command('更新转场时长', submit, !!problem || unchanged)}
            </>
          )}
          {point.range.overlap > 0 && (
            <>
              {command(
                audio ? '移除交叉淡化' : '移除转场',
                () => finish(point.apply(0)),
                point.range.minimum > 0
              )}
              <p>
                {point.range.minimum > 0
                  ? '恢复切点会影响相邻片段或片内效果，请先调整。'
                  : `移除时${mode === 'extend' ? '收回后段片头' : '后段整体后移'} ${point.range.overlap} 帧。`}
              </p>
            </>
          )}
          {join}
          {command(mode === 'extend' ? '改为移动整个后段' : '改为延伸后段片头', () => {
            setError('');
            setMode(mode === 'extend' ? 'move' : 'extend');
          })}
          {!audio && (point.range.overlap > 0 || presets.length > 0) && (
            <>
              <p className="edit-point-section">本地预设 · 每种样式保留一份</p>
              {point.range.overlap > 0 &&
                command(
                  '保存转场预设',
                  () => {
                    try {
                      savePreset(point.current, value, localStorage);
                      setPresets(readPresets(localStorage));
                      setError('');
                    } catch {
                      setError('无法保存本地预设，请检查本机存储权限。');
                    }
                  },
                  !!problem ||
                    presets.some((preset) => preset.transition === point.current && preset.frames === value)
                )}
              {presets.map(({ transition, frames }) => {
                const name = transitionOptions.find(([key]) => key === transition)?.[1];
                const invalid = point.durationProblem(frames);
                const active = point.current === transition && point.range.overlap === frames;
                return command(
                  `应用预设 · ${name} ${frames} 帧${invalid ? '（余量不足）' : ''}`,
                  () => finish(point.apply(frames, transition)),
                  !!invalid || active,
                  active
                );
              })}
            </>
          )}
        </>
      )}
    </div>
  );
}
