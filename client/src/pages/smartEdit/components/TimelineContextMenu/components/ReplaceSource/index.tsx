// 保时长替换只列出同类型、可完整覆盖片段的工程素材。
import { useState } from 'react';
import type { TimelineClip } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { libraryItems } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import MenuItem from '@/pages/smartEdit/components/TimelineContextMenu/components/MenuItem';
export default function ReplaceSource({
  app,
  clip,
  locked,
  onReplace,
}: {
  app: EditorController;
  clip: TimelineClip;
  locked: boolean;
  onReplace: (slot: string) => void;
}) {
  const [replacement, setReplacement] = useState('');
  const asset = app.assets[clip.asset];
  const choices = app.timeline
    ? libraryItems(app.assets, app.timeline).filter((candidate) => {
        const replacement = app.assets[candidate.id];
        return (
          candidate.status === 'ready' &&
          candidate.kind === asset?.kind &&
          candidate.assetId !== asset?.asset_id &&
          (candidate.kind === 'image' ||
            sourceFrames(replacement, app.timeline?.fps) >= (clip.sourceDuration ?? clip.duration))
        );
      })
    : [];
  return (
    <>
      <p className="context-note">
        替换后保留位置、时长和属性，使用新素材开头的 {clip.sourceDuration ?? clip.duration} 帧。
      </p>
      {!choices.length && <p className="context-note">请先导入足够长的同类素材。</p>}
      {choices.map((c) => (
        <MenuItem key={c.id} label={c.name} checked={replacement === c.id} run={() => setReplacement(c.id)} />
      ))}
      <MenuItem label="确认替换" disabled={!replacement || locked} run={() => onReplace(replacement)} />
    </>
  );
}
