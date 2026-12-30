// 跟踪结果只在确认时转换为可编辑的图文、蒙版或画面关键帧，工程与素材均不被直接改写。
import type { Timeline, TimelineClip, TimelineGraphic, RegionMask } from '@/domain/timeline';
import type { MotionResult } from '@/pages/smartEdit/components/MotionAnalysis';

export type MotionTarget =
  | { kind: 'stabilize'; strength: number }
  | { kind: 'blur'; strength: number }
  | { kind: 'label'; text: string; strength?: number }
  | { kind: 'graphic'; id: string };

const clamp = (v: number) => Math.min(100, Math.max(0, v));
const rounded = (v: number) => Math.round(v * 10000) / 10000;
const bounded = (n: number, low: number, high: number) => Number.isFinite(n) && n >= low && n <= high;
function projectTrack(timeline: Timeline, clip: TimelineClip, analysis: MotionResult) {
  const { samples, width, height, box } = analysis;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !bounded(box.width, 0.01, 100) ||
    !bounded(box.height, 0.01, 100) ||
    samples.length < 2 ||
    samples.length > 32 ||
    samples[0].frame !== 0 ||
    samples.at(-1)?.frame !== clip.duration - 1 ||
    samples.some(
      (sample, i) =>
        !Number.isSafeInteger(sample.frame) ||
        sample.frame < 0 ||
        (i > 0 && sample.frame <= samples[i - 1].frame) ||
        !bounded(sample.x, 0, 100) ||
        !bounded(sample.y, 0, 100) ||
        !bounded(sample.confidence, 0, 1) ||
        (sample.width !== undefined && !bounded(sample.width, 0.01, 100)) ||
        (sample.height !== undefined && !bounded(sample.height, 0.01, 100))
    )
  )
    throw Error('轨迹未覆盖完整片段或坐标无效，请重新分析。');
  const fx = clip.effects;
  const subject =
    analysis.kind === 'track' &&
    samples.every((sample) => sample.width !== undefined && sample.height !== undefined);
  if (
    fx?.disabled ||
    (fx?.reverse && !subject) ||
    fx?.freeze !== undefined ||
    fx?.speedRamp ||
    (fx?.ramp && fx.ramp !== 'normal') ||
    (clip.sourceDuration ?? clip.duration) !== clip.duration
  )
    throw Error('请先恢复正常播放并启用片段效果。');
  if (
    (!subject && (fx?.rotation || (fx?.motion && fx.motion !== 'still') || (fx?.scale ?? 100) !== 100)) ||
    [fx?.keyframes?.scale, fx?.keyframes?.rotation, fx?.keyframes?.x, fx?.keyframes?.y].some(
      (keys) => keys?.length
    )
  )
    throw Error('已有画面变换或位置关键帧。请在时间线副本中还原构图后绑定，避免覆盖原动画。');
  const cover = fx?.fit === 'cover';
  const scale = cover
    ? Math.max(timeline.width / width, timeline.height / height)
    : Math.min(timeline.width / width, timeline.height / height);
  const factorX = (width * scale) / timeline.width;
  const factorY = (height * scale) / timeline.height;
  const anchorX = cover ? 50 + (fx?.x ?? 0) / 2 : 50;
  const anchorY = cover ? 50 + (fx?.y ?? 0) / 2 : 50;
  // 抠图以源画面为准，图文和钢笔框以画布为准，按合成器的顺序做适配、缩放和旋转。
  const angle = ((fx?.rotation ?? 0) * Math.PI) / 180;
  const sine = Math.sin(angle),
    cosine = Math.cos(angle);
  const aspect = timeline.width / timeline.height;
  const movement = fx?.motion;
  const initialScale = (fx?.scale ?? 100) / 100;
  const ordered = fx?.reverse ? [...samples].reverse() : samples;
  return ordered.map((sample) => {
    const frame = fx?.reverse ? clip.duration - 1 - sample.frame : sample.frame;
    let zoom = initialScale;
    if (initialScale > 1 && movement && movement !== 'still') {
      const time = Math.min(
        1,
        ((fx?.motionOffset ?? 0) + frame) / Math.max(1, (fx?.motionLength ?? clip.duration) - 1)
      );
      const amount =
        movement === 'pulse'
          ? Math.min(1, 3 * Math.min(time, 1 - time))
          : movement === 'out'
            ? 1 - time
            : time;
      zoom = 1 + (initialScale - 1) * amount * amount * (3 - 2 * amount);
    }
    const x = (sample.x - anchorX) * factorX + anchorX - 50;
    const y = (sample.y - anchorY) * factorY + anchorY - 50;
    const w = (sample.width ?? box.width) * factorX;
    const h = (sample.height ?? box.height) * factorY;
    return {
      frame,
      x: rounded(50 + ((1 - zoom) * (fx?.x ?? 0)) / 2 + zoom * (x * cosine - (y * sine) / aspect)),
      y: rounded(50 + ((1 - zoom) * (fx?.y ?? 0)) / 2 + zoom * (x * sine * aspect + y * cosine)),
      width: zoom * (Math.abs(cosine) * w + (Math.abs(sine) * h) / aspect),
      height: zoom * (Math.abs(cosine) * h + Math.abs(sine) * w * aspect),
    };
  });
}

function stabilize(
  clip: TimelineClip,
  points: { frame: number; x: number; y: number }[],
  fps: number,
  strength: number
) {
  if (!bounded(strength, 1, 100)) throw Error('请设置 1 至 100 的防抖强度。');
  // 用时间加权的短窗平滑运动路径，减少高频抖动，保留长时平移。
  const radius = Math.max(2, Math.round(fps * 0.36));
  const path = points.map((point, index) => {
    let weight = 0,
      x = 0,
      y = 0;
    for (const other of points) {
      const distance = Math.abs(point.frame - other.frame);
      if (distance > radius) continue;
      const w = (radius + 1 - distance) ** 2;
      weight += w;
      x += w * other.x;
      y += w * other.y;
    }
    return {
      frame: points[index].frame + (clip.effects?.keyframeOffset ?? 0),
      x: ((x / weight - point.x) * strength) / 100,
      y: ((y / weight - point.y) * strength) / 100,
    };
  });
  const margin = Math.max(...path.map(({ x, y }) => Math.max(Math.abs(x), Math.abs(y))));
  if (margin < 0.005) throw Error('未检测到需要补偿的明显抖动，可以保留原片。');
  if (margin > 12) throw Error('画面移动过大，请降低防抖强度或重新框选稳定背景。');
  // 移动一个画幅百分比需要两个位置单位，预留插值边界避免黑边。
  const zoom = Math.ceil(102 / (1 - (2 * margin) / 100));
  const keys = (axis: 'x' | 'y') =>
    path.map((item) => ({ frame: item.frame, value: rounded((item[axis] * 2 * zoom) / 100) }));
  return {
    ...clip,
    effects: {
      ...clip.effects,
      keyframes: {
        ...clip.effects?.keyframes,
        x: keys('x'),
        y: keys('y'),
        scale: [{ frame: path[0].frame, value: zoom }],
      },
    },
  };
}

export function bindMotion<T extends Timeline>(timeline: T, analysis: MotionResult, target: MotionTarget): T {
  const clip = timeline.clips.find((item) => item.id === analysis.clipId);
  const track = timeline.tracks.find((item) => item.id === clip?.track);
  if (!clip || !track || track.locked || track.hidden || track.kind !== 'video' || clip.disabled)
    throw Error('片段或轨道状态已变化，请重新选取。');
  if ((analysis.kind === 'stabilize') !== (target.kind === 'stabilize')) throw Error('请重新选择轨迹用途。');
  const points = projectTrack(timeline, clip, analysis);
  if (target.kind === 'stabilize') {
    if (clip.effects?.regionMask) throw Error('请先完成防抖再跟踪蒙版，避免错位。');
    const changed = stabilize(clip, points, timeline.fps, target.strength);
    return { ...timeline, clips: timeline.clips.map((item) => (item === clip ? changed : item)) };
  }
  if (points.some((pt) => !bounded(pt.x, 0, 100) || !bounded(pt.y, 0, 100)))
    throw Error('目标中心在当前裁框之外，请调整取景后重试。');
  if (target.kind === 'blur') {
    if (!bounded(target.strength, 1, 100)) throw Error('请设置模糊强度。');
    if (clip.effects?.regionMask) throw Error('片段已有钢笔蒙版，请先移除或在副本上操作。');
    const keys = points.map(({ frame, x, y, width, height }) => {
      const left = clamp(x - width / 2),
        right = clamp(x + width / 2);
      const top = clamp(y - height / 2),
        bottom = clamp(y + height / 2);
      return {
        frame,
        points: [
          { x: left, y: top },
          { x: right, y: top },
          { x: right, y: bottom },
          { x: left, y: bottom },
        ],
      };
    });
    const regionMask: RegionMask = {
      mode: 'blur',
      inverted: false,
      blur: target.strength,
      feather: 10,
      points: keys[0].points,
      keyframes: keys,
    };
    return {
      ...timeline,
      clips: timeline.clips.map((item) =>
        item === clip ? { ...item, effects: { ...item.effects, regionMask } } : item
      ),
    };
  }
  const graphics = timeline.graphics ?? [];
  const first = points[0];
  const path = points.map(({ frame, x, y }) => ({ frame, x: rounded(x - first.x), y: rounded(y - first.y) }));
  if (target.kind === 'graphic') {
    const layer = graphics.find((item) => item.id === target.id);
    if (!layer || layer.disabled || layer.motionPath?.length)
      throw Error('请选择启用且未绑定其他轨迹的图文。');
    if (layer.start >= clip.start + clip.duration || layer.start + layer.duration <= clip.start)
      throw Error('图文与所选片段没有重叠区间。');
    const offset = layer.start - clip.start;
    // 以图层当前位置为基点，区间外保持首尾位置。只保存图层局部时间。
    const start = Math.max(0, offset);
    const end = Math.min(clip.duration - 1, offset + layer.duration - 1);
    const at = (frame: number) => {
      const right = points.findIndex((point) => point.frame >= frame);
      const a = points[Math.max(0, right - 1)],
        b = points[right];
      const t = a === b ? 0 : (frame - a.frame) / (b.frame - a.frame);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    };
    const origin = at(start);
    const frames = [
      ...new Set([start, ...points.filter((p) => p.frame > start && p.frame < end).map((p) => p.frame), end]),
    ];
    const motionPath = frames.map((frame) => {
      const point = at(frame);
      return { frame: frame - offset, x: rounded(point.x - origin.x), y: rounded(point.y - origin.y) };
    });
    return {
      ...timeline,
      graphics: graphics.map((item) => (item === layer ? { ...item, motionPath } : item)),
    };
  }
  const text = target.text.trim();
  if (!text || Array.from(text).length > 32 || /[\p{Cc}\p{Cs}]/u.test(text))
    throw Error('请填写 1 至 32 字的单行跟踪标签。');
  if (graphics.length >= 64) throw Error('图文轨已满，请先移除部分图文。');
  const label: TimelineGraphic = {
    id: crypto.randomUUID(),
    kind: 'text',
    text,
    color: '#FFFFFF',
    background: '#19212C',
    align: 'center',
    start: clip.start,
    duration: clip.duration,
    x: first.x,
    y: clamp(first.y - first.height / 2 - 6),
    width: 32,
    height: 9,
    opacity: 100,
    fontSize: Math.min(4, (29 * timeline.width) / (timeline.height * Math.max(1, Array.from(text).length))),
    motionPath: path,
  };
  label.fontSize = Math.max(1, label.fontSize);
  return { ...timeline, graphics: [...graphics, label] };
}
