// 单个素材的滑看、转写定位和整段操作，选段面板独立占据一行。
import type { PointerEvent } from 'react';
import { Button, CheckboxInput, Icon } from '@/components/ui';
import type { MediaCatalogEntry } from '@/domain/mediaCatalog';
import type { MediaLibraryItem } from '@/domain/mediaLibrary';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { LocalAsset } from '@/native';
import SourceThumbnail from '@/pages/smartEdit/components/MediaLibrary/components/SourceThumbnail';
import type { SpeechMatch } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import {
  scrubFrame,
  sourceFrames,
  type SourceCursor,
  type SourcePreview,
  type SourceSelection,
} from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';

type MediaCardProps = {
  fps: number;
  item: MediaLibraryItem;
  asset: LocalAsset;
  locked: boolean;
  organization?: MediaCatalogEntry;
  organize?: { selected: boolean; toggle: (checked: boolean) => void };
  cursor?: SourceCursor;
  selection?: SourceSelection;
  matches: SpeechMatch[];
  onSelect: (frame: number) => void;
  onSkim: (frame?: number) => void;
  onPreview: (frame?: SourcePreview) => void;
  onAdd: (slot: string) => void;
  onReference: (slot: string) => void;
};

const kindLabels = { video: '视频', image: '图片', audio: '音频' };

export default function MediaCard({
  fps,
  item,
  asset,
  locked,
  organization,
  organize,
  cursor,
  selection,
  matches,
  onSelect,
  onSkim,
  onPreview,
  onAdd,
  onReference,
}: MediaCardProps) {
  const frames = sourceFrames(asset, fps);
  const missing = item.status === 'missing';
  const disabled = locked || missing || !frames;
  const frame = cursor?.frame ?? selection?.frame;
  const duration = frameTime(frames, fps);
  const matchIndex = matches.findIndex((match) => match.frame > (selection?.frame ?? -1));
  const next = Math.max(0, matchIndex);
  const match = matches[next];

  function skim(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.pointerType === 'touch') return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width > 0) onSkim(scrubFrame((event.clientX - left) / width, frames));
  }

  return (
    <article className="media-library-item" aria-label={item.name} data-selected={Boolean(selection)}>
      <div
        className="media-library-thumb"
        onPointerEnter={skim}
        onPointerMove={skim}
        onPointerLeave={() => onSkim()}
        onPointerCancel={() => onSkim()}
      >
        <SourceThumbnail
          fps={fps}
          slot={item.id}
          asset={asset}
          cursor={cursor}
          paused={locked}
          onPreview={onPreview}
        />
        <Button
          variant="bare"
          className="media-library-pick"
          aria-label={'选择素材区间 · ' + item.name}
          aria-pressed={Boolean(selection)}
          aria-keyshortcuts="I O"
          title={missing ? '请重新关联文件' : '横向滑看，单击选段 · I 标入点，O 标出点'}
          disabled={disabled}
          onClick={(event) => {
            const { left, width } = event.currentTarget.getBoundingClientRect();
            onSelect(
              event.detail && width ? scrubFrame((event.clientX - left) / width, frames) : (frame ?? 0)
            );
          }}
        >
          {selection && (
            <span
              className="media-library-extent"
              style={{
                left: (selection.start / frames) * 100 + '%',
                width: ((selection.end - selection.start) / frames) * 100 + '%',
              }}
            />
          )}
          {frame !== undefined && (
            <span
              className="media-library-playhead"
              style={{ left: (frame / Math.max(1, frames - 1)) * 100 + '%' }}
            />
          )}
          <span className="media-library-time">
            {cursor
              ? frameTime(cursor.frame, fps).slice(3)
              : frames
                ? duration.slice(frames >= 3600 * fps ? 0 : 3, frames % fps ? undefined : -3)
                : '时长未知'}
          </span>
        </Button>
      </div>
      {organize && (
        <div className="media-card-select">
          <CheckboxInput
            label={'整理 · ' + item.name}
            value={organize.selected}
            onChange={organize.toggle}
            disabled={locked}
          />
        </div>
      )}
      <div className="media-library-copy">
        <Button variant="bare" disabled={disabled} title={item.name} onClick={() => onSelect(frame ?? 0)}>
          {item.name}
        </Button>
        <small>
          <span>{kindLabels[asset.kind]}</span>
          {missing ? (
            <span className="media-library-missing">文件缺失</span>
          ) : (
            <span title={'当前时间线引用 ' + item.usageCount + ' 次'} data-used={item.onTimeline}>
              {item.onTimeline ? '已用 ' + item.usageCount + ' 次' : '未上轨'}
            </span>
          )}
        </small>
      </div>
      {organization && (organization.favorite || organization.tags.length > 0) && (
        <div className="media-card-catalog" title={organization.tags.join('、')}>
          {organization.favorite && (
            <span>
              <Icon name="heart" size={12} />
              已收藏
            </span>
          )}
          {organization.tags.slice(0, 3).map((tag) => (
            <span key={tag}>{tag}</span>
          ))}
        </div>
      )}
      <div className="media-library-actions">
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          title="引用到 AI 剪辑"
          label="引用"
          onClick={() => onReference(item.id)}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          title="整段追加到轨道末尾"
          label="上轨"
          onClick={() => onAdd(item.id)}
        />
      </div>
      {match && (
        <Button
          variant="bare"
          className="media-library-match"
          disabled={disabled}
          title={'定位原声 · ' + match.text + ' · ' + frameTime(match.frame, fps)}
          aria-label={'定位转写 · ' + match.text + ' · ' + (next + 1) + '/' + matches.length}
          onClick={() => onSelect(Math.min(frames - 1, match.frame))}
        >
          <Icon name="text" size={12} />
          <span>{match.text}</span>
          <time>{frameTime(match.frame, fps).slice(3, -3)}</time>
          {matches.length > 1 && (
            <span>
              {next + 1}/{matches.length}
            </span>
          )}
        </Button>
      )}
    </article>
  );
}
