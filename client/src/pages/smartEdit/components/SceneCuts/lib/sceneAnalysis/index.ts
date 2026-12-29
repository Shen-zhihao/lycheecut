// 分块检测当前片段的素材区间，候选用时间线源帧表示，确认后一次提交所有剪点。
import { splitClip, splitProblem, type TimelineClip } from '@/domain/timeline';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { clipProblem } from '@/pages/smartEdit/lib/timelineInteraction';

export function sceneSource(app: EditorController, clip: TimelineClip, locked: boolean) {
  const { timeline } = app;
  if (locked || !app.timelineActive || !timeline || !timeline.clips.includes(clip))
    return '当前片段不可编辑，请重新选择。';
  const track = timeline.tracks.find((item) => item.id === clip.track);
  if (track?.kind !== 'video' || track.hidden || clip.disabled || clip.detachedFrom)
    return '请选择可见视频轨上已启用的视频片段。';
  if (track.locked) return '请先解锁视频轨。';
  if (timeline.clips.length >= 1000) return '时间线已达到 1000 个片段，无法继续分割。';
  if (clip.sourceDuration !== undefined) return '请先恢复原速。';
  if (clip.audioDetached || timeline.clips.some((item) => item.detachedFrom === clip.id))
    return '请先重新链接分离的原声。';
  const asset = app.assets[clip.asset];
  if (
    !availableMedia(asset) ||
    asset.kind !== 'video' ||
    clip.in + clip.duration > sourceFrames(asset, timeline.fps)
  )
    return '请选择已关联且时长完整的本地视频。';
  const problem = clipProblem(timeline, clip, clip, asset);
  if (problem) return problem;
  if (clip.duration < 2) return '片段不足两帧，无法分割。';
  const effects = clip.effects;
  if (
    app.editing.automation.points.some((point) => point.speed !== 1) ||
    effects?.reverse ||
    effects?.freeze !== undefined ||
    effects?.speedRamp ||
    (effects?.ramp && effects.ramp !== 'normal')
  )
    return '请先取消变速、倒放或定格。';
  if (
    effects &&
    !effects.disabled &&
    (effects.grain ||
      effects.bass ||
      effects.mid ||
      effects.treble ||
      effects.denoise ||
      effects.voice ||
      effects.duck)
  )
    return '切分会重新计算颗粒或声音效果，请先停用相关效果。';
  // 保留分析时的素材与时间范围，即使片段对象被原地修改也不能套用旧剪点。
  const scope = JSON.stringify([
    app.editorProject.generation,
    app.timelineBook.activeId,
    app.editorRevision,
    clip.id,
    clip.track,
    clip.asset,
    asset.asset_id,
    clip.in,
    clip.start,
    clip.duration,
  ]);
  return { timeline, clip, assetId: asset.asset_id, scope };
}

type SceneSource = Exclude<ReturnType<typeof sceneSource>, string>;
export interface SceneReview {
  source: SceneSource;
  frames: number[];
  skipped: number;
}

function safeCut({ timeline, clip }: SceneSource, frame: number) {
  const offset = frame - clip.start;
  return (
    clip.in + offset <= 3600 * timeline.fps &&
    offset > Math.max(clip.fade_in, clip.effects?.audioIn ?? 0) &&
    clip.duration - offset > Math.max(clip.fade_out, clip.effects?.audioOut ?? 0) &&
    !splitProblem(timeline, clip.id, frame)
  );
}

function readFrames(result: unknown, first: number, last: number): number[] {
  if (
    !result ||
    typeof result !== 'object' ||
    !('mode' in result) ||
    result.mode !== 'scenes' ||
    !('sceneFrames' in result) ||
    !Array.isArray(result.sceneFrames)
  )
    throw Error('未能读取场景分析结果。');
  const frames: number[] = [];
  for (const frame of result.sceneFrames) {
    if (
      typeof frame !== 'number' ||
      !Number.isSafeInteger(frame) ||
      frame <= (frames.at(-1) ?? first) ||
      frame >= last
    )
      throw Error('场景时码超出当前选段。');
    frames.push(frame);
  }
  return frames;
}

export async function analyzeScenes(
  source: SceneSource,
  load: typeof import('@/pages/smartEdit/components/MediaVisuals').load,
  signal: AbortSignal,
  progress?: (fraction: number) => void
): Promise<SceneReview> {
  const {
    clip,
    assetId,
    timeline: { fps },
  } = source;
  const { start, in: offset, duration } = clip;
  const end = offset + duration;
  const frames: number[] = [];
  let skipped = 0;
  // 每分钟交还一次预览队列。场景分数依赖最近两次帧差，后续分块保留两帧上下文。
  for (let cursor = offset; cursor < end; cursor += 60 * fps) {
    signal.throwIfAborted();
    const first = Math.max(offset, cursor - 2);
    const last = Math.min(end, cursor + 60 * fps);
    // 场景分析器沿用 30 fps，结果在选区内映射回序列帧。
    const firstTick = Math.floor((first * 30) / fps),
      lastTick = Math.ceil((last * 30) / fps);
    if (lastTick - firstTick < 2) continue;
    const result = await load(
      {
        asset_id: assetId,
        kind: 'video',
        mode: 'scenes',
        count: 1,
        start: firstTick / 30,
        end: lastTick / 30,
      },
      signal,
      true
    );
    signal.throwIfAborted();
    for (const tick of readFrames(result, firstTick, lastTick)) {
      const candidate = Math.round((tick * fps) / 30);
      if (candidate < cursor) continue;
      const frame = start + candidate - offset;
      if (frames.at(-1) === frame) continue;
      if (safeCut(source, frame)) frames.push(frame);
      else skipped++;
    }
    progress?.((last - offset) / duration);
  }
  return { source, frames, skipped };
}

export function applyScenes(
  app: EditorController,
  clip: TimelineClip,
  locked: boolean,
  review: SceneReview,
  selected: ReadonlySet<number>
) {
  const current = sceneSource(app, clip, locked);
  if (typeof current === 'string') return current;
  const { source, frames } = review;
  if (current.timeline !== source.timeline || clip !== source.clip || current.scope !== source.scope)
    return '工程或素材已变化，请重新分析。';
  if (!selected.size) return '请选择至少一个剪点。';
  if (current.timeline.clips.length + selected.size > 1000) return '切分后将超过 1000 个片段，请减少选择。';
  const chosen = frames.filter((frame) => selected.has(frame));
  if (chosen.length !== selected.size || !chosen.every((frame) => safeCut(current, frame)))
    return '所选剪点已不可用，请重新分析。';

  // 从后往前切，左边沿用原片段 ID。任何一步失败都不交付中间结果。
  let next = current.timeline;
  try {
    for (const frame of chosen.reverse()) next = splitClip(next, clip.id, frame);
  } catch {
    return '无法切分所选位置，请核对转场和片段边界。';
  }
  app.setTimeline((timeline) => (timeline === current.timeline ? next : timeline));
  return '';
}
