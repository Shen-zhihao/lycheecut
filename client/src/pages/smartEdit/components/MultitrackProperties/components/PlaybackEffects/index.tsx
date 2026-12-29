// 恒速可调整轨道占时，曲线和倒放只改变片内节奏，定格使用轨道局部帧。
import { useMemo, useState, type KeyboardEvent } from 'react';
import { Button, Input, Switch } from '@/components/ui';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { planClipSpeed, type ClipSpeedChange, type ClipSpeedPlan } from '@/pages/smartEdit/lib/clipSpeed';
import { Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import {
  EffectSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { SpeedRampControls } from './SpeedRampControls';

type PlaybackProps = {
  app: EditorController;
  editing: MultitrackEditing;
  editor: EffectEditor;
  frame: number;
  audioOnly: boolean;
};

type SpeedDraft = { field: 'speed' | 'duration'; text: string };

function SpeedControls({ app, editor }: Pick<PlaybackProps, 'app' | 'editor'>) {
  const { clip, disabled } = editor;
  const [draft, setDraft] = useState<SpeedDraft>();
  const [pitch, setPitch] = useState<boolean>();
  const [moveFollowing, setMoveFollowing] = useState(false);
  const [error, setError] = useState('');
  const { timeline, editing, assets } = app;
  const rate = (clip.sourceDuration ?? clip.duration) / clip.duration;
  const keepPitch = pitch ?? clip.keepPitch ?? true;
  const asset = assets[clip.asset];
  const hasSound = !clip.audioDetached && (asset?.kind === 'audio' || asset?.has_audio !== false);
  const preview = useMemo(() => {
    if (disabled || (!draft && pitch === undefined)) return;
    const options = { moveFollowing, keepPitch };
    const change: ClipSpeedChange =
      draft?.field === 'speed'
        ? { ...options, speed: Number(draft.text) }
        : { ...options, duration: draft ? Number(draft.text) : clip.duration };
    try {
      return planClipSpeed({ timeline, editing, assets }, clip.id, change);
    } catch (reason) {
      return reason instanceof Error ? reason.message : '无法调整片段速度，请核对时间和轨道。';
    }
  }, [disabled, draft, pitch, moveFollowing, keepPitch, clip.duration, clip.id, timeline, editing, assets]);
  const plan = typeof preview === 'object' ? preview : undefined;
  const problem = error || (typeof preview === 'string' ? preview : '');
  const pending =
    plan && (plan.duration !== clip.duration || keepPitch !== (clip.keepPitch ?? true)) ? plan : undefined;

  function clearDraft() {
    setDraft(undefined);
    setPitch(undefined);
    setError('');
  }
  function commit(result: ClipSpeedPlan) {
    if (disabled) return;
    app.setTimeline(result.timeline);
    if (result.editing !== editing) app.setEditing(result.editing);
    clearDraft();
  }
  function restore() {
    if (disabled) return;
    try {
      commit(planClipSpeed(app, clip.id, { speed: 1, keepPitch: true, moveFollowing }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法恢复原速，请检查片段间距。');
    }
  }
  function keydown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') clearDraft();
    else if (pending) commit(pending);
  }

  return (
    <>
      <div className="clip-time-grid">
        <label>
          恒定倍率
          <Input
            type="number"
            min={0.1}
            max={100}
            step="any"
            value={draft?.field === 'speed' ? draft.text : Number((plan?.speed ?? rate).toFixed(5))}
            aria-invalid={draft?.field === 'speed' && !!problem}
            onChange={(event) => {
              setError('');
              setDraft({ field: 'speed', text: event.currentTarget.value });
            }}
            onKeyDown={keydown}
          />
        </label>
        <label>
          占用时长（帧）
          <Input
            type="number"
            min={1}
            max={(timeline?.fps ?? 30) * 7200}
            step={1}
            value={draft?.field === 'duration' ? draft.text : (plan?.duration ?? clip.duration)}
            aria-invalid={draft?.field === 'duration' && !!problem}
            onChange={(event) => {
              setError('');
              setDraft({ field: 'duration', text: event.currentTarget.value });
            }}
            onKeyDown={keydown}
          />
        </label>
      </div>
      {hasSound && (
        <Switch
          label="保持音调"
          value={keepPitch}
          disabled={disabled}
          onChange={(value) => {
            setError('');
            setPitch(value);
          }}
        />
      )}
      <Switch
        label="移动本轨后续片段"
        value={moveFollowing}
        disabled={disabled}
        onChange={(value) => {
          setError('');
          setMoveFollowing(value);
        }}
      />
      {problem ? (
        <p className="clip-warning" role="alert">
          {problem}
        </p>
      ) : (
        <p className="clip-note" role="status">
          {plan
            ? `按整帧计算为 ${Number(plan.speed.toFixed(5))} 倍，${plan.duration} 帧。`
            : '输入 0.1 至 100 倍，或指定占用帧数。'}
          {!!plan?.moved &&
            `本轨后续 ${plan.moved} 段将${plan.duration > clip.duration ? '后移' : '前移'} ${Math.abs(plan.duration - clip.duration)} 帧。`}
          {!!plan?.captions && `同步调整 ${plan.captions} 句字幕。`}
        </p>
      )}
      <div className="clip-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={disabled || !pending}
          onClick={() => {
            if (pending) commit(pending);
          }}
        >
          应用变速
        </Button>
        <Button size="sm" disabled={disabled || (rate === 1 && clip.keepPitch !== false)} onClick={restore}>
          恢复原速
        </Button>
      </div>
    </>
  );
}

export function PlaybackEffects({ app, editing, editor, frame, audioOnly }: PlaybackProps) {
  const { clip, change, copied } = editor;
  const reason = clip.disabled
    ? '请先启用片段再调整播放速度。'
    : editing.linkedSelection
      ? '请选中画面调整联动音画的速度，或先分离原声。'
      : editing.selectedIds.length > 1
        ? '请单独选择一个片段调整播放速度。'
        : '';
  const disabled = editor.disabled || !!reason || !!editing.draft;
  const { reverse, freeze, ramp, speedRamp } = clip.effects ?? {};
  const frozen = !audioOnly && freeze !== undefined;
  const conflict =
    (frozen && copied?.group === 'playback' && copied.values.speedRamp) ||
    (speedRamp && copied?.group === 'freeze' && copied.values.freeze !== undefined);
  const playback = { ...editor, disabled, copied: conflict ? undefined : copied };
  const relative = frame - clip.start;
  const inside = relative >= 0 && relative < clip.duration;
  return (
    <>
      <EffectSection editor={playback} group="playback">
        {reason ? (
          <p className="clip-note">{reason}</p>
        ) : (
          <SpeedControls
            key={JSON.stringify([
              clip.id,
              clip.asset,
              clip.start,
              clip.in,
              clip.sourceDuration,
              clip.duration,
              clip.keepPitch,
              disabled,
            ])}
            app={app}
            editor={playback}
          />
        )}
        <SpeedRampControls
          key={JSON.stringify([clip.id, clip.asset, ramp, speedRamp, disabled])}
          editor={playback}
          frozen={frozen}
        />

        <Switch
          label="倒放"
          value={!!reverse}
          disabled={disabled}
          onChange={(reverse) => change({ reverse })}
        />
        <p className="clip-note">曲线与倒放保留片段占时，恢复原速时仍保留这两项设置。</p>
      </EffectSection>
      {!audioOnly && (
        <EffectSection editor={playback} group="freeze">
          <Switch
            label="定格"
            value={freeze !== undefined}
            disabled={disabled || (!!speedRamp && freeze === undefined)}
            onChange={(enabled) => change({ freeze: enabled ? (inside ? relative : 0) : undefined })}
          />
          {speedRamp && <p className="clip-note">定格前请先恢复匀速或改用预设曲线。</p>}
          {freeze !== undefined && (
            <>
              <Parameter
                label="定格帧"
                value={freeze}
                min={0}
                max={clip.duration - 1}
                unit="帧"
                change={(freeze) => change({ freeze })}
              />
              <Button
                size="sm"
                disabled={!inside || relative === freeze}
                onClick={() => change({ freeze: relative })}
              >
                取播放头所在帧
              </Button>
            </>
          )}
          <p className="clip-note">帧数从片段起点算起，首帧为 0。定格期间原声继续播放。</p>
        </EffectSection>
      )}
    </>
  );
}
