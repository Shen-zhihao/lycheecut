// 在本机逐帧分割，从指定锚点往两个方向独立跟踪。仅返回压缩透明度和可编辑的轨迹。
import {
  decodeSubjectFrame,
  encodeSubjectFrame,
  isTimelineFps,
  subjectCovers,
  type SubjectMask,
  type TimelineClip,
} from '@/domain/timeline';
import { invoke } from '@/native';
import {
  MotionError,
  simplifyTrajectory,
  type MotionResult,
  type Region,
} from '@/pages/smartEdit/components/MotionAnalysis/lib/motion';

type SubjectRequest = {
  clipId: string;
  workspaceId: string;
  mode: 'person' | 'object';
  region?: Region;
  fps: number;
  anchor: number;
  duration: number;
  offset: number;
  width: number;
  height: number;
};
type Frame = { width: number; height: number; pixels: Uint8Array };
type Observation = { region: Region; pixels: number; alpha: Uint8Array; confidence: number };
const invalid = '主体遮罩结果不完整，请检查素材后重试。';
const round = (value: number) => Math.round(value * 10000) / 10000;

function base64(bytes: Uint8Array) {
  let value = '';
  for (let offset = 0; offset < bytes.length; offset += 8192)
    value += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(value);
}

function unpack(value: unknown, width: number, height: number) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 3 ||
    !('width' in value) ||
    value.width !== width ||
    !('height' in value) ||
    value.height !== height ||
    !('alpha' in value) ||
    typeof value.alpha !== 'string' ||
    value.alpha.length !== Math.ceil((width * height) / 3) * 4
  )
    throw new MotionError(invalid);
  let bytes: string;
  try {
    bytes = atob(value.alpha);
  } catch {
    throw new MotionError(invalid);
  }
  if (bytes.length !== width * height || btoa(bytes) !== value.alpha) throw new MotionError(invalid);
  const alpha = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) alpha[i] = bytes.charCodeAt(i);
  return alpha;
}

function validBox(region: Region | undefined) {
  if (!region) return false;
  const { x, y, width, height } = region;
  return (
    [x, y, width, height].every(Number.isFinite) &&
    width >= 1 &&
    height >= 1 &&
    x >= width / 2 - 1e-6 &&
    x <= 100 - width / 2 + 1e-6 &&
    y >= height / 2 - 1e-6 &&
    y <= 100 - height / 2 + 1e-6
  );
}

// 置信度是覆盖和时序一致性的估计，不把框内所有像素都视为前景。
function observe(
  alpha: Uint8Array,
  width: number,
  height: number,
  frame: number,
  previous?: Observation
): Observation {
  const rows = new Uint32Array(height),
    columns = new Uint32Array(width);
  let count = 0,
    solid = 0,
    intersection = 0;
  for (let index = 0; index < alpha.length; index++) {
    const value = alpha[index];
    if (value < 128) continue;
    count++;
    if (value >= 200) solid++;
    columns[index % width]++;
    rows[Math.floor(index / width)]++;
    if (previous && previous.alpha[index] >= 128) intersection++;
  }
  if (count < Math.max(16, alpha.length * 0.0007) || count > alpha.length * 0.985 || solid < count * 0.4)
    throw new MotionError(`片内第 ${frame} 帧没有清晰的主体，请缩短范围或更换起始画面。`);
  // 仅计算跟踪框时忽略极少数离散点。保留透明边缘、孔洞和原始八位数值。
  function span(histogram: Uint32Array) {
    const tail = Math.floor(count * 0.002);
    let left = 0,
      right = histogram.length,
      remaining = tail;
    while (left < right && histogram[left] <= remaining) remaining -= histogram[left++];
    remaining = tail;
    while (right > left && histogram[right - 1] <= remaining) remaining -= histogram[--right];
    return {
      center: ((left + right) * 50) / histogram.length,
      length: ((right - left) * 100) / histogram.length,
    };
  }
  const horizontal = span(columns),
    vertical = span(rows);
  const region = {
    x: horizontal.center,
    y: vertical.center,
    width: horizontal.length,
    height: vertical.length,
  };
  let confidence = 0.65 + (0.35 * solid) / count;
  if (previous) {
    const overlap = (2 * intersection) / (count + previous.pixels);
    const area = Math.min(count, previous.pixels) / Math.max(count, previous.pixels);
    const distance = Math.hypot(
      (region.x - previous.region.x) / Math.max(region.width, previous.region.width),
      (region.y - previous.region.y) / Math.max(region.height, previous.region.height)
    );
    confidence *= 0.5 * overlap + 0.3 * area + 0.2 * Math.max(0, 1 - distance);
    if (confidence < 0.45 || distance > 0.6 || overlap < 0.25)
      throw new MotionError(`片内第 ${frame} 帧主体跟踪丢失，请在遮挡或切镜处分割后重新分析。`);
  }
  return { region, pixels: count, alpha, confidence: round(confidence) };
}

// 保存过的蒙版只需要读取当前片段仍使用的帧，不再次访问分割引擎。
export function motionFromSubject(
  mask: SubjectMask,
  clip: TimelineClip,
  width: number,
  height: number
): MotionResult {
  if (
    !subjectCovers(mask, clip) ||
    clip.duration < 2 ||
    (clip.sourceDuration ?? clip.duration) !== clip.duration
  )
    throw new MotionError('请在未变速且至少两帧的片段上绑定轨迹。');
  const points: (Region & { frame: number; confidence: number })[] = [];
  let previous: Observation | undefined;
  for (let frame = 0; frame < clip.duration; frame++) {
    const encoded = mask.frames[clip.in - mask.start + frame];
    const alpha = decodeSubjectFrame(encoded, mask.width, mask.height);
    const observation = observe(alpha, mask.width, mask.height, frame, previous);
    if (observation.confidence < 0.65)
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
    samples: simplifyTrajectory(points, 0, 0.2),
  };
}

export async function analyzeSubject(
  request: SubjectRequest,
  read: (frame: number, signal: AbortSignal) => Promise<Frame>,
  signal: AbortSignal,
  progress: (fraction: number) => void
): Promise<{ mask: SubjectMask; motion: MotionResult; uncertainFrames: number[] }> {
  signal.throwIfAborted();
  const { clipId, workspaceId, fps, anchor, duration, offset, width, height, mode, region } = request;
  if (
    !clipId ||
    !workspaceId ||
    !isTimelineFps(fps) ||
    ![anchor, duration, offset, width, height].every(Number.isSafeInteger) ||
    duration < 2 ||
    duration > fps * 12 ||
    offset < 0 ||
    offset + duration > fps * 3600 ||
    anchor < 0 ||
    anchor >= duration ||
    width < 1 ||
    height < 1 ||
    !['person', 'object'].includes(mode) ||
    (mode === 'object' && !validBox(region))
  )
    throw new MotionError('请选择有效的主体与片段范围。');
  const frames: string[] = new Array(duration);
  const points: MotionResult['samples'] = new Array(duration);
  let processed = 0,
    maskWidth = 0,
    maskHeight = 0,
    remaining = 8 * 1024 * 1024;
  async function segment(frame: number, previous?: Observation) {
    signal.throwIfAborted();
    const image = await read(frame, signal);
    signal.throwIfAborted();
    if (
      ![image.width, image.height].every((side) => Number.isSafeInteger(side) && side >= 16 && side <= 512) ||
      !(image.pixels instanceof Uint8Array) ||
      image.pixels.length !== image.width * image.height * 4 ||
      (processed > 0 && (image.width !== maskWidth || image.height !== maskHeight))
    )
      throw new MotionError('视频画面尺寸不支持主体分析或中途发生变化。');
    maskWidth = image.width;
    maskHeight = image.height;
    const box = previous?.region ?? region;
    let result: unknown;
    try {
      result = await invoke<unknown>('segment_subject', {
        request: {
          workspaceId,
          width: maskWidth,
          height: maskHeight,
          rgba: base64(image.pixels),
          mode,
          ...(mode === 'object' && box
            ? { region: { x: box.x, y: box.y, width: box.width, height: box.height } }
            : {}),
        },
      });
    } catch (reason) {
      signal.throwIfAborted();
      if (reason === '当前设备暂不支持这种主体分割。')
        throw new MotionError('当前系统不支持这项本机主体分析，可使用钢笔蒙版和目标跟踪。');
      if (reason === '主体分割超时，请稍后重试。' || reason === '正在分割上一帧，请稍后重试。')
        throw new MotionError(reason);
      throw new MotionError(`片内第 ${frame} 帧主体分析未完成，请检查选框、遮挡或系统支持。`);
    }
    signal.throwIfAborted();
    const alpha = unpack(result, maskWidth, maskHeight);
    const match = observe(alpha, maskWidth, maskHeight, frame, previous);
    frames[frame] = encodeSubjectFrame(alpha);
    remaining -= frames[frame].length;
    if (remaining < 0) throw new MotionError('主体轮廓较复杂，超出单个遮罩的保存上限，请分割后再分析。');
    points[frame] = { frame, ...match.region, confidence: match.confidence };
    progress(++processed / duration);
    return match;
  }
  const first = await segment(anchor);
  for (const direction of [1, -1]) {
    let previous = first;
    for (let frame = anchor + direction; frame >= 0 && frame < duration; frame += direction)
      previous = await segment(frame, previous);
  }
  signal.throwIfAborted();
  const samples = simplifyTrajectory(points, anchor, 0.2);
  const uncertainFrames = points.flatMap((point) => (point.confidence < 0.65 ? [point.frame] : []));
  return {
    uncertainFrames,
    mask: {
      version: 1,
      width: maskWidth,
      height: maskHeight,
      start: offset,
      frames,
      mode: 'cutout',
      inverted: false,
      feather: 0,
    },
    motion: {
      clipId,
      kind: 'track',
      width,
      height,
      samples,
      box: { width: first.region.width, height: first.region.height },
    },
  };
}
