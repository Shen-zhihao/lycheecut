// 选区使用带裁剪偏移的存档帧。先验证各通道的完整结果，再一次写入撤销栈。
import {
  isTimelineFps,
  timelineLimits,
  type KeyframeChannel,
  type KeyframePoint,
  type TimelineClip,
} from '@/domain/timeline';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { parameters, validEase } from './index.ts';

export type KeyframeRef = { channel: KeyframeChannel; frame: number };
export type KeyframePreset = { fps: number; points: (KeyframePoint & { channel: KeyframeChannel })[] };
type BatchEdit =
  | { problem: string; commit?: never; selection?: never }
  | { problem?: never; commit: () => void; selection: KeyframeRef[] };

export function keyframeId({ channel, frame }: KeyframeRef) {
  return channel + ':' + frame;
}

export function visibleKeyframes(clip: TimelineClip, channels: KeyframeChannel[]) {
  const offset = clip.effects?.keyframeOffset ?? 0;
  return channels.flatMap((channel) =>
    (clip.effects?.keyframes?.[channel] ?? [])
      .filter(({ frame }) => frame >= offset && frame < offset + clip.duration)
      .map(({ frame }) => ({ channel, frame }))
  );
}

export function keyframeBatch(editor: EffectEditor, channels: KeyframeChannel[], fps: number) {
  const { clip } = editor;
  const current = clip.effects?.keyframes;
  const offset = clip.effects?.keyframeOffset ?? 0;
  const maxFrames = timelineLimits.projectSeconds * fps;
  const disabled = editor.disabled || clip.disabled || clip.effects?.disabled;
  const inside = (frame: number) => frame >= offset && frame < offset + clip.duration;
  function selectedPoints(selection: KeyframeRef[]) {
    const keys = new Set(selection.map(keyframeId));
    return channels.flatMap((channel) =>
      (current?.[channel] ?? [])
        .filter(({ frame }) => inside(frame) && keys.has(keyframeId({ channel, frame })))
        .map((point) => ({ channel, point }))
    );
  }

  function place(points: KeyframePreset['points'], removed?: Set<string>): BatchEdit {
    const keyframes = { ...current };
    for (const { channel, ...point } of points) {
      if (!inside(point.frame) || Math.abs(point.frame) > maxFrames)
        return { problem: parameters[channel].label + '会超出可编辑范围。' };
      let updated = keyframes[channel];
      if (!updated || updated === current?.[channel]) {
        updated = (updated ?? []).filter(({ frame }) => !removed?.has(keyframeId({ channel, frame })));
        keyframes[channel] = updated;
      }
      if (updated.length >= 32)
        return { problem: parameters[channel].label + '最多允许 32 个关键帧，含片外点。' };
      updated.push(point);
    }
    for (const channel of channels) {
      const target = keyframes[channel];
      if (!target || target === current?.[channel]) continue;
      target.sort((left, right) => left.frame - right.frame);
      if (target.some((point, index) => point.frame === target[index - 1]?.frame))
        return { problem: parameters[channel].label + '在目标帧有重合点，请调整位置。' };
    }
    return {
      selection: points.map(({ channel, frame }) => ({ channel, frame })),
      commit: () => editor.change({ keyframes }),
    };
  }

  function move(selection: KeyframeRef[], delta: number): BatchEdit {
    if (disabled) return { problem: '当前关键帧只读。' };
    if (!Number.isSafeInteger(delta) || !delta) return { problem: '请输入非零整数帧。' };
    const selected = selectedPoints(selection);
    if (!selected.length || selected.length !== selection.length)
      return { problem: '请重新选择片内关键帧。' };
    return place(
      selected.map(({ channel, point }) => ({ ...point, channel, frame: point.frame + delta })),
      new Set(selection.map(keyframeId))
    );
  }

  function copy(selection: KeyframeRef[]): KeyframePreset | undefined {
    const selected = selectedPoints(selection);
    if (disabled || !selected.length || selected.length !== selection.length) return;
    const first = Math.min(...selected.map(({ point }) => point.frame));
    return {
      fps,
      points: selected.map(({ channel, point }) => ({
        ...structuredClone(point),
        channel,
        frame: point.frame - first,
      })),
    };
  }

  function apply(preset: KeyframePreset, playhead: number): BatchEdit {
    if (disabled) return { problem: '当前关键帧只读。' };
    const origin = playhead - clip.start + offset;
    if (!Number.isSafeInteger(origin) || !inside(origin)) return { problem: '请将播放头移入当前片段。' };
    if (!isTimelineFps(preset.fps) || !preset.points.length) return { problem: '请重新复制关键帧预设。' };
    const placed: KeyframePreset['points'] = [];
    const destinations = new Set<string>();
    for (const point of preset.points) {
      const { channel, frame, value, curve, ease } = point;
      if (!channels.includes(channel)) return { problem: '当前片段不支持预设中的全部参数。' };
      const { min, max } = parameters[channel];
      if (
        !Number.isSafeInteger(frame) ||
        frame < 0 ||
        !Number.isFinite(value) ||
        value < min ||
        value > max ||
        (curve !== undefined && !['linear', 'hold', 'bezier'].includes(curve)) ||
        (ease !== undefined && !validEase(ease))
      )
        return { problem: '预设参数无效，请重新复制。' };
      const destination = origin + Math.round((frame * fps) / preset.fps);
      const id = keyframeId({ channel, frame: destination });
      if (destinations.has(id))
        return { problem: `${parameters[channel].label}按当前帧率换算后有重合点，请拉开间隔再复制。` };
      destinations.add(id);
      placed.push({ ...point, frame: destination, ...(ease && { ease: [...ease] }) });
    }
    return place(placed);
  }

  return { move, copy, apply };
}
