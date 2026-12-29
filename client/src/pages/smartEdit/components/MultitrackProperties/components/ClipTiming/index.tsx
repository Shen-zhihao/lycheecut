// 原片段时码和曲线分开编辑，预选转场或调节长度不会移动片段，只有确认才改切点。
import { useMemo, useState } from 'react';
import { TimeInput } from '@/components/TemplateItemProperties';
import { Button, Icon, IconButton } from '@/components/ui';
import { FixedFade } from '@/pages/smartEdit/components/MultitrackProperties/components/ClipTiming/components/FixedFade';
import { TransitionEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/ClipTiming/components/TransitionEditor';
import { transitionJunctions } from '@/pages/smartEdit/lib/transitionPresets';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { Choice } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import {
  InspectorSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { curveOptions } from '@/pages/smartEdit/components/MultitrackProperties/data/curves';
import type {
  clipTiming,
  TransitionMode,
} from '@/pages/smartEdit/components/MultitrackProperties/lib/clipTiming';

type TimingProps = {
  editor: EffectEditor;
  app: EditorController;
  editing: MultitrackEditing;
  locked: boolean;
  audioOnly: boolean;
};

function transitionBlocked(app: EditorController, editing: MultitrackEditing, locked: boolean) {
  return (
    locked ||
    !app.timelineActive ||
    app.timeline !== editing.t ||
    !!editing.draft ||
    !!editing.ripple ||
    editing.linkedSelection
  );
}

export function BatchTransitionPresets({
  app,
  editing,
  locked,
}: Pick<TimingProps, 'app' | 'editing' | 'locked'>) {
  const { t, selectedIds } = editing;
  const points = useMemo(
    () => transitionJunctions({ timeline: t, assets: app.assets, timeMap: app.timeMap }, { selectedIds }),
    [t, selectedIds, app.assets, app.timeMap]
  );
  return (
    <InspectorSection title="选区批量转场" expanded>
      <TransitionEditor
        key={JSON.stringify([
          app.editorProject.generation,
          app.timelineBook.activeId,
          selectedIds,
          app.editorRevision,
        ])}
        app={app}
        editing={editing}
        blocked={transitionBlocked(app, editing, locked)}
        points={points}
        batch
      />
    </InspectorSection>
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
  const [showBatch, setShowBatch] = useState(false);
  const { t } = editing;
  const hasBatch = !audioOnly && t.clips.filter((item) => item.track === clip.track).length >= 3;
  const batch = showBatch && hasBatch;
  const points = useMemo(
    () =>
      transitionJunctions(
        { timeline: t, assets: app.assets, timeMap: app.timeMap },
        batch ? { trackId: clip.track } : { clipId: clip.id, mode }
      ),
    [t, app.assets, app.timeMap, clip, mode, batch]
  );
  const current = points.find((point) => point.right.id === clip.id);
  const overlap =
    current && current.left.start + current.left.duration === clip.start + clip.fade_in ? clip.fade_in : 0;
  const blocked = transitionBlocked(app, editing, locked || disabled);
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
      {!audioOnly && <FixedFade app={app} editing={editing} clip={clip} disabled={blocked} />}
      <div className="clip-subtitle">
        {batch ? '本轨批量转场' : audioOnly ? '与前片段交叉淡变' : '与前片段转场'}
        {!batch && overlap > 0 && <strong>{overlap} 帧</strong>}
      </div>
      {hasBatch && (
        <Button size="sm" aria-pressed={batch} disabled={blocked} onClick={() => setShowBatch(!batch)}>
          {batch ? '返回当前接点' : '批量选择本轨接点'}
        </Button>
      )}
      {!batch && !current ? (
        <p className="clip-note">请先选择同轨前一片段之后的片段。</p>
      ) : (
        <>
          {!batch && (
            <Choice
              label="重叠方式"
              value={mode}
              disabled={blocked}
              options={[
                ['extend', '延伸片头'],
                ['move', '移动整段'],
              ]}
              change={setMode}
            />
          )}
          <TransitionEditor
            key={JSON.stringify([
              batch,
              mode,
              app.editorRevision,
              current?.left.id,
              current?.range?.cut,
              overlap,
              clip.effects?.transition,
              clip.effects?.curve,
            ])}
            app={app}
            editing={editing}
            blocked={blocked}
            points={points}
            batch={batch}
          />
        </>
      )}
    </InspectorSection>
  );
}
