// 当前工程的源画面任务只在显式操作时运行，MCP 与桌面复用校验和进度流程。
import { runVision, type MediaProgress, type VisualRequest } from '@/lib/scopedMedia';
import {
  readSceneIndex,
  searchScenes,
  readFramingOutput,
  readSubjectOutput,
  type IndexedScene,
  type SceneRange,
} from '@/domain/visualIntelligence';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { TimelineClip, FollowPace } from '@/domain/timeline';
import type { LocalAsset } from '@/native';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
export type VisualSource = { assetId: string; asset: LocalAsset; ranges?: SceneRange[] };
export type VisualWork = {
  signal: AbortSignal;
  allowDownload: boolean;
  progress: (value: MediaProgress) => void;
};
export type Detector = 'portrait' | 'object';
export async function visualAnalysis<T>(
  app: EditorController,
  work: VisualWork,
  operation: (analysis: ReturnType<typeof visualActions>) => Promise<T>
) {
  return app.withLocalFiles(async () => {
    work.signal.throwIfAborted();
    await app.closePreview(true);
    work.signal.throwIfAborted();
    const output = await operation(visualActions(app, work));
    work.signal.throwIfAborted();
    return output;
  });
}
function visualActions(app: EditorController, { signal, allowDownload, progress }: VisualWork) {
  const fps = app.timeline?.fps ?? 30;
  const workspaceId = app.editorProject.workspaceId;
  const batchProgress = (index: number, total: number) => (value: MediaProgress) => {
    if (value.stage === 'download-model' || value.percent === undefined) progress(value);
    else progress({ ...value, percent: Math.round((100 * index + value.percent) / total) });
  };
  const run = (asset: LocalAsset | undefined, request: VisualRequest, report = progress) =>
    runVision(workspaceId, asset, request, signal, allowDownload, report);
  return {
    async index(sources: VisualSource[]) {
      const rows: IndexedScene[] = [];
      for (const [i, { assetId, asset, ranges }] of sources.entries()) {
        signal.throwIfAborted();
        const result = await run(
          asset,
          { type: 'scenes', fps, ...(ranges ? { ranges } : {}) },
          batchProgress(i, sources.length)
        );
        rows.push(...readSceneIndex(result, assetId, sourceFrames(asset, fps), ranges));
        if (rows.length > 4096) throw Error('镜头太多，请缩小素材范围再分析。');
      }
      return rows;
    },
    async embed(queries: string[]) {
      const data = await run(undefined, { type: 'search', queries, fps });
      if (
        !data ||
        typeof data !== 'object' ||
        !('features' in data) ||
        !Array.isArray(data.features) ||
        data.features.length !== queries.length ||
        !data.features.every((entry: unknown): entry is string => typeof entry === 'string')
      )
        throw Error('没有收到完整的检索结果。');
      return data.features;
    },
    async search(index: IndexedScene[], query: string) {
      const data = await run(undefined, { type: 'search', query, fps });
      if (!data || typeof data !== 'object' || !('feature' in data)) throw Error('未能理解检索词。');
      return searchScenes(index, data.feature);
    },
    async dimensions(clip: TimelineClip) {
      const data = await run(app.assets[clip.asset], { type: 'dimensions', fps });
      if (
        !data ||
        typeof data !== 'object' ||
        !('width' in data) ||
        !('height' in data) ||
        typeof data.width !== 'number' ||
        typeof data.height !== 'number' ||
        ![data.width, data.height].every((value) => Number.isSafeInteger(value) && value > 0)
      )
        throw Error('无法读取画面尺寸。');
      return { width: data.width, height: data.height };
    },
    async subject(
      clip: TimelineClip,
      detector: Detector,
      anchor: number,
      region?: { x: number; y: number; width: number; height: number }
    ) {
      const data = await run(app.assets[clip.asset], {
        type: 'subject',
        fps,
        start: clip.in,
        frames: clip.duration,
        anchor,
        detector,
        ...(region ? { region } : {}),
      });
      return readSubjectOutput(data, clip, fps);
    },
    async reframe(clips: TimelineClip[], detector: Detector, pace: FollowPace) {
      const changes = [];
      for (const [i, clip] of clips.entries()) {
        signal.throwIfAborted();
        const request: VisualRequest = {
          type: 'reframe',
          fps,
          detector,
          pace,
          start: clip.in,
          frames: clip.sourceDuration ?? clip.duration,
          ...(clip.effects?.subjectMask ? { mask: clip.effects.subjectMask } : {}),
        };
        const data = await run(app.assets[clip.asset], request, batchProgress(i, clips.length));
        changes.push({ clipId: clip.id, ...readFramingOutput(data, clip, fps) });
      }
      return changes;
    },
  };
}
