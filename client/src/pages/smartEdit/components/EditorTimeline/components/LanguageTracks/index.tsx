// 附加字幕按独立语言计时，点击定位到对应的字幕编辑器，不占用主文稿选区。
import { useMemo } from 'react';
import { Icon, IconButton } from '@/components/ui';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { captionDisplayEnd, extendedOutput } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import './style.css';

export type LanguageSelection = { trackId: string; captionId: string };
type LanguageTracksProps = {
  app: EditorController;
  pxSec: number;
  left: number;
  visibleWidth: number;
  selected?: LanguageSelection;
  onSelect: (selection: LanguageSelection, startSeconds: number) => void;
  locked: boolean;
};

export default function LanguageTracks({
  app,
  pxSec,
  left,
  visibleWidth,
  selected,
  onSelect,
  locked,
}: LanguageTracksProps) {
  const { caption_tracks: tracks } = app.editing;
  const map = app.timeMap;
  const rows = useMemo(
    () =>
      tracks
        ?.map((track, index) => ({
          track,
          number: index + 2,
          visible: track.captions.flatMap((caption, position) => {
            const start = extendedOutput(map, caption.start);
            const end = extendedOutput(map, captionDisplayEnd(track.captions, position));
            if (end * pxSec < left - 80 || start * pxSec > left + visibleWidth + 80 || start >= map.duration)
              return [];
            return [{ caption, start, end: Math.min(map.duration, end) }];
          }),
        }))
        .reverse(),
    [tracks, map, left, pxSec, visibleWidth]
  );
  if (!rows?.length) return null;
  return (
    <>
      {rows.map(({ track, number, visible }) => (
        <div
          className="editor-track-row language-track"
          key={track.id}
          role="group"
          aria-label={'字幕轨 · ' + track.label}
          data-editor-shortcuts="off"
          data-hidden={!app.subtitles || !track.enabled || undefined}
        >
          <div className="track-label">
            <strong className="track-badge">T{number}</strong>
            <span title={track.label + ' · ' + track.language}>{track.label}</span>
            <IconButton
              size="sm"
              variant="bare"
              label={(track.enabled ? '隐藏' : '显示') + track.label}
              aria-pressed={track.enabled}
              disabled={locked}
              title={app.subtitles ? '切换本轨显示' : '工程字幕总开关已关闭'}
              icon={<Icon size={14} name={track.enabled ? 'eye' : 'eyeOff'} />}
              onClick={() =>
                app.setEditing((current) => ({
                  ...current,
                  caption_tracks: current.caption_tracks?.map((item) =>
                    item.id === track.id ? { ...item, enabled: !item.enabled } : item
                  ),
                }))
              }
            />
          </div>
          <div className="language-caption-lane">
            {visible.map(({ caption, start, end }) => (
              <button
                type="button"
                key={caption.id}
                aria-label={caption.text}
                title={caption.text}
                aria-pressed={selected?.trackId === track.id && selected.captionId === caption.id}
                disabled={locked}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => onSelect({ trackId: track.id, captionId: caption.id }, start)}
                style={{ left: start * pxSec, width: Math.max(2, (end - start) * pxSec - 1) }}
              >
                {caption.text}
              </button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
