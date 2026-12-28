// 在源素材上标记 I/O，并将选段按当前工程的源帧放入可编辑轨道。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Icon, IconButton, Input } from '@/components/ui';
import { emptyTimeline } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  availableTracks,
  placementFrame,
  placeSource,
  type PlacementMode,
} from '@/pages/smartEdit/components/MediaLibrary/lib/placeSource';
import {
  sourceFrames,
  type SourceSelection,
} from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

type SourceControlsProps = {
  app: EditorController;
  locked: boolean;
  selection: SourceSelection;
  playheadFrame: number;
  scrollOnOpen: boolean;
  onSeek: (frame: number) => void;
  onMark: (point: 'i' | 'o' | 'clear') => void;
  onClose: () => void;
  onEndPreview: () => void;
};

export default function SourceControls({
  app,
  locked,
  selection,
  playheadFrame,
  scrollOnOpen,
  onSeek,
  onMark,
  onClose,
  onEndPreview,
}: SourceControlsProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [snap, setSnap] = useState(true);
  const [trackId, setTrackId] = useState('');
  const asset = app.assets[selection.slot];
  const frames = sourceFrames(asset);
  const timeline = app.timeline ?? emptyTimeline();
  const tracks = availableTracks(timeline, asset);
  const target = trackId ? tracks.find((track) => track.id === trackId) : tracks[0];
  const position = placementFrame(timeline, playheadFrame, snap);
  const { start, end, frame } = selection;

  useLayoutEffect(() => {
    if (scrollOnOpen) panel.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  function place(mode: PlacementMode) {
    if (locked) return;
    onEndPreview();
    void app.run(async () => {
      const result = placeSource(app, {
        slot: selection.slot,
        range: { start, end },
        mode,
        playheadFrame,
        snap,
        trackId,
      });
      app.setAssets(result.assets);
      app.setTimeline(result.timeline);
      app.setNotice(
        '选段已加入「' +
          result.track.name +
          '」 · ' +
          frameTime(result.clip.start, timeline.fps) +
          '，可撤销。'
      );
    });
  }

  return (
    <div
      className="media-library-range"
      ref={panel}
      role="group"
      aria-label={'素材选段 · ' + asset.name}
      onPointerLeave={onEndPreview}
    >
      <div className="media-range-title">
        <Icon name="cut" size={14} />
        <strong title={asset.name}>{asset.name}</strong>
        <time title={'选段共 ' + (end - start) + ' 帧'}>{((end - start) / 30).toFixed(2)} 秒</time>
        <IconButton label="关闭选段" icon={<Icon name="x" />} variant="ghost" size="sm" onClick={onClose} />
      </div>
      <div className="media-range-scrubber">
        <Input
          aria-label="源素材位置"
          type="range"
          min={0}
          max={frames - 1}
          step={1}
          value={frame}
          disabled={locked}
          aria-valuetext={frameTime(frame, 30)}
          onChange={(event) => onSeek(event.target.valueAsNumber)}
          onBlur={onEndPreview}
          style={{
            background:
              'linear-gradient(to right, var(--line2) ' +
              (start / frames) * 100 +
              '%, var(--primary) ' +
              (start / frames) * 100 +
              '% ' +
              (end / frames) * 100 +
              '%, var(--line2) ' +
              (end / frames) * 100 +
              '%)',
          }}
        />
        <time title="源素材时码">{frameTime(frame, 30).slice(3)}</time>
      </div>
      <div className="media-range-marks">
        <Button
          size="sm"
          title="将当前帧设为入点"
          aria-label="设置入点 I"
          aria-keyshortcuts="I"
          disabled={locked}
          onClick={() => onMark('i')}
        >
          <kbd>I</kbd>
          <time>{frameTime(start, 30).slice(3)}</time>
        </Button>
        <Button
          size="sm"
          title="将当前帧设为出点，包含该帧"
          aria-label="设置出点 O"
          aria-keyshortcuts="O"
          disabled={locked}
          onClick={() => onMark('o')}
        >
          <kbd>O</kbd>
          <time>{frameTime(end - 1, 30).slice(3)}</time>
        </Button>
        <IconButton
          label="重置为整段"
          size="sm"
          variant="ghost"
          icon={<Icon name="refresh" />}
          disabled={locked || (start === 0 && end === frames)}
          onClick={() => onMark('clear')}
        />
      </div>
      <div className="media-range-target">
        <select
          aria-label="追加或插入的目标轨道"
          title="追加和插入使用所选轨道，叠放自动选择上层"
          value={target?.id ?? ''}
          disabled={locked || !tracks.length}
          onChange={(event) => setTrackId(event.target.value)}
        >
          {!target && (
            <option value="" disabled>
              {tracks.length ? '重新选轨' : '无可用轨道'}
            </option>
          )}
          {tracks.map((track) => (
            <option key={track.id} value={track.id}>
              {track.name}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={snap}
          disabled={locked}
          title="叠放或插入时，在 5 帧内吸附切点、标记与区间边界"
          onClick={() => setSnap(!snap)}
        >
          <Icon name="magnet" size={14} />
          {snap ? '吸附' : '自由'}
        </Button>
        <time title="叠放或插入的工程源时码">{frameTime(position, 30).slice(3)}</time>
      </div>
      <div className="media-range-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={locked || !target}
          label="追加"
          title="放到所选轨道末尾"
          onClick={() => place('append')}
        />
        <Button
          size="sm"
          disabled={locked}
          label="叠放"
          title="在播放头上方的空闲轨道叠放，必要时新建上层轨道"
          onClick={() => place('overlay')}
        />
        <Button
          size="sm"
          disabled={locked || !target}
          label="插入"
          title="在播放头切开，只顺移所选轨道的后续片段"
          onClick={() => place('insert')}
        />
      </div>
    </div>
  );
}
