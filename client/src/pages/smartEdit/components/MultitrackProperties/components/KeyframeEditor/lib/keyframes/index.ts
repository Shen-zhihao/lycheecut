// 关键帧保留裁剪前的坐标，常规编辑限于片内，片外点需单独指定才能删除。
import type { KeyframeChannel, KeyframePoint } from '@/domain/timeline';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';

export type Ease = NonNullable<KeyframePoint['ease']>;
type Curve = NonNullable<KeyframePoint['curve']>;
export const defaultEase: Ease = [0.25, 0.1, 0.25, 1];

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

export function keyframeTrack(
  editor: EffectEditor,
  channel: KeyframeChannel,
  playhead: number,
  selectedFrame?: number
) {
  const { clip } = editor;
  const effects = clip.effects;
  const disabled = editor.disabled || !!clip.disabled || !!effects?.disabled;
  const points = effects?.keyframes?.[channel] ?? [];
  const offset = effects?.keyframeOffset ?? 0;
  const frame = playhead - clip.start + offset;
  // 片头向前延长后存档帧可为负，输入框仍以本片段的第一帧为 0。
  const firstFrame = Math.max(0, -108000 - offset);
  const lastFrame = Math.min(clip.duration - 1, 108000 - offset);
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
  else if (Math.abs(frame) > 108000) addReason = `请在片内第 ${firstFrame} 至 ${lastFrame} 帧之间添加。`;

  function save(updated: KeyframePoint[]) {
    if (disabled) return false;
    const keyframes = { ...effects?.keyframes };
    if (updated.length) keyframes[channel] = updated.sort((left, right) => left.frame - right.frame);
    else delete keyframes[channel];
    editor.change(
      Object.keys(keyframes).length ? { keyframes } : { keyframes: undefined, keyframeOffset: undefined }
    );
    return true;
  }

  function update(changes: Partial<KeyframePoint>) {
    return save(points.map((point) => (point === active ? { ...point, ...changes } : point)));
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
    add(value: number) {
      if (addReason || !validValue(value)) return false;
      const point: KeyframePoint = { frame, value };
      const right = points.findIndex((other) => other.frame > frame);
      if (right > 0 && points[right - 1].curve === 'hold') point.curve = 'hold';
      return save([...points, point]);
    },
    remove(target = active) {
      return !!target && points.includes(target) && save(points.filter((point) => point !== target));
    },
    move(localFrame: number) {
      const target = localFrame + offset;
      if (
        !active ||
        !Number.isSafeInteger(localFrame) ||
        localFrame < firstFrame ||
        localFrame > lastFrame ||
        points.some((point) => point.frame === target)
      )
        return false;
      return update({ frame: target });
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
      if (active?.curve !== 'bezier' || !next || ease[0] > ease[2]) return;
      if (!ease.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return;
      const current = active.ease ?? defaultEase;
      if (ease.some((value, index) => value !== current[index])) update({ ease });
    },
  };
}
