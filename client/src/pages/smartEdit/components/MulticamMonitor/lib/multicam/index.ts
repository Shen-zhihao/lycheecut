// 校验监看机位和公共区间，按工程帧率定位并维护规范剪点。
import { isTimelineFps, type TimelineFps } from '@/domain/timeline';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { MulticamAngle, MulticamCut } from '@/pages/smartEdit/components/MulticamMonitor';
import { sourceMonitorMedia } from '@/pages/smartEdit/components/SourceMonitor/lib/nativeMedia';

export type MonitorSource = MulticamAngle & { url: string; muted: boolean };
const maxCuts = 500;

export function monitorSources({
  angles,
  workspaceId,
  fps,
  duration,
  master,
}: {
  angles: MulticamAngle[];
  workspaceId: string;
  fps: TimelineFps;
  duration: number;
  master: string;
}): MonitorSource[] | string {
  if (
    angles.length < 2 ||
    angles.length > 4 ||
    new Set(angles.map((angle) => angle.slot)).size !== angles.length
  )
    return '请选择 2 至 4 个不同机位。';
  if (!isTimelineFps(fps) || !Number.isSafeInteger(duration) || duration <= 0)
    return '没有可监看的共同区间。';
  if (!angles.some((angle) => angle.slot === master)) return '请选择主机位。';
  const sources: MonitorSource[] = [];
  for (const angle of angles) {
    const { asset, slot, inFrame } = angle;
    const source =
      slot &&
      availableMedia(asset) &&
      asset.kind === 'video' &&
      sourceMonitorMedia(workspaceId, asset.asset_id, asset.kind);
    if (!source || source.kind !== 'video') return '机位视频不可用，请重新选择。';
    if (!Number.isSafeInteger(inFrame) || inFrame < 0 || inFrame + duration > sourceFrames(asset, fps))
      return '取材范围超出机位视频时长。';
    sources.push({ ...angle, url: source.url, muted: slot !== master || asset.has_audio !== true });
  }
  return sources;
}

export function validCuts(cuts: MulticamCut[], angles: MulticamAngle[], duration: number) {
  return (
    cuts[0]?.frame === 0 &&
    cuts.length <= maxCuts &&
    cuts.every(
      ({ frame, slot }, index) =>
        Number.isSafeInteger(frame) &&
        frame < duration &&
        angles.some((angle) => angle.slot === slot) &&
        (index === 0 || (frame > cuts[index - 1].frame && slot !== cuts[index - 1].slot))
    )
  );
}

export function commonFrame(time: number, inFrame: number, fps: TimelineFps, duration: number) {
  return Math.max(0, Math.min(duration, Math.floor(time * fps + 0.00001) - inFrame));
}

export function seekThreshold(fps: TimelineFps) {
  return Math.max(2 / fps, 0.08);
}

// 按键可能发生在两次绘制之间，播放时以主机实时时间校验，暂停时核对指定帧。
export function framesReady(
  videos: HTMLVideoElement[],
  angles: MulticamAngle[],
  fps: TimelineFps,
  position: { master: number } | { frame: number }
) {
  if (videos.length !== angles.length) return false;
  const elapsed =
    'master' in position
      ? videos[position.master].currentTime - angles[position.master].inFrame / fps
      : position.frame / fps;
  const tolerance = 'master' in position ? seekThreshold(fps) : 0.001;
  return videos.every(
    (video, index) =>
      !video.error &&
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0 &&
      !video.seeking &&
      Math.abs(video.currentTime - angles[index].inFrame / fps - elapsed) <= tolerance
  );
}

export function cutIndex(cuts: MulticamCut[], frame: number) {
  let index = cuts.length - 1;
  while (index > 0 && cuts[index].frame > frame) index--;
  return index;
}

// 未指定机位即删除。先合并再检查数量，满额时也可将下一剪点提前。
export function editCut(cuts: MulticamCut[], frame: number, slot?: string) {
  const index = cutIndex(cuts, frame);
  const replace = cuts[index].frame === frame;
  if (slot === cuts[index].slot || (slot === undefined && (!replace || index === 0))) return cuts;
  const next = cuts.slice();
  next.splice(replace ? index : index + 1, replace ? 1 : 0, ...(slot === undefined ? [] : [{ frame, slot }]));
  const merged = next.filter((cut, position) => position === 0 || cut.slot !== next[position - 1].slot);
  if (merged.length <= maxCuts) return merged;
}
