// 主体、跟踪标签和动态蒙版共用同一条来源轨迹，投影到当前画幅后生成可编辑的关键帧。
import {
  decodeSubjectFrame,
  observeSubject,
  subjectCovers,
  framingWindow,
  sampleFraming,
  type SubjectObservation,
  type Timeline,
  type TimelineClip,
  type TimelineGraphic,
  type RegionMask,
  type SubjectMask,
} from './timeline.ts';
export type MotionSample = {
  frame: number;
  x: number;
  y: number;
  confidence: number;
  width?: number;
  height?: number;
};
export type MotionResult = {
  clipId: string;
  kind: 'track' | 'stabilize';
  width: number;
  height: number;
  samples: MotionSample[];
  observations?: MotionSample[];
  box: { width: number; height: number };
};

export class MotionError extends Error {}

export function simplifyTrajectory<T extends MotionSample>(
  points: T[],
  anchor: number,
  tolerance: number,
  required?: Set<number>
) {
  const selected = points.filter(
    (p, i) => !i || i === points.length - 1 || p.frame === anchor || required?.has(p.frame)
  );
  const weakest = points.reduce((a, b) => (a.confidence < b.confidence ? a : b));
  if (weakest.confidence < 0.65 && !selected.includes(weakest)) {
    selected.push(weakest);
    selected.sort((a, b) => a.frame - b.frame);
  }
  if (selected.length > 32) throw Error('构图变化过多，请分段绑定轨迹。');
  while (selected.length < 32) {
    let split: T | undefined;
    let worst = tolerance;
    let segment = 1;
    for (const p of points) {
      while (p.frame > selected[segment].frame) segment++;
      const from = selected[segment - 1],
        to = selected[segment];
      const t = (p.frame - from.frame) / (to.frame - from.frame);
      const deviation = (start = 0, end = 0, actual = 0) => actual - start - t * (end - start);
      const error = Math.hypot(
        deviation(from.x, to.x, p.x),
        deviation(from.y, to.y, p.y),
        deviation(from.width, to.width, p.width) / 2,
        deviation(from.height, to.height, p.height) / 2
      );
      if (error > worst) {
        worst = error;
        split = p;
      }
    }
    if (!split) break;
    selected.push(split);
    selected.sort((a, b) => a.frame - b.frame);
  }
  return selected;
}

// 保存过的蒙版只需要读取当前片段仍使用的帧，不再次访问分割引擎。
export function motionFromSubject(
  mask: SubjectMask,
  clip: TimelineClip,
  width: number,
  height: number,
  anchor = 0,
  allowReview = false
): MotionResult {
  if (
    !subjectCovers(mask, clip) ||
    clip.duration < 2 ||
    (clip.sourceDuration ?? clip.duration) !== clip.duration
  )
    throw new MotionError('请在未变速且至少两帧的片段上绑定轨迹。');
  const points: Required<MotionSample>[] = [];
  let previous: SubjectObservation | undefined;
  for (let frame = 0; frame < clip.duration; frame++) {
    const encoded = mask.frames[clip.in - mask.start + frame];
    const alpha = decodeSubjectFrame(encoded, mask.width, mask.height);
    const observation = observeSubject(alpha, mask.width, mask.height, frame, previous);
    if (!allowReview && observation.confidence < 0.65)
      throw new MotionError(`片内第 ${frame} 帧轨迹不稳定，请重新框选主体后再绑定。`);
    points.push({ frame, ...observation.region, confidence: observation.confidence });
    previous = observation;
  }
  return {
    kind: 'track',
    clipId: clip.id,
    width,
    height,
    box: { width: points[0].width, height: points[0].height },
    observations: points,
    samples: simplifyTrajectory(points, anchor, 0.2),
  };
}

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
  const cover = !!fx?.reframe || fx?.fit === 'cover';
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
  // 保留裁切运动的中间帧；主体本身静止也可能因镜头移动而在画布上移动。
  let source = samples;
  const required = new Set<number>();
  if (fx?.reframe) {
    if (clip.duration > 12 * timeline.fps) throw Error('请分段绑定轨迹。');
    for (const point of fx.reframe.points) {
      if (!point.cut) continue;
      const next = point.frame - clip.in;
      if (next <= 0 || next >= clip.duration) continue;
      const cut = fx.reverse ? clip.duration - next : next;
      required.add(cut - 1);
      required.add(cut);
    }
    let right = 1;
    source = Array.from({ length: clip.duration }, (_, frame) => {
      const observation = analysis.observations?.[frame];
      if (observation?.frame === frame) return observation;
      while (samples[right].frame < frame) right++;
      const a = samples[right - 1],
        b = samples[right];
      const progress = (frame - a.frame) / (b.frame - a.frame);
      const interpolate = (left: number, right: number) => left + progress * (right - left);
      return {
        frame,
        x: interpolate(a.x, b.x),
        y: interpolate(a.y, b.y),
        width: interpolate(a.width ?? box.width, b.width ?? box.width),
        height: interpolate(a.height ?? box.height, b.height ?? box.height),
        confidence: interpolate(a.confidence, b.confidence),
      };
    });
  }
  const ordered = fx?.reverse ? [...source].reverse() : source;
  const projected = ordered.map((sample) => {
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
    const crop =
      fx?.reframe && framingWindow(sampleFraming(fx.reframe, clip.in + sample.frame), width / height, aspect);
    const x = crop
      ? (sample.x - 100 * crop.left) / crop.width - 50
      : (sample.x - anchorX) * factorX + anchorX - 50;
    const y = crop
      ? (sample.y - 100 * crop.top) / crop.height - 50
      : (sample.y - anchorY) * factorY + anchorY - 50;
    const w = (sample.width ?? box.width) * factorX;
    const h = (sample.height ?? box.height) * factorY;
    return {
      frame,
      confidence: sample.confidence,
      x: rounded(50 + ((1 - zoom) * (fx?.x ?? 0)) / 2 + zoom * (x * cosine - (y * sine) / aspect)),
      y: rounded(50 + ((1 - zoom) * (fx?.y ?? 0)) / 2 + zoom * (x * sine * aspect + y * cosine)),
      width: zoom * (Math.abs(cosine) * w + (Math.abs(sine) * h) / aspect),
      height: zoom * (Math.abs(cosine) * h + Math.abs(sine) * w * aspect),
    };
  });
  if (!fx?.reframe) return projected;
  const simplified = simplifyTrajectory(projected, 0, 0.15, required);
  // 遮挡或快速移动使 32 个点不足以覆盖轮廓时，禁止以不完整的跟踪框替代。
  let right = 1;
  for (const point of projected) {
    while (simplified[right].frame < point.frame) right++;
    const a = simplified[right - 1],
      b = simplified[right];
    const t = (point.frame - a.frame) / (b.frame - a.frame);
    const error = (field: 'x' | 'y' | 'width' | 'height') =>
      Math.abs(point[field] - (a[field] + (b[field] - a[field]) * t));
    if (error('x') + error('width') / 2 > 0.5 || error('y') + error('height') / 2 > 0.5)
      throw Error('构图或轮廓变化过快，请分段跟踪或用主体蒙版直接模糊。');
  }
  return simplified;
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
  // 以整段可用空间决定标签在主体上方或下方，避免逐帧换边。图层中心还须留出半个标签的空间。
  const above = points.every((point) => point.y - point.height / 2 >= 13);
  const positions = points.map(({ x, y, height, frame }) => ({
    frame,
    x: Math.max(18, Math.min(82, x)),
    y: Math.max(7, Math.min(90, y + (above ? -1 : 1) * (height / 2 + 6))),
  }));
  const first = positions[0];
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
    y: first.y,
    width: 32,
    height: 9,
    opacity: 100,
    fontSize: Math.min(4, (29 * timeline.width) / (timeline.height * Math.max(1, Array.from(text).length))),
    motionPath: positions.map(({ frame, x, y }) => ({
      frame,
      x: rounded(x - first.x),
      y: rounded(y - first.y),
    })),
  };
  label.fontSize = Math.max(1, label.fontSize);
  return { ...timeline, graphics: [...graphics, label] };
}
