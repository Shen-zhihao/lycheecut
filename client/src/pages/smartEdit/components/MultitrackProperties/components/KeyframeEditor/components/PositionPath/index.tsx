// XY 路径沿片内时间预览。选点和拖动不移动工程播放头，提交时只写当前帧的两个位置通道。
import { useCallback, useLayoutEffect, useState } from 'react';
import { Button, Icon, IconButton, Input } from '@/components/ui';
import type { ClipEffects } from '@/domain/timeline';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import KeyframeInput from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/KeyframeInput';
import KeyframePlot from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/KeyframePlot';
import {
  parameters,
  positionTrack,
  type Position,
} from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes';
import { graphSamples } from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes/curveSamples';
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

interface PositionPathProps {
  editor: EffectEditor;
  frame: number;
  fps: number;
  disabled: boolean;
  editCurve: (channel: 'x' | 'y', frame: number) => void;
}

function coordinates({ x, y }: Position) {
  return `X ${Number(x.toFixed(2))}% · Y ${Number(y.toFixed(2))}%`;
}

export default function PositionPath({ editor, frame, fps, disabled, editCurve }: PositionPathProps) {
  const { clip } = editor;
  const { effects } = clip;
  const offset = effects?.keyframeOffset ?? 0;
  const last = clip.duration - 1;
  const [selection, setSelection] = useState<number>();
  const [draft, setDraft] = useState<ClipEffects['keyframes']>();
  const cancel = useCallback(() => setDraft(undefined), []);
  useLayoutEffect(() => setSelection(undefined), [frame, clip.start, clip.duration]);
  const local = selection ?? frame - clip.start;
  const inside = local >= 0 && local <= last;
  const path = positionTrack(editor, clip.start + local, fps);
  const keys = draft ?? effects?.keyframes;
  const positionAt = (at: number) => ({
    x: sampleKeyframes(keys?.x, at, effects?.x ?? 0),
    y: sampleKeyframes(keys?.y, at, effects?.y ?? 0),
  });
  const project = ({ x, y }: Position) => ({ x: (x + 100) / 2, y: (y + 100) / 2 });
  const samples = graphSamples(offset, clip.duration, keys?.x, keys?.y).map((sample) => ({
    ...sample,
    ...project(positionAt(sample.frame)),
  }));
  const points = samples.filter((sample) => sample.key);
  const previous = points.filter((point) => point.frame < path.frame).at(-1);
  const next = points.find((point) => point.frame > path.frame);
  const position = positionAt(path.frame);
  const select = (at: number) => setSelection(at - offset);
  const atFrame = (at: number) => positionTrack(editor, clip.start + at - offset, fps);
  const { min, max } = parameters.x;
  const limit = (value: number) => Math.max(min, Math.min(max, Math.round(value * 100) / 100));

  return (
    <fieldset
      className="keyframe-editor"
      disabled={disabled}
      data-editor-shortcuts="off"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && selection !== undefined && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          setSelection(undefined);
        }
      }}
    >
      <div className="keyframe-preview">
        <div className="keyframe-readout">
          <span>
            {inside ? `${selection === undefined ? '播放头' : '预览'} · 第 ${local} 帧` : '播放头在片段外'}
          </span>
          {inside && <strong>{coordinates(position)}</strong>}
        </div>
        <KeyframePlot
          spatial
          clip={clip}
          label="XY 位置路径"
          samples={samples}
          selected={path.frame}
          cursor={inside ? project(position) : undefined}
          disabled={disabled}
          describe={(at) => `路径点 · 第 ${at - offset} 帧 · ${coordinates(positionAt(at))}`}
          select={select}
          cancel={cancel}
          add={({ x, y }) => {
            if (!path.occupied) path.add({ x: limit(x * 200 - 100), y: limit(y * 200 - 100) });
          }}
          remove={(at) => atFrame(at).remove()}
          move={(at, delta, gesture) => {
            const target = atFrame(at);
            const scale = gesture === 'keyboard' ? 1 : max - min;
            const start = target.position;
            const point = {
              x: delta.x ? limit(start.x + delta.x * scale) : start.x,
              y: delta.y ? limit(start.y + delta.y * scale) : start.y,
            };
            if (gesture === 'preview') setDraft(target.preview(point));
            else target.move(point);
          }}
        />
        <div className="keyframe-limits">
          <span>中心 (0, 0) · X 向右，Y 向下</span>
          <span>{points.length} 个路径点</span>
        </div>
        <Input
          type="range"
          aria-label="预览路径位置"
          aria-valuetext={`片内第 ${local} 帧，${coordinates(position)}`}
          value={Math.max(0, Math.min(last, local))}
          min={0}
          max={last}
          step={1}
          disabled={disabled || !last || !!draft}
          onChange={(event) => setSelection(event.currentTarget.valueAsNumber)}
        />
        <div className="keyframe-limits">
          <span>0 帧</span>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || selection === undefined}
            onClick={() => setSelection(undefined)}
          >
            跟随播放头
          </Button>
          <span>{last} 帧</span>
        </div>
      </div>
      <div className="keyframe-navigation">
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || !!path.problem || path.paired || !!draft}
          title={path.problem || '按预览位置添加 X 和 Y 关键帧'}
          onClick={() => path.add()}
        >
          {!path.paired && <Icon name="plus" size={14} />}
          {path.paired ? '已在此帧' : path.occupied ? '补齐路径点' : '添加路径点'}
        </Button>
        <div>
          <IconButton
            label="上一个路径点"
            size="sm"
            variant="ghost"
            icon={<Icon name="back" />}
            disabled={disabled || !previous}
            onClick={() => previous && select(previous.frame)}
          />
          <IconButton
            label="下一个路径点"
            size="sm"
            variant="ghost"
            icon={<Icon name="chevR" />}
            disabled={disabled || !next}
            onClick={() => next && select(next.frame)}
          />
          <IconButton
            label="删除路径点"
            size="sm"
            variant="ghost"
            icon={<Icon name="trash" />}
            disabled={disabled || !path.occupied || !!draft}
            onClick={() => path.remove()}
          />
        </div>
      </div>
      {path.occupied && (
        <div className="keyframe-inputs" key={path.frame}>
          {(['x', 'y'] as const).map((axis) => (
            <div key={axis}>
              <KeyframeInput
                label={`路径 ${axis.toUpperCase()}（%）`}
                value={position[axis]}
                min={parameters[axis].min}
                max={parameters[axis].max}
                disabled={disabled || !!path.problem || !!draft}
                change={(value) => path.move({ ...path.position, [axis]: value })}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled || !!draft || !keys?.[axis]?.some((point) => point.frame === path.frame)}
                onClick={() => editCurve(axis, path.frame)}
              >
                编辑 {axis.toUpperCase()} 曲线
              </Button>
            </div>
          ))}
        </div>
      )}
      {(path.problem || path.warning) && (
        <p className="clip-warning" role="status">
          {path.problem || path.warning}
        </p>
      )}
      <p className="clip-note">
        {path.occupied
          ? path.paired
            ? '拖动点或用方向键调整位置。'
            : '此帧仅有一个轴，移动会补齐另一轴。'
          : '滑动预览，点击网格在预览帧加点。'}
        Shift 加速，Esc 取消拖动，Delete 删除。虚线表示保持后跳变。
      </p>
    </fieldset>
  );
}
