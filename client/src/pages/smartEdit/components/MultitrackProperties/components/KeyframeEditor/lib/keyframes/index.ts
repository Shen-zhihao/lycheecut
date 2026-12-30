// 关键帧保留裁剪前的坐标，常规编辑限于片内，片外点需单独指定才能删除。
import {
  timelineLimits,
  type ClipEffects,
  type KeyframeChannel,
  type KeyframePoint,
} from '@/domain/timeline';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime.ts';

export type Ease = NonNullable<KeyframePoint['ease']>;
type Curve = NonNullable<KeyframePoint['curve']>;
export type Position = { x: number; y: number };
type Keyframes = NonNullable<ClipEffects['keyframes']>;
export const defaultEase: Ease = [0.25, 0.1, 0.25, 1];

export function validEase(ease: Ease) {
  return (
    Array.isArray(ease) &&
    ease.length === 4 &&
    ease[0] <= ease[2] &&
    Array.from(ease).every((value) => Number.isFinite(value) && value >= 0 && value <= 1)
  );
}

// 以 y(t) = t 复用渲染端的横轴求逆，再用 de Casteljau 算法将左右控制点归一化。
function splitEase(ease: Ease, fraction: number) {
  const [x1, y1, x2, y2] = ease;
  const time = sampleKeyframes(
    [
      { frame: 0, value: 0, curve: 'bezier', ease: [x1, 1 / 3, x2, 2 / 3] },
      { frame: 1, value: 1 },
    ],
    fraction,
    0
  );

  function axis(first: number, second: number, t: number) {
    const mix = (left: number, right: number) => left * (1 - t) + right * t;
    const start = first * t;
    const middle = mix(first, second);
    const end = mix(second, 1);
    const control = mix(start, middle);
    const cut = mix(control, mix(middle, end));
    return [start / cut, control / cut];
  }

  const leftX = axis(x1, x2, time);
  const leftY = axis(y1, y2, time);
  const rightX = axis(1 - x2, 1 - x1, 1 - time);
  const rightY = axis(1 - y2, 1 - y1, 1 - time);
  const left: Ease = [leftX[0], leftY[0], leftX[1], leftY[1]];
  const right: Ease = [1 - rightX[1], 1 - rightY[1], 1 - rightX[0], 1 - rightY[0]];
  return { left, right };
}

export const parameters = {
  scale: { label: '缩放', min: 10, max: 300, unit: '%' },
  x: { label: '水平位置', min: -100, max: 100, unit: '%' },
  y: { label: '垂直位置', min: -100, max: 100, unit: '%' },
  rotation: { label: '旋转', min: -360, max: 360, unit: '°' },
  opacity: { label: '不透明度', min: 0, max: 100, unit: '%' },
  volume: { label: '音量', min: -60, max: 12, unit: 'dB' },
} satisfies Record<KeyframeChannel, { label: string; min: number; max: number; unit: string }>;

export function channelsFor(audioOnly: boolean, hasAudio: boolean) {
  const channels: KeyframeChannel[] = audioOnly ? [] : ['scale', 'x', 'y', 'rotation', 'opacity'];
  if (hasAudio) channels.push('volume');
  return channels;
}

export function moveHandle(ease: Ease, handle: 0 | 2, dx: number, dy: number): Ease {
  const next: Ease = [...ease];
  const min = handle === 0 ? 0 : ease[0];
  const max = handle === 0 ? ease[2] : 1;
  const x = Math.round((ease[handle] + dx) * 1000) / 1000;
  const y = Math.round((ease[handle + 1] + dy) * 1000) / 1000;
  if (dx) next[handle] = Math.max(min, Math.min(max, x));
  if (dy) next[handle + 1] = Math.max(0, Math.min(1, y));
  return next;
}

function saveKeyframes(editor: EffectEditor, keyframes: Keyframes) {
  editor.change(
    Object.keys(keyframes).length ? { keyframes } : { keyframes: undefined, keyframeOffset: undefined }
  );
  return true;
}

export function keyframeTrack(
  editor: EffectEditor,
  channel: KeyframeChannel,
  playhead: number,
  selectedFrame?: number,
  fps = 30
) {
  const { clip } = editor;
  const effects = clip.effects;
  const disabled = editor.disabled || !!clip.disabled || !!effects?.disabled;
  const points = effects?.keyframes?.[channel] ?? [];
  const offset = effects?.keyframeOffset ?? 0;
  const frame = playhead - clip.start + offset;
  // 片头向前延长后存档帧可为负，输入框仍以本片段的第一帧为 0。
  const maxFrames = timelineLimits.projectSeconds * fps;
  const firstFrame = Math.max(0, -maxFrames - offset);
  const lastFrame = Math.min(clip.duration - 1, maxFrames - offset);
  const inside = (at: number) => Number.isSafeInteger(at) && at >= offset && at < offset + clip.duration;
  const visible = points.filter((point) => inside(point.frame));
  const selected = visible.findIndex((point) => point.frame === selectedFrame);
  const after = visible.findIndex((point) => point.frame > frame);
  const index = selected >= 0 ? selected : after < 0 ? visible.length - 1 : Math.max(0, after - 1);
  const active = visible.at(index);
  const next = active && points.at(points.indexOf(active) + 1);
  const fallback =
    channel === 'volume'
      ? clip.volume_db
      : (effects?.[channel] ?? (channel === 'scale' || channel === 'opacity' ? 100 : 0));
  const { min, max } = parameters[channel];
  const validValue = (value: number) => Number.isFinite(value) && value >= min && value <= max;
  const occupied = visible.some((point) => point.frame === frame);
  let addReason = '';
  if (!inside(frame)) addReason = '请将播放头移入当前片段。';
  else if (occupied) addReason = '播放头处已有关键帧。';
  else if (points.length >= 32) addReason = '每个参数最多 32 个关键帧。';
  else if (firstFrame > lastFrame) addReason = '当前裁剪范围内没有可添加关键帧的位置。';
  else if (Math.abs(frame) > maxFrames) addReason = `请在片内第 ${firstFrame} 至 ${lastFrame} 帧之间添加。`;

  const right = addReason || disabled ? -1 : points.findIndex((point) => point.frame > frame);
  const start = points[right - 1];
  const split =
    start?.curve === 'bezier'
      ? splitEase(start.ease ?? defaultEase, (frame - start.frame) / (points[right].frame - start.frame))
      : undefined;
  const addWarning =
    split && (!inside(start.frame) || !validEase(split.left) || !validEase(split.right))
      ? '这段曲线无法原样拆分，添加后部分区间会重新插值。'
      : '';

  function save(updated?: KeyframePoint[]) {
    if (disabled || !updated) return false;
    const keyframes = { ...effects?.keyframes };
    if (updated.length) keyframes[channel] = updated;
    else delete keyframes[channel];
    return saveKeyframes(editor, keyframes);
  }

  function update(changes: Partial<KeyframePoint>) {
    return save(points.map((point) => (point === active ? { ...point, ...changes } : point)));
  }

  function previewMove(localFrame: number, value: number) {
    const target = localFrame + offset;
    if (
      disabled ||
      !active ||
      !validValue(value) ||
      !Number.isSafeInteger(localFrame) ||
      localFrame < firstFrame ||
      localFrame > lastFrame ||
      (target === active.frame && value === active.value) ||
      points.some((point) => point !== active && point.frame === target)
    )
      return;
    return points
      .map((point) => (point === active ? { ...point, frame: target, value } : point))
      .sort((left, right) => left.frame - right.frame);
  }

  // 先生成一个通道的候选结果。路径需要两轴都合法才能一次写入。
  function previewAt(value: number) {
    if (disabled || !validValue(value)) return;
    if (occupied) return points.map((point) => (point.frame === frame ? { ...point, value } : point));
    if (addReason) return;
    const point: KeyframePoint = { frame, value };
    const updated = [...points, point];
    if (start?.curve === 'hold') point.curve = 'hold';
    if (split) {
      point.curve = 'bezier';
      if (inside(start.frame) && validEase(split.left)) updated[right - 1] = { ...start, ease: split.left };
      point.ease = validEase(split.right) ? split.right : [...(start.ease ?? defaultEase)];
    }
    return updated.sort((left, right) => left.frame - right.frame);
  }

  return {
    disabled,
    points,
    offset,
    frame,
    firstFrame,
    lastFrame,
    visible,
    outside: points.filter((point) => !inside(point.frame)),
    active,
    index,
    next,
    fallback,
    inside: inside(frame),
    occupied,
    addReason,
    addWarning,
    previewAt,
    previewMove,
    add(value: number) {
      return !occupied && save(previewAt(value));
    },
    remove(target = active) {
      return !!target && points.includes(target) && save(points.filter((point) => point !== target));
    },
    move(localFrame: number, value = active?.value) {
      return value !== undefined && save(previewMove(localFrame, value));
    },
    setValue(value: number) {
      if (active && validValue(value) && value !== active.value) update({ value });
    },
    setCurve(curve: Curve) {
      if (!active || !next || curve === (active.curve ?? 'linear')) return;
      if (curve === 'bezier' && !active.ease) update({ curve, ease: [...defaultEase] });
      else update({ curve });
    },
    setEase(ease: Ease) {
      if (active?.curve !== 'bezier' || !next || !validEase(ease)) return;
      const current = active.ease ?? defaultEase;
      if (ease.some((value, index) => value !== current[index])) update({ ease });
    },
  };
}

// 两轴的选点时间取并集，未打点的轴只取样，明确添加或拖动时才补齐。
export function positionTrack(editor: EffectEditor, playhead: number, fps: number) {
  const x = keyframeTrack(editor, 'x', playhead, undefined, fps);
  const y = keyframeTrack(editor, 'y', playhead, undefined, fps);
  const { frame, disabled } = x;
  const keys = editor.clip.effects?.keyframes;
  const paired = x.occupied && y.occupied;
  const occupied = x.occupied || y.occupied;
  const position = {
    x: sampleKeyframes(x.points, frame, x.fallback),
    y: sampleKeyframes(y.points, frame, y.fallback),
  };
  const problem = disabled
    ? '当前关键帧只读。'
    : (!x.occupied && x.addReason) || (!y.occupied && y.addReason) || '';

  function preview(next: Position) {
    if (problem || (paired && next.x === position.x && next.y === position.y)) return;
    const horizontal = x.previewAt(next.x);
    const vertical = y.previewAt(next.y);
    if (!horizontal || !vertical) return;
    return { ...keys, x: horizontal, y: vertical };
  }

  function write(next: Position) {
    const updated = preview(next);
    return !!updated && saveKeyframes(editor, updated);
  }

  return {
    frame,
    position,
    paired,
    occupied,
    problem,
    preview,
    warning: x.addWarning || y.addWarning,
    add(next: Position = position) {
      return !paired && write(next);
    },
    move(next: Position) {
      return occupied && (next.x !== position.x || next.y !== position.y) && write(next);
    },
    remove() {
      if (disabled || !occupied) return false;
      const updated = { ...keys };
      for (const axis of ['x', 'y'] as const) {
        const points = keys?.[axis]?.filter((point) => point.frame !== frame);
        if (points?.length) updated[axis] = points;
        else delete updated[axis];
      }
      return saveKeyframes(editor, updated);
    },
  };
}
