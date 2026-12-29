// 按共同源帧区间切换多机位画面，主机位原声独立铺满普通时间线。
import { multicamMasterId, type MultitrackTimeline } from '@/domain/multitrack';
import {
  emptyTimeline,
  isTimelineFps,
  timelineLimits,
  type TimelineClip,
  type TimelineFps,
} from '@/domain/timeline';
import type { LocalAsset } from '@/native';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

export type CameraSource = { slot: string; asset: LocalAsset; offsetFrames: number };
type CameraWindow = { angles: { slot: string; asset: LocalAsset; inFrame: number }[]; duration: number };

function checkCameras(sources: CameraSource[], master: string, fps: TimelineFps) {
  if (!isTimelineFps(fps)) throw Error('不支持该时间线帧率。');
  if (sources.length < 2 || sources.length > 4) throw Error('请选择 2 至 4 个机位。');
  const slots = new Set<string>();
  const ids = new Set<string>();
  for (const { slot, asset, offsetFrames } of sources) {
    if (
      typeof slot !== 'string' ||
      !/^[a-z][a-z0-9_]{0,31}$/.test(slot) ||
      !availableMedia(asset) ||
      asset.kind !== 'video'
    )
      throw Error('请为每个机位选择可用的工程视频。');
    if (slots.has(slot) || ids.has(asset.asset_id)) throw Error('不同机位请使用不同的视频素材。');
    slots.add(slot);
    ids.add(asset.asset_id);
    if (
      asset.duration === undefined ||
      !Number.isFinite(asset.duration) ||
      asset.duration > timelineLimits.assetSeconds ||
      sourceFrames(asset, fps) < fps
    )
      throw Error('单条机位视频须为 1 秒至 60 分钟。');
    if (!Number.isSafeInteger(offsetFrames)) throw Error('机位偏移须为整数帧。');
  }
  const reference = sources.find((item) => item.slot === master);
  if (!reference) throw Error('请选择主机位。');
  return reference;
}

export function syncWindow(sources: CameraSource[], master: string, fps: TimelineFps): CameraWindow {
  checkCameras(sources, master, fps);
  const start = Math.max(...sources.map((item) => item.offsetFrames));
  const angles = sources.map(({ slot, asset, offsetFrames }) => ({
    slot,
    asset,
    inFrame: start - offsetFrames,
  }));
  const duration = Math.min(...angles.map(({ asset, inFrame }) => sourceFrames(asset, fps) - inFrame));
  if (duration < fps) throw Error('机位共同区间不足 1 秒，请手动调整偏移。');
  return { angles, duration };
}

function cameraClip(
  slot: string,
  track: string,
  start: number,
  inFrame: number,
  duration: number
): TimelineClip {
  return {
    id: crypto.randomUUID(),
    asset: slot,
    track,
    start,
    in: inFrame,
    duration,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  };
}

export function planMulticam(
  sources: CameraSource[],
  master: string,
  cuts: { frame: number; slot: string }[],
  { fps, width, height }: { fps: TimelineFps; width: number; height: number }
): MultitrackTimeline {
  const { angles, duration } = syncWindow(sources, master, fps);
  if (
    ![width, height].every((side) => Number.isInteger(side) && side >= 16 && side <= 4096 && side % 2 === 0)
  )
    throw Error('时间线宽高须为 16 至 4096 之间的偶数。');
  if (cuts[0]?.frame !== 0) throw Error('首个机位切点必须从第 0 帧开始。');
  const timeline = { ...emptyTimeline(fps), width, height };
  const { clips } = timeline;
  for (const [index, { frame, slot }] of cuts.entries()) {
    const angle = angles.find((item) => item.slot === slot);
    if (!angle) throw Error('切点引用的机位不可用。');
    if (!Number.isSafeInteger(frame) || frame >= duration || (index > 0 && frame <= cuts[index - 1].frame))
      throw Error('切点须在共同区间内按整数帧严格递增。');
    const previous = clips.at(-1);
    if (previous?.asset === slot) continue;
    if (previous) previous.duration = frame - previous.start;
    clips.push({
      ...cameraClip(slot, 'v1', frame, angle.inFrame + frame, duration - frame),
      audioMuted: true,
    });
  }
  const reference = angles.find((angle) => angle.slot === master);
  if (reference?.asset.has_audio === true) {
    // 沿用“仅原声”映射，主机位可以从未切入画面，声音不与任何一刀联动。
    clips.push({
      ...cameraClip(master, 'a1', 0, reference.inFrame, duration),
      detachedFrom: multicamMasterId(),
    });
  }
  if (clips.length > timelineLimits.clips) throw Error('时间线最多允许 1000 个片段，请减少机位切换。');
  return timeline;
}

export async function matchCameras(
  app: EditorController,
  sources: CameraSource[],
  master: string,
  signal: AbortSignal,
  onProgress: (slot: string, done: number) => void
): Promise<CameraSource[]> {
  signal.throwIfAborted();
  const fps = app.timeline?.fps ?? 30;
  const result = sources.map((source) => ({ ...source }));
  const reference = checkCameras(result, master, fps);
  const { workspaceId, generation } = app.editorProject;
  const bindings = sources.map(({ slot, asset }) => ({ ...asset, slot }));
  function checkCurrent() {
    signal.throwIfAborted();
    if (
      app.editorProject.workspaceId !== workspaceId ||
      app.editorProject.generation !== generation ||
      (app.timeline?.fps ?? 30) !== fps
    )
      throw Error('工程或帧率已变化，请重新选择机位。');
    for (const asset of bindings) {
      const current = app.assets[asset.slot];
      if (
        !availableMedia(current) ||
        current.asset_id !== asset.asset_id ||
        current.sha256 !== asset.sha256 ||
        current.kind !== 'video' ||
        current.duration !== asset.duration
      )
        throw Error('机位素材已变化，请重新选择。');
      if (asset.has_audio !== true || current.has_audio !== true)
        throw Error('部分机位没有可用原声，请手动对齐。');
    }
  }

  // 分析完整源片，不带入旧时间线的变速、静音、裁剪或已填的手动偏移。
  const { matchWaveforms } = await import('@/pages/smartEdit/lib/audioWorkbench');
  const timeline = emptyTimeline(fps);
  timeline.tracks.push({ id: 'v2', kind: 'video', name: '视频 2', muted: false, hidden: false });
  const base = cameraClip(master, 'v1', 0, 0, sourceFrames(reference.asset, fps));
  let done = 0;
  for (const target of result) {
    if (target === reference) continue;
    checkCurrent();
    const other = cameraClip(target.slot, 'v2', 0, 0, sourceFrames(target.asset, fps));
    const proxy: EditorController = {
      ...app,
      timelineActive: true,
      timeline: { ...timeline, clips: [base, other] },
      editing: { ...app.editing, automation: { version: 1, points: [] } },
    };
    const match = await matchWaveforms(proxy, base.id, other.id, signal).catch((error: unknown) => {
      signal.throwIfAborted();
      const reason = error instanceof Error ? error.message : '波形匹配未完成。';
      throw Error(reason + '请手动对齐。');
    });
    checkCurrent();
    const { offsetFrames, confidence, matchedFrames } = match;
    const overlap = Math.min(base.duration, offsetFrames + other.duration) - Math.max(0, offsetFrames);
    if (confidence < 0.5 || matchedFrames < fps / 2 || matchedFrames > overlap || overlap < fps)
      throw Error('无法可靠匹配机位原声，请手动对齐。');
    target.offsetFrames = reference.offsetFrames + offsetFrames;
    onProgress(target.slot, ++done);
  }
  checkCurrent();
  syncWindow(result, master, fps);
  return result;
}
