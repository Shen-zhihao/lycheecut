// 片段关键帧检查器，播放头用于取样和添加，选中点用于调整时间、数值和出段曲线。
import { useMemo, useState } from 'react';
import { Button, Icon, IconButton, Selector } from '@/components/ui';
import type { KeyframeChannel } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  InspectorSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import BezierEditor from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/BezierEditor';
import CurvePreview from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/CurvePreview';
import KeyframeBatch from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/KeyframeBatch';
import KeyframeInput from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/KeyframeInput';
import PositionPath from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/PositionPath';
import TimeCurve from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/TimeCurve';
import type { KeyframePreset } from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes/batch';
import {
  channelsFor,
  defaultEase,
  keyframeTrack,
  parameters,
  type Ease,
} from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes';
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import { useBindings } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';
import './style.css';

export type { KeyframePreset };

interface KeyframeEditorProps {
  fps: number;
  editor: EffectEditor;
  frame: number;
  audioOnly: boolean;
  hasAudio: boolean;
  preset?: KeyframePreset;
  onCopyPreset?: (preset: KeyframePreset) => void;
}

export default function KeyframeEditor({
  fps,
  editor,
  frame,
  audioOnly,
  hasAudio,
  preset,
  onCopyPreset,
}: KeyframeEditorProps) {
  const { clip } = editor;
  const bindings = useBindings();
  const [localPreset, setLocalPreset] = useState<KeyframePreset>();
  const [pathOpen, setPathOpen] = useState(false);
  const [previewEase, setPreviewEase] = useState<Ease>();
  const [selection, setSelection] = useState<{ channel: KeyframeChannel; frame?: number }>();
  const audible = hasAudio && !clip.audioDetached;
  const channels = useMemo(() => channelsFor(audioOnly, audible), [audioOnly, audible]);
  const keyframes = clip.effects?.keyframes;
  const marked = channels.find((key) => keyframes?.[key]?.length);
  const channel = channels.find((key) => key === selection?.channel) ?? marked ?? channels[0];
  if (!channel)
    return (
      <InspectorSection title="关键帧与曲线">
        <p className="clip-note">当前片段没有可调节的声音。</p>
      </InspectorSection>
    );

  const track = keyframeTrack(
    editor,
    channel,
    frame,
    selection?.channel === channel ? selection.frame : undefined,
    fps
  );
  const { disabled, active, next, points, visible, index, offset, inside } = track;
  const parameter = parameters[channel];
  const local = frame - clip.start;
  const last = clip.duration - 1;
  const preview =
    previewEase && active && channel !== 'volume' ? { ...active, ease: previewEase } : undefined;
  const displayPoints = preview ? points.map((point) => (point === active ? preview : point)) : points;
  const value = sampleKeyframes(displayPoints, track.frame, track.fallback);
  const atPoint = active?.frame === track.frame;
  const previous = visible[index - 1];
  const following = visible[index + 1];
  const select = (at?: number) => setSelection({ channel, frame: at });
  const position = (at: number) => (last ? (at / last) * 100 : 0) + '%';
  const curve = active?.curve ?? 'linear';

  return (
    <InspectorSection title="关键帧与曲线" marked={!!marked}>
      {!audioOnly && (
        <div className="keyframe-curves" role="group" aria-label="关键帧编辑方式" data-editor-shortcuts="off">
          <Button
            variant="bare"
            size="sm"
            disabled={disabled}
            aria-pressed={!pathOpen}
            onClick={() => setPathOpen(false)}
          >
            时间曲线
          </Button>
          <Button
            variant="bare"
            size="sm"
            disabled={disabled}
            aria-pressed={pathOpen}
            onClick={() => setPathOpen(true)}
          >
            位置路径
          </Button>
        </div>
      )}
      {!audioOnly && pathOpen ? (
        <PositionPath
          key={[clip.id, offset, disabled].join(':')}
          editor={editor}
          frame={frame}
          fps={fps}
          disabled={disabled}
          editCurve={(channel, frame) => {
            setSelection({ channel, frame });
            setPathOpen(false);
          }}
        />
      ) : (
        renderChannel()
      )}
    </InspectorSection>
  );

  function renderChannel() {
    return (
      <fieldset
        className="keyframe-editor"
        disabled={disabled}
        key={[clip.id, offset, disabled].join(':')}
        onKeyDown={(event) => {
          if (matchesKey(bindings.remove, event) || matchesKey(bindings.split, event))
            event.stopPropagation();
        }}
      >
        <div className="clip-choice">
          <span>参数</span>
          <Selector
            label="关键帧参数"
            hideLabel
            size="sm"
            disabled={disabled || channels.length === 1}
            value={channel}
            options={channels.map((key) => {
              const count = keyframes?.[key]?.length;
              return { value: key, label: parameters[key].label + (count ? ' · ' + count + ' 点' : '') };
            })}
            onChange={(value) => {
              const selected = channels.find((key) => key === value);
              if (selected && !disabled) setSelection({ channel: selected });
            }}
          />
        </div>
        <div className="keyframe-preview">
          <div className="keyframe-readout">
            <span>{inside ? `播放头 · 第 ${local} 帧` : '播放头在片段外'}</span>
            {inside && (
              <strong>
                {Number(value.toFixed(2))} {parameter.unit}
              </strong>
            )}
          </div>
          {channel !== 'volume' && (
            <TimeCurve
              key={channel}
              editor={editor}
              channel={channel}
              fps={fps}
              track={preview ? { ...track, points: displayPoints } : track}
              select={select}
            />
          )}
          <div className="keyframe-ruler" role="group" aria-label="片内关键帧位置">
            {inside && (
              <span className="keyframe-playhead" aria-hidden="true" style={{ left: position(local) }} />
            )}
            {visible.map((point, pointIndex) => (
              <Button
                key={point.frame}
                variant="bare"
                className="keyframe-marker"
                style={{ left: position(point.frame - offset) }}
                title={`第 ${point.frame - offset} 帧 · ${Number(point.value.toFixed(2))} ${parameter.unit}`}
                aria-label={`选中第 ${point.frame - offset} 帧的关键帧`}
                aria-pressed={point === active}
                tabIndex={point === active ? 0 : -1}
                onClick={() => select(point.frame)}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                  event.preventDefault();
                  const target = pointIndex + (event.key === 'ArrowLeft' ? -1 : 1);
                  if (!visible[target]) return;
                  select(visible[target].frame);
                  event.currentTarget.parentElement
                    ?.querySelectorAll<HTMLButtonElement>('button')
                    [target]?.focus();
                }}
              />
            ))}
          </div>
          <div className="keyframe-limits">
            <span>0 帧</span>
            <span>{points.length} / 32 点</span>
            <span>{last} 帧</span>
          </div>
        </div>
        <div className="keyframe-navigation">
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || atPoint || (!track.occupied && !!track.addReason)}
            title={track.addReason || '在播放头添加关键帧'}
            onClick={() => {
              if (!disabled && (track.occupied || track.add(value))) select(track.frame);
            }}
          >
            {!track.occupied && <Icon name="plus" size={14} />}
            {track.occupied ? (atPoint ? '已在此帧' : '选中此点') : '添加关键帧'}
          </Button>
          <div>
            <IconButton
              label="上一个关键帧"
              size="sm"
              variant="ghost"
              icon={<Icon name="back" />}
              disabled={disabled || !previous}
              onClick={() => select(previous.frame)}
            />
            <span>
              {index + 1} / {visible.length}
            </span>
            <IconButton
              label="下一个关键帧"
              size="sm"
              variant="ghost"
              icon={<Icon name="chevR" />}
              disabled={disabled || !following}
              onClick={() => select(following.frame)}
            />
            <IconButton
              label="删除选中的关键帧"
              size="sm"
              variant="ghost"
              icon={<Icon name="trash" />}
              disabled={disabled || !active}
              onClick={() => {
                if (track.remove()) select((following ?? previous)?.frame);
              }}
            />
          </div>
        </div>
        {disabled && <p className="clip-note">{clip.disabled ? '片段已禁用。' : '当前关键帧只读。'}</p>}
        {!disabled && track.addReason && !track.occupied && <p className="clip-note">{track.addReason}</p>}
        {track.addWarning && (
          <p className="clip-warning" role="status">
            {track.addWarning}
          </p>
        )}
        <KeyframeBatch
          editor={editor}
          channels={channels}
          frame={frame}
          fps={fps}
          disabled={disabled}
          preset={onCopyPreset ? preset : localPreset}
          onCopyPreset={onCopyPreset ?? setLocalPreset}
          onSelect={setSelection}
        />
        {track.outside.length > 0 && (
          <details key={channel} className="keyframe-outside">
            <summary>片段外的关键帧（{track.outside.length}）</summary>
            <p className="clip-note">这些点仍可能影响片内曲线。删除只作用于本片段。</p>
            <div>
              {track.outside.map((point) => {
                const at = point.frame - offset;
                const when = at < 0 ? `首帧前 ${-at} 帧` : `末帧后 ${at - last} 帧`;
                return (
                  <div className="keyframe-readout" key={point.frame}>
                    <span>
                      {when} · {Number(point.value.toFixed(2))} {parameter.unit}
                    </span>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      label={`删除${when}的${parameter.label}关键帧`}
                      icon={<Icon name="trash" />}
                      disabled={disabled}
                      onClick={() => track.remove(point)}
                    />
                  </div>
                );
              })}
            </div>
          </details>
        )}
        {!active && inside && !disabled && !track.addReason && (
          <p className="clip-note">点击添加，记录播放头所在帧的{parameter.label}。</p>
        )}
        {active && (
          <div
            className="keyframe-detail"
            key={channel + ':' + active.frame}
            onFocusCapture={() => {
              if (selection?.frame !== active.frame) select(active.frame);
            }}
          >
            <div className="keyframe-readout">
              <span>选中点 · 片内第 {active.frame - offset} 帧</span>
              <time title="时间线源时码">{frameTime(clip.start + active.frame - offset, fps)}</time>
            </div>
            <div className="keyframe-inputs">
              <KeyframeInput
                label="时间（帧）"
                value={active.frame - offset}
                min={track.firstFrame}
                max={track.lastFrame}
                integer
                occupied={(at) => visible.some((point) => point !== active && point.frame === at + offset)}
                change={(at) => {
                  if (track.move(at)) select(at + offset);
                }}
                disabled={disabled || track.firstFrame === track.lastFrame}
              />
              <KeyframeInput
                label={`${parameter.label}（${parameter.unit}）`}
                value={active.value}
                min={parameter.min}
                max={parameter.max}
                change={track.setValue}
                disabled={disabled}
              />
            </div>
            {(track.firstFrame > 0 || track.lastFrame < last) && (
              <p className="clip-note">
                可编辑片内第 {track.firstFrame} 至 {track.lastFrame} 帧。
              </p>
            )}
            {next ? (
              <>
                <div className="keyframe-readout">
                  <span>到下一点的曲线</span>
                  <span>
                    {next.frame - active.frame} 帧{!following && ' · 终点在片段外'}
                  </span>
                </div>
                <div className="keyframe-curves" role="group" aria-label="关键帧插值方式">
                  {(
                    [
                      ['linear', '线性'],
                      ['hold', '保持'],
                      ['bezier', '贝塞尔'],
                    ] as const
                  ).map(([type, label]) => (
                    <Button
                      key={type}
                      variant="bare"
                      size="sm"
                      aria-pressed={curve === type}
                      onClick={() => track.setCurve(type)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <CurvePreview start={preview ?? active} end={next} channel={channel} fps={fps} />
                {curve === 'bezier' ? (
                  <BezierEditor
                    ease={active.ease ?? defaultEase}
                    disabled={disabled}
                    change={track.setEase}
                    onPreview={channel === 'volume' ? undefined : setPreviewEase}
                  />
                ) : (
                  <p className="clip-note">
                    {curve === 'hold' ? '保持当前值，到下一点时切换。' : '在两点之间匀速变化。'}
                  </p>
                )}
              </>
            ) : (
              <p className="clip-note">
                {previous
                  ? '末点之后保持当前值。选择上一个点可调整曲线。'
                  : track.firstFrame === track.lastFrame
                    ? '仅有一个可编辑帧，保持当前值。'
                    : '再添加一个关键帧即可调整曲线。'}
              </p>
            )}
          </div>
        )}
      </fieldset>
    );
  }
}
