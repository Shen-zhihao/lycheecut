// 只维护本次导出的临时选项，切换时间线或成功导出后恢复默认值。
import { useLayoutEffect, useState } from 'react';
import { originalDelivery, planDelivery, type DeliveryOptions } from '@/domain/delivery';
import { emptyTimeline } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { loopFrames } from '@/pages/smartEdit/lib/timelineInteraction';

export function useDelivery(app: EditorController) {
  const [options, setOptions] = useState(originalDelivery);
  const source = app.timeline ?? emptyTimeline();
  const { inFrame, outFrame, fps, clips } = source;

  useLayoutEffect(() => {
    setOptions(originalDelivery);
  }, [app.editorProject.generation, app.timelineBook.activeId]);

  useLayoutEffect(() => {
    if (app.output) setOptions(originalDelivery);
  }, [app.output]);

  // O 已保存为下一源帧，直接沿用循环播放的半开输出区间。
  const range =
    Number.isSafeInteger(inFrame) &&
    Number.isSafeInteger(outFrame) &&
    outFrame !== undefined &&
    outFrame <= Math.round(app.timeMap.sourceDuration * fps)
      ? loopFrames(source, app.timeMap)
      : undefined;
  const plan = planDelivery(source, clips.length ? app.timeMap.duration : 0, range, options);

  function update(changes: Partial<DeliveryOptions>) {
    setOptions((current) => ({ ...current, ...changes }));
  }

  return {
    ...plan,
    source,
    range,
    options,
    update,
    reset: () => setOptions(originalDelivery),
    subtitles: app.subtitles && app.editing.captions.length > 0,
  };
}
