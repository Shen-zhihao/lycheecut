// 管理本次导出。预设、裁切和格式不写回原始时间线。
import { useLayoutEffect, useState } from 'react';
import {
  originalDelivery,
  planDelivery,
  estimateBytes,
  exportExtension,
  type DeliveryOptions,
} from '@/domain/delivery';
import { emptyTimeline } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { loopFrames } from '@/pages/smartEdit/lib/timelineInteraction';
import { useSmartFraming } from '@/pages/smartEdit/components/DeliveryControls/components/SmartFraming/hooks/useSmartFraming';
import {
  defaults,
  encoding,
  presetOptions,
  type Settings,
} from '@/pages/smartEdit/components/DeliveryControls/data/encoding';

export function useDelivery(app: EditorController) {
  const [savedOptions, setOptions] = useState(originalDelivery);
  const [settings, setSettings] = useState({ ...defaults, fps: app.timeline?.fps ?? 30 });
  const framing = useSmartFraming(app, (offset) => setOptions((current) => ({ ...current, offset })));
  // 取景框和导出任务共用当前方案。对比原位时恢复原偏移，不携带跟随轨迹。
  const suggestion =
    framing.state?.phase === 'preview' || framing.state?.phase === 'applied'
      ? framing.state.result
      : undefined;
  const options: DeliveryOptions = suggestion
    ? { ...savedOptions, offset: suggestion.offset, ...(suggestion.follow && { follow: suggestion.follow }) }
    : savedOptions;
  const source = app.timeline ?? emptyTimeline();
  const { inFrame, outFrame, fps, clips } = source;
  function reset() {
    framing.clear();
    setOptions(originalDelivery);
    setSettings({ ...defaults, fps: source.fps });
  }
  useLayoutEffect(reset, [
    app.editorProject.workspaceId,
    app.editorProject.generation,
    app.timelineBook.activeId,
    source.fps,
  ]);
  useLayoutEffect(() => {
    if (app.output) reset();
  }, [app.output]);
  const range =
    Number.isSafeInteger(inFrame) &&
    Number.isSafeInteger(outFrame) &&
    outFrame !== undefined &&
    outFrame <= Math.round(app.timeMap.sourceDuration * fps)
      ? loopFrames(source, app.timeMap)
      : undefined;
  const video = settings.kind === 'video';
  const sound = settings.kind === 'audio' || (video && settings.audio !== 'none');
  const size = video
    ? settings.custom
      ? { width: Number(settings.width), height: Number(settings.height) }
      : options.size
    : undefined;
  const width = size?.width ?? source.width,
    height = size?.height ?? source.height;
  const duration =
    clips.length || source.graphics?.length || source.nested?.length ? app.timeMap.duration : 0;
  const seconds = (options.rangeOnly && range ? range.end - range.start : Math.round(duration * fps)) / fps;
  const { profile, problem: invalid } = encoding(settings, width, height, seconds, fps);
  const plan = planDelivery(source, duration, range, {
    ...options,
    size,
    profile,
    loudness: sound ? options.loudness : undefined,
  });
  const languageTracks = app.editing.caption_tracks ?? [];
  const selectedTrack =
    settings.trackId && settings.trackId !== 'primary'
      ? languageTracks.find((track) => track.id === settings.trackId)
      : undefined;
  const primary = !settings.trackId || settings.trackId === 'primary';
  const selectedCaptions = primary ? app.editing.captions : selectedTrack?.captions;
  const captionRequired =
    (settings.kind === 'subtitles' && primary) ||
    (video && app.subtitles && app.editing.caption_primary_enabled !== false);
  const badDimensions =
    video &&
    settings.custom &&
    ![width, height].every((n) => Number.isSafeInteger(n) && n >= 16 && n <= 4096 && n % 2 === 0);
  const problem =
    (badDimensions ? '宽高需为 16 至 4096 之间的偶数。' : '') ||
    plan.problem ||
    invalid ||
    (settings.kind === 'subtitles' && !selectedCaptions ? '所选字幕轨已删除，请重新选择。' : '') ||
    (settings.kind === 'subtitles' && !selectedCaptions?.length ? '还没有字幕，请先转写或添加字幕。' : '');
  const estimate = problem ? undefined : estimateBytes(profile, width, height, seconds);
  function update(changes: Partial<DeliveryOptions>) {
    framing.clear();
    setOptions((current) => ({ ...current, ...changes }));
    if ('size' in changes) setSettings((current) => ({ ...current, preset: 'custom', custom: false }));
  }
  function configure(changes: Partial<Settings>) {
    framing.clear();
    setSettings((current) => ({
      ...current,
      ...changes,
      preset:
        'kind' in changes || 'audioFormat' in changes || 'format' in changes ? current.preset : 'custom',
    }));
  }
  function choosePreset(value: string) {
    framing.clear();
    const next = presetOptions(value, source.fps);
    setSettings(next.settings);
    setOptions((current) => ({ ...current, size: next.size, offset: 0.5 }));
  }
  return {
    ...plan,
    problem,
    source,
    range,
    options,
    framing,
    update,
    reset,
    settings,
    configure,
    choosePreset,
    profile,
    video,
    sound,
    captionRequired,
    estimate,
    extension: exportExtension(profile),
    languageTracks,
    subtitles:
      video &&
      app.subtitles &&
      ((app.editing.caption_primary_enabled !== false && app.editing.captions.length > 0) ||
        languageTracks.some((track) => track.enabled && track.captions.length > 0)),
    original:
      !options.size &&
      !options.rangeOnly &&
      options.loudness === undefined &&
      settings.kind === 'video' &&
      settings.preset === 'auto' &&
      !profile &&
      !settings.custom,
  };
}
