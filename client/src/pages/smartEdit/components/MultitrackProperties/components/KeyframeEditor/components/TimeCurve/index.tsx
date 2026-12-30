// 在整段的时间和值域内编辑视频关键帧。拖动限制在相邻点之间，预览与提交共用同一组帧坐标。
import { useCallback, useState } from 'react';
import type { KeyframeChannel, KeyframePoint } from '@/domain/timeline';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import KeyframePlot from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/components/KeyframePlot';
import {
  keyframeTrack,
  parameters,
} from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes';
import { graphSamples } from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor/lib/keyframes/curveSamples';
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

interface TimeCurveProps {
  editor: EffectEditor;
  channel: Exclude<KeyframeChannel, 'volume'>;
  fps: number;
  track: ReturnType<typeof keyframeTrack>;
  select: (frame?: number) => void;
}

export default function TimeCurve({ editor, channel, fps, track, select }: TimeCurveProps) {
  const { clip } = editor;
  const { offset, frame, inside, disabled, fallback, visible } = track;
  const last = clip.duration - 1;
  const { min, max, label, unit } = parameters[channel];
  const [draft, setDraft] = useState<{ points: KeyframePoint[]; frame: number }>();
  const cancel = useCallback(() => setDraft(undefined), []);
  const points = draft?.points ?? track.points;
  const selected = draft?.frame ?? track.active?.frame;
  const valueAt = (at: number) => sampleKeyframes(points, at, fallback);
  const project = (at: number) => ({
    x: last ? ((at - offset) * 100) / last : 0,
    y: ((max - valueAt(at)) * 100) / (max - min),
  });
  const samples = graphSamples(offset, clip.duration, points).map((sample) => ({
    ...sample,
    ...project(sample.frame),
  }));
  const describe = (at: number) => `第 ${at - offset} 帧 · ${Number(valueAt(at).toFixed(2))} ${unit}`;
  const atFrame = (at: number) => keyframeTrack(editor, channel, clip.start + at - offset, at, fps);
  const limit = (value: number) => Math.max(min, Math.min(max, Math.round(value * 100) / 100));

  return (
    <>
      <div className="keyframe-limits">
        <span>
          {max} {unit}
        </span>
        <span>{draft ? describe(draft.frame) : '时间 →'}</span>
      </div>
      <KeyframePlot
        clip={clip}
        label={label + '时间曲线'}
        samples={samples}
        selected={selected}
        cursor={inside ? project(frame) : undefined}
        disabled={disabled}
        describe={(at) => label + '关键帧 · ' + describe(at)}
        select={select}
        cancel={cancel}
        add={({ x, y }) => {
          const at = Math.round(x * last) + offset;
          const target = atFrame(at);
          if (target.occupied || target.add(limit(max - y * (max - min)))) select(at);
        }}
        remove={(at) => {
          const target = atFrame(at);
          if (target.remove()) select((visible[target.index + 1] ?? visible[target.index - 1])?.frame);
        }}
        move={(at, delta, gesture) => {
          const target = atFrame(at);
          const { active, index } = target;
          if (!active || active.frame !== at) return;
          const first = index > 0 ? visible[index - 1].frame - offset + 1 : track.firstFrame;
          const end = visible[index + 1] ? visible[index + 1].frame - offset - 1 : track.lastFrame;
          const dx = gesture === 'keyboard' ? delta.x : Math.round(delta.x * last);
          const dy = gesture === 'keyboard' ? delta.y : delta.y * (max - min);
          const local = Math.min(end, Math.max(first, at - offset + dx));
          const value = dy ? limit(active.value - dy) : active.value;
          if (gesture === 'preview') {
            const preview = target.previewMove(local, value);
            setDraft(preview && { points: preview, frame: local + offset });
          } else if (target.move(local, value)) select(local + offset);
        }}
      />
      <div className="keyframe-limits">
        <span>
          {min} {unit}
        </span>
        <span>点击加点 · 拖动或方向键调整</span>
      </div>
    </>
  );
}
