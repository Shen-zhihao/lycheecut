// 在用户指定的素材和片段范围内执行本机分析。UI 与 MCP 共享选镜、包装和成片时钟。
import {
  editablePicture,
  planStory,
  subjectEdit,
  type StoryPlan,
  type SubjectEffect,
  type IndexedScene,
} from '@/domain/visualIntelligence';
import { timelineFrames, type TimelineClip } from '@/domain/timeline';
import { libraryItems, availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { measureLoudness } from '@/pages/smartEdit/lib/audioWorkbench';
import { createTimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import { visualAnalysis, type VisualWork, type VisualSource } from '@/pages/smartEdit/lib/visualAnalysis';
import type { StoryInstruction } from '@/pages/smartEdit/components/LocalEditAssistant/lib/storyInstruction';

export const subjectActions: Record<SubjectEffect, string> = {
  cutout: '保留人物',
  blur: '模糊人物',
  blur_background: '模糊背景',
  track_blur: '跟踪模糊框',
  track_label: '跟踪标签',
};
export function storySources(app: EditorController, references: string[]): VisualSource[] {
  const requested = new Set(references.map((slot) => app.assets[slot]?.asset_id));
  return libraryItems(app.assets, app.timeline).flatMap((item) => {
    const asset = app.assets[item.id];
    if (
      !availableMedia(asset) ||
      asset.kind === 'audio' ||
      (references.length && !requested.has(asset.asset_id))
    )
      return [];
    return [{ assetId: item.id, asset }];
  });
}
export async function createStoryCandidate(
  app: EditorController,
  instruction: Exclude<StoryInstruction, { mode: 'search' }>,
  sources: VisualSource[],
  clip: TimelineClip | undefined,
  head: number,
  work: VisualWork,
  review?: { index: IndexedScene[]; selection?: number[] }
) {
  const { timeline, editing, assets, subtitles } = app;
  if (!timeline || !app.timelineActive || timeline.nested?.length)
    throw Error('请先进入要编辑的多轨时间线或子序列。');
  const { fps } = timeline;
  const { signal } = work;
  let rows: IndexedScene[] = [];
  const result = await visualAnalysis(app, work, async (analysis): Promise<StoryPlan> => {
    if (instruction.mode === 'subject') {
      if (
        !clip ||
        !timeline.clips.includes(clip) ||
        !editablePicture(timeline, clip) ||
        assets[clip.asset]?.kind !== 'video'
      )
        throw Error('请先选择可见且未锁定的视频片段。');
      const effects = clip.effects;
      if (
        clip.duration < 2 ||
        clip.duration > 12 * fps ||
        clip.duration !== (clip.sourceDuration ?? clip.duration) ||
        effects?.reverse ||
        effects?.freeze !== undefined ||
        effects?.speedRamp ||
        (effects?.ramp && effects.ramp !== 'normal') ||
        editing.automation.points.some((point) => point.speed !== 1)
      )
        throw Error('主体分析需要 2 帧至 12 秒的原速正放视频，请先在时间线上分割或还原速度。');
      const anchor = head >= clip.start && head < clip.start + clip.duration ? head - clip.start : 0;
      const saved = effects?.subjectMask;
      const output = saved
        ? {
            mask: saved,
            uncertainFrames: [],
            ...(instruction.effect.startsWith('track_')
              ? await analysis.dimensions(clip)
              : { width: saved.width, height: saved.height }),
          }
        : await analysis.subject(clip, 'portrait', anchor);
      signal.throwIfAborted();
      if (output.uncertainFrames.length)
        throw Error('主体轮廓不稳定，请在片段属性的主体抠图中逐帧核对后保存蒙版。');
      return {
        timeline: subjectEdit(timeline, clip, output, instruction),
        editing,
        subtitles,
        shots: [],
        changes: [
          {
            kind: 'subject',
            frame: clip.start + anchor,
            label:
              assets[clip.asset].name +
              ' · ' +
              subjectActions[instruction.effect] +
              (saved ? ' · 复用已保存蒙版' : ' · 本机人像分析'),
          },
        ],
      };
    }
    if (instruction.mode !== 'finish' && !sources.length)
      throw Error('没有可用于选镜的画面素材，请先导入视频或图片。');
    rows = instruction.mode === 'finish' ? [] : (review?.index ?? (await analysis.index(sources)));
    return planStory(
      { timeline, assets, editing, subtitles, speech: app.speech },
      instruction,
      rows,
      {
        ...analysis,
        measure: (timeline, clips, signal) =>
          measureLoudness(
            { ...app, timeline },
            clips.map((clip) => clip.id),
            signal
          ),
      },
      signal,
      review?.selection
    );
  });
  const sourceDuration = timelineFrames(result.timeline) / fps;
  const timeMap = createTimeMap(result.editing.automation, sourceDuration, fps);
  const plan = {
    timeline: result.timeline,
    editing: result.editing,
    subtitles: result.subtitles,
    sourceDuration,
    timeMap,
  };
  app.compose('', plan);
  return { plan, index: rows, shots: result.shots, changes: result.changes };
}
