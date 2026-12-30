// 逐条时间线规划导出范围和编码，确认时才生成与工程隔离的队列任务。
import { timelineFrames } from '@/domain/timeline';
import { planDelivery, type Delivery } from '@/domain/delivery';
import type { QueueInput } from '@/domain/exportQueue';
import { subtitleReview } from '@/domain/multitrack';
import { resolveSequences, type TimelineBook } from '@/domain/timelineBook';
import {
  encoding,
  presetOptions,
  recipes,
} from '@/pages/smartEdit/components/DeliveryControls/data/encoding';
import type { useDelivery } from '@/pages/smartEdit/components/DeliveryControls/hooks/useDelivery';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { loopFrames } from '@/pages/smartEdit/lib/timelineInteraction';
import { createTimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

type BatchSource = Pick<
  EditorController,
  | 'timelineActive'
  | 'timelineBook'
  | 'timeline'
  | 'timeMap'
  | 'assets'
  | 'captionProblem'
  | 'editing'
  | 'subtitles'
>;
type BatchTask = {
  tab: TimelineBook['tabs'][number];
  label: string;
  delivery?: Delivery;
  frames: Pick<Delivery, 'start' | 'end'>;
};
type BatchPlan = { tasks: BatchTask[]; problem: string };
export const taskLimit = 24;
export const batchPresets = [{ value: 'current', label: '当前导出设置', description: '' }, ...recipes];

export function planBatch(
  app: BatchSource,
  state: Pick<ReturnType<typeof useDelivery>, 'options' | 'settings'>,
  tabIds: string[],
  presetIds: string[]
): BatchPlan {
  const invalid = (problem: string): BatchPlan => ({ tasks: [], problem });
  if (!app.timelineActive) return invalid('请在多轨时间线中批量导出。');
  const selected = new Set(tabIds);
  const chosen = new Set(presetIds);
  if (!selected.size) return invalid('请至少选择一条时间线。');
  if (!chosen.size) return invalid('请至少选择一个导出预设。');
  if (selected.size * chosen.size > taskLimit)
    return invalid('每批最多加入 ' + taskLimit + ' 项，请减少时间线或预设。');
  const tabs = app.timelineBook.tabs.filter((tab) => selected.has(tab.id));
  const presets = batchPresets.filter((preset) => chosen.has(preset.value));
  if (tabs.length !== selected.size) return invalid('时间线已变化，请重新选择。');
  if (presets.length !== chosen.size) return invalid('导出预设已变化，请重新选择。');
  const tasks: BatchTask[] = [];
  const { options } = state;
  for (const tab of tabs) {
    const current = tab.id === app.timelineBook.activeId;
    const content = current ? app : tab.draft;
    const source = content?.timeline;
    if (!content || !source || !timelineFrames(source)) return invalid('“' + tab.name + '”还没有片段。');
    if (source.nested?.length) {
      if (!app.timeline) return invalid('请先打开当前时间线。');
      try {
        const { slots, sources } = resolveSequences(
          app.timelineBook,
          { timeline: app.timeline, editing: app.editing, subtitles: app.subtitles },
          tab.id
        );
        for (const slot of slots) {
          const asset = app.assets[slot];
          if (!asset || asset.missing || (!asset.asset_id && !asset.path))
            return invalid('“' + tab.name + '”的嵌套序列有缺失素材，请先重新关联。');
        }
        for (const child of Object.values(sources)) {
          if (
            child.timeline.graphics?.some(
              (layer) => layer.kind === 'image' && app.assets[layer.asset]?.kind !== 'image'
            )
          )
            return invalid('“' + tab.name + '”的嵌套序列有图片素材缺失。');
        }
      } catch (reason) {
        return invalid(
          '“' + tab.name + '” · ' + (reason instanceof Error ? reason.message : '无法解析嵌套序列。')
        );
      }
    }
    if (
      source.graphics?.some(
        (graphic) =>
          graphic.kind === 'image' &&
          (!app.assets[graphic.asset] ||
            app.assets[graphic.asset].kind !== 'image' ||
            app.assets[graphic.asset].missing)
      ) ||
      source.clips.some((clip) => {
        const asset = app.assets[clip.asset];
        return !asset || asset.missing || (!asset.asset_id && !asset.path);
      })
    )
      return invalid('“' + tab.name + '”有缺失素材，请先重新关联。');
    const { inFrame, outFrame, fps } = source;
    const map = current
      ? app.timeMap
      : createTimeMap(content.editing.automation, timelineFrames(source) / fps, fps);
    const range =
      options.rangeOnly &&
      Number.isSafeInteger(inFrame) &&
      Number.isSafeInteger(outFrame) &&
      outFrame !== undefined &&
      outFrame <= Math.round(map.sourceDuration * fps)
        ? loopFrames(source, map)
        : undefined;
    if (options.rangeOnly && !range)
      return invalid('请为“' + tab.name + '”设置有效的入点和出点，或在导出设置中选择全片。');
    const seconds = (range ? range.end - range.start : Math.round(map.duration * fps)) / fps;
    const captionProblem = current
      ? app.captionProblem
      : subtitleReview(source, app.assets, content.editing.captions);
    // 原生队列按 Unicode 字符计数，保留完整预设名以区分不同平台。
    const name = Array.from(tab.name.replace(/\p{Cc}/gu, ' ').trim());
    for (const preset of presets) {
      const suffix = ' · ' + preset.label;
      const label = name.slice(0, 120 - Array.from(suffix).length).join('') + suffix;
      const useCurrent = preset.value === 'current';
      const { settings, size: fixedSize } = useCurrent
        ? { settings: state.settings, size: options.size }
        : presetOptions(preset.value, fps);
      const video = settings.kind === 'video';
      const sound = settings.kind === 'audio' || (video && settings.audio !== 'none');
      const primary = !settings.trackId || settings.trackId === 'primary';
      const exportCaptions = primary
        ? content.editing.captions
        : content.editing.caption_tracks?.find((track) => track.id === settings.trackId)?.captions;
      if (settings.kind === 'subtitles' && !exportCaptions?.length)
        return invalid(
          label + (primary ? ' · 还没有字幕，请先转写或添加字幕。' : ' · 缺少所选字幕轨或该轨没有字幕。')
        );
      if (
        ((settings.kind === 'subtitles' && primary) ||
          (video && content.subtitles && content.editing.caption_primary_enabled !== false)) &&
        captionProblem
      )
        return invalid(label + ' · ' + captionProblem);
      const size = video
        ? settings.custom
          ? { width: Number(settings.width), height: Number(settings.height) }
          : fixedSize
        : undefined;
      const { width, height } = size ?? source;
      const { profile, problem } = encoding(settings, width, height, seconds, fps);
      if (problem) return invalid(label + ' · ' + problem);
      const plan = planDelivery(source, map.duration, range, {
        size,
        profile,
        offset: useCurrent && (current || !options.follow) ? options.offset : 0.5,
        follow: useCurrent && current ? options.follow : undefined,
        rangeOnly: options.rangeOnly,
        loudness: sound ? options.loudness : undefined,
      });
      if (plan.problem || !plan.frames) return invalid(label + ' · ' + plan.problem);
      const frames = plan.frames;
      if (settings.kind === 'subtitles') {
        const frame = (time: number) => Math.ceil(map.toOutput(time) * fps - 1e-6);
        const reveal =
          primary && settings.format === 'ass' && content.editing.caption_style?.word_mode === 'reveal';
        const visible = exportCaptions?.some((caption, index, captions) => {
          const start = reveal ? (caption.word_timing?.words[0]?.start ?? caption.start) : caption.start;
          const end = Math.min(caption.end, captions[index + 1]?.start ?? Infinity);
          return Math.max(frames.start, frame(start)) < Math.min(frames.end, frame(end));
        });
        if (!visible) return invalid(label + ' · 选区内没有字幕，请调整导出范围。');
      }
      tasks.push({ tab, label, delivery: plan.value, frames });
    }
  }
  return { tasks, problem: '' };
}

export function composeBatch(app: Pick<EditorController, 'compose'>, tasks: BatchTask[]): QueueInput[] {
  const sources = new Map<string, QueueInput['job']>();
  return tasks.map(({ tab, label, delivery }) => {
    let source = sources.get(tab.id);
    if (!source) {
      const job = tab.draft?.timeline.nested?.length
        ? app.compose('', tab.draft, tab.id)
        : tab.draft
          ? app.compose('', tab.draft)
          : app.compose();
      if (!('kind' in job) || job.kind !== 'timeline') throw Error('请在多轨时间线中批量导出。');
      source = job;
      sources.set(tab.id, source);
    }
    const job: QueueInput['job'] = structuredClone({
      ...source,
      output: { path: '' },
      ...(delivery && { delivery }),
    });
    if (delivery?.profile && delivery.profile.kind !== 'video') job.subtitles = false;
    return { label, job };
  });
}
