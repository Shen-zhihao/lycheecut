// 批量操作按最终计划列出会移动的内容，跨切点或锁定的片段仍保留原位。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { closeAllGaps } from '@/pages/smartEdit/lib/clipOperations';

type Props = {
  app: EditorController;
  batch: ReturnType<typeof closeAllGaps>;
  trackId?: string;
};
export default function RippleImpact({ app, batch, trackId }: Props) {
  const source = app.timeline;
  if (!source) return null;
  const main = source.tracks.find((track) => track.kind === 'video')?.id === trackId;
  const original = new Map(source.clips.map((clip) => [clip.id, clip.start]));
  const moved = new Set(
    batch.timeline.clips.filter((clip) => clip.start !== original.get(clip.id)).map((clip) => clip.track)
  );
  const moving = source.tracks.filter((track) => moved.has(track.id)).map((track) => track.name);
  const stationary = source.tracks
    .filter((track) => !moved.has(track.id) && batch.timeline.clips.some((clip) => clip.track === track.id))
    .map((track) => track.name);
  const oldCaptions = new Map(app.editing.captions.map((line) => [line.id, line.start]));
  const shifted = batch.editing.captions.filter((line) => line.start !== oldCaptions.get(line.id)).length;
  return (
    <>
      <p className="context-note">
        {batch.count} 处 · 移除 {batch.frames} 帧
      </p>
      {moving.length > 0 && <p className="context-note">向前移动 · {moving.join('、')}</p>}
      {stationary.length > 0 && <p className="context-note">位置不变 · {stationary.join('、')}</p>}
      <p className="context-note">
        {main ? (
          <>
            字幕移动 {shifted} 句，移除 {oldCaptions.size - batch.editing.captions.length}{' '}
            句。曲线、标记和入出点随主轨调整。
          </>
        ) : (
          '本次只收拢当前轨道。'
        )}
      </p>
    </>
  );
}
