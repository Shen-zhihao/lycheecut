// 在本机逐帧分割，从指定锚点往两个方向独立跟踪。仅返回压缩透明度和可编辑的轨迹。
import {
  trackSubject,
  type SubjectObservation,
  encodeSubjectFrame,
  isTimelineFps,
  type SubjectMask,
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
const invalid = '主体遮罩结果不完整，请检查素材后重试。';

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

export { motionFromSubject } from '@/domain/visualIntelligence';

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
  async function segment(frame: number, previous?: SubjectObservation) {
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
    let match: SubjectObservation;
    try {
      match = trackSubject(alpha, maskWidth, maskHeight, frame, previous);
    } catch (reason) {
      throw new MotionError(reason instanceof Error ? reason.message : invalid);
    }
    frames[frame] = encodeSubjectFrame(match.alpha);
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
      observations: points,
      box: { width: first.region.width, height: first.region.height },
    },
  };
}
