// 原片段时码和曲线分开编辑，预选转场或调节长度不会移动片段，只有确认才改切点。
import { useState } from 'react';
import { TimeInput } from '@/components/TemplateItemProperties';
import { Button, Icon, IconButton } from '@/components/ui';
import type { ClipEffects } from '@/domain/timeline';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { Choice, Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import {
  InspectorSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { curveOptions } from '@/pages/smartEdit/components/MultitrackProperties/data/curves';
import {
  type clipTiming,
  transitionPatch,
  transitionRange,
  type TransitionRange,
  type TransitionMode,
} from '@/pages/smartEdit/components/MultitrackProperties/lib/clipTiming';
import { mergeEffects } from '@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups';

type Transition = NonNullable<ClipEffects['transition']>;
type TimingProps = {
  editor: EffectEditor;
  app: EditorController;
  editing: MultitrackEditing;
  locked: boolean;
  audioOnly: boolean;
};

function TransitionEditor({
  range,
  editor,
  app,
  editing,
  audioOnly,
}: Omit<TimingProps, 'locked'> & { range: TransitionRange }) {
  const { clip, disabled } = editor;
  const { initial, cut, overlap, maximum, minimum } = range;
  const current = clip.effects?.transition ?? 'dissolve';
  const [kind, setKind] = useState<Transition>(current);
  const [frames, setFrames] = useState(initial);
  const movement = frames - overlap;
  const extend = range.mode === 'extend';
  if (maximum < 1 || maximum < minimum) {
    return (
      <p className="clip-warning" role="status">
        前段可用 {range.left} 帧 · 本段可用 {Math.max(0, range.right)} 帧。
        {extend && !range.right
          ? '素材余量不足，可先裁剪片头，或选择移动整段。'
          : range.outgoing
            ? '片尾已有转场，不能平移。'
            : '请检查切点两侧的淡变与重叠范围。'}
      </p>
    );
  }
  const seconds = app.timeMap.toOutput(cut / 30) - app.timeMap.toOutput((cut - frames) / 30);
  const canRestore = overlap > 0 && minimum === 0;
  function apply(length: number, transition?: Transition) {
    if (disabled) return;
    const patch = transitionPatch(range, length, transition);
    editing.patch(clip.id, { ...patch.timing, effects: mergeEffects(clip.effects, patch.effects) });
  }
  return (
    <fieldset disabled={disabled} className="clip-transition">
      {!audioOnly && (
        <Choice
          label="转场样式"
          value={kind}
          disabled={disabled}
          options={[
            ['dissolve', '叠化'],
            ['black', '过黑'],
            ['wipe', '擦除'],
          ]}
          change={setKind}
        />
      )}
      <Parameter
        label="重叠时长"
        value={frames}
        min={Math.max(1, minimum)}
        max={maximum}
        unit="帧"
        change={setFrames}
      />
      <div className="clip-transition-info">
        <p>
          前段可用 {range.left} 帧 · 本段可用 {range.right} 帧
        </p>
        <p>
          可用 {Math.max(1, minimum)}–{maximum} 帧 · 选定 {seconds.toFixed(2)} 秒
        </p>
        {extend ? (
          <p>仅调整片头，片尾和后续镜头不动。</p>
        ) : (
          <p>
            {movement === 0 ? (
              '保留素材范围，整段移动。'
            ) : (
              <>
                应用后本段{movement > 0 ? '前移' : '后移'} {Math.abs(movement)} 帧，
                {movement > 0 && range.following ? '片尾空隙增加，' : ''}其他片段和字幕不动。
              </>
            )}
          </p>
        )}
        {canRestore && (
          <p>
            恢复时{extend ? '收回片头' : '整段后移'} {overlap} 帧。
          </p>
        )}
        {overlap > 0 && !canRestore && (
          <p className="clip-warning">
            {extend ? (
              range.outgoing ? (
                '恢复会影响相邻转场或片内效果，请先调整。'
              ) : (
                '恢复会裁掉定格帧或声音淡变，请先调整。'
              )
            ) : (
              <>
                {range.outgoing
                  ? '片尾已有转场。'
                  : range.following
                    ? '后方空间不足。'
                    : '已接近时间线上限。'}
                恢复切点需要向后留出 {overlap} 帧。
              </>
            )}
          </p>
        )}
      </div>
      <div className="clip-actions">
        <Button
          variant="primary"
          size="sm"
          disabled={movement === 0 && current === kind}
          onClick={(event) => {
            const invalid = event.currentTarget
              .closest('fieldset')
              ?.querySelector<HTMLInputElement>('input:invalid');
            if (invalid) invalid.reportValidity();
            else apply(frames, kind);
          }}
        >
          {overlap ? '更新转场' : '应用转场'}
        </Button>
        {overlap > 0 && (
          <Button size="sm" disabled={!canRestore} onClick={() => apply(0)}>
            恢复切点
          </Button>
        )}
      </div>
    </fieldset>
  );
}

export function ClipTiming({
  editor,
  app,
  editing,
  locked,
  audioOnly,
  timing,
  mode,
  setMode,
}: TimingProps & {
  timing: ReturnType<typeof clipTiming>;
  mode: TransitionMode;
  setMode: (mode: TransitionMode) => void;
}) {
  const { clip, change, disabled } = editor;
  const range = transitionRange(editing.t, clip, app.timeMap, app.assets[clip.asset], mode);
  const overlap = range.overlap ?? 0;
  function time(key: keyof typeof timing.values, label: string) {
    const fixed = key === 'fade_in' && overlap > 0;
    return (
      <TimeInput
        key={key}
        label={label}
        fps={editing.t.fps}
        value={timing.values[key]}
        disabled={locked || fixed}
        change={(seconds) => {
          if (locked || fixed) return;
          editing.patch(clip.id, timing.change(key, seconds));
        }}
      />
    );
  }
  return (
    <InspectorSection
      title="淡变与转场"
      marked={!!(clip.fade_in || clip.fade_out || clip.effects?.curve)}
      actions={
        !audioOnly && (
          <IconButton
            size="sm"
            variant="ghost"
            label="重置画面曲线"
            icon={<Icon name="undo" />}
            disabled={disabled || !clip.effects?.curve}
            onClick={() => change({ curve: undefined })}
          />
        )
      }
    >
      <div className="clip-time-grid">
        {time('fade_in', '淡入时长')}
        {time('fade_out', '淡出时长')}
      </div>
      {!audioOnly && (
        <Choice
          label="画面曲线"
          value={clip.effects?.curve ?? 'linear'}
          options={curveOptions}
          disabled={disabled}
          change={(curve) => change({ curve })}
        />
      )}
      <div className="clip-subtitle">
        与前片段{audioOnly ? '交叉淡变' : '转场'}
        {overlap > 0 && <strong>{overlap} 帧</strong>}
      </div>
      {range.cut === undefined ? (
        <p className="clip-note">{range.problem}</p>
      ) : (
        <>
          <Choice
            label="重叠方式"
            value={mode}
            disabled={disabled}
            options={[
              ['extend', '延伸片头'],
              ['move', '移动整段'],
            ]}
            change={setMode}
          />
          <TransitionEditor
            key={[
              mode,
              range.cut,
              range.minimum,
              range.maximum,
              range.initial,
              overlap,
              clip.effects?.transition,
            ].join(':')}
            range={range}
            editor={editor}
            app={app}
            editing={editing}
            audioOnly={audioOnly}
          />
        </>
      )}
    </InspectorSection>
  );
}
