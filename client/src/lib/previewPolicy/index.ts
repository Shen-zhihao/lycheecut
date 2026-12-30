// 普通多轨预览单独更新字幕层。候选、工程修订和导出仍使用完整编辑数据。
import type { Editing } from '../../../../packages/renderer/runtime/editing';

export const previewSizes = [360, 540, 720, 1080] as const;
export type PreviewSettings = {
  proxy: boolean;
  maxSide: (typeof previewSizes)[number];
  alphaView?: 'grid' | 'matte';
};

export function previewProcessKey(
  job: {
    kind?: string;
    timeline?: unknown;
    editing?: Editing;
    subtitles?: boolean;
    assets: object;
    template_id?: string;
    template_hash?: string;
    output?: object;
    previewSettings?: PreviewSettings;
  },
  generation: number,
  candidateId?: string
): string {
  if (job.kind !== 'timeline') {
    return JSON.stringify({
      generation,
      template: job.template_id,
      hash: job.template_hash,
      assets: job.assets,
      canvas: job.output,
    });
  }
  const media = {
    generation,
    timeline: job.timeline,
    assets: job.assets,
    previewSettings: job.previewSettings,
  };
  if (candidateId)
    return JSON.stringify({ ...media, candidateId, editing: job.editing, subtitles: job.subtitles });
  const timeline = job.timeline;
  // 普通节目预览只需要画面与声音参数。轨头改名、锁定和高度变化都不应取消播放。
  const tracks =
    timeline && typeof timeline === 'object' && 'tracks' in timeline && Array.isArray(timeline.tracks)
      ? timeline.tracks.map((track: unknown) => {
          if (!track || typeof track !== 'object' || Array.isArray(track)) return track;
          const { syncLocked, locked, height, name, color, ...mix } = track as Record<string, unknown>;
          return mix;
        })
      : undefined;
  return JSON.stringify({
    ...media,
    timeline: tracks ? { ...(timeline as object), tracks } : timeline,
    automation: job.editing?.automation,
  });
}
export function shouldAutoPreview(
  key: string,
  attempted: string,
  enabled: boolean,
  blocked: boolean
): boolean {
  return enabled && !blocked && Boolean(key) && key !== attempted;
}
