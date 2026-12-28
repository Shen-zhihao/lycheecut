// 剪辑预览、逐帧步进、剪点定位和画面工具。专注模式与普通模式共用一个播放器。
import type { ReactNode } from 'react';
import { BusyButton } from '@/components/Loading';
import { Icon, IconButton } from '@/components/ui';
import { frameTime, type EditorPlayback } from '@/hooks/useEditorPlayback';

type PlaybackProps = {
  playback: EditorPlayback;
  refresh: () => Promise<void>;
  disabled: boolean;
  preparing: boolean;
  editPoints?: readonly number[];
  tools?: ReactNode;
  metadata?: string;
};
export default function PlaybackBar({
  playback,
  refresh,
  disabled,
  preparing,
  editPoints,
  tools,
  metadata,
}: PlaybackProps) {
  const { state, command } = playback;
  const frame = state.target ?? state.frame;
  const previous = editPoints?.reduce<number | undefined>(
    (last, value) => (value < frame ? value : last),
    undefined
  );
  const next = editPoints?.find((value) => value > frame);
  const refreshLabel = playback.url ? '重新加载' : '打开预览';
  const reload = (
    <BusyButton
      className="button small secondary playback-refresh"
      aria-label={refreshLabel}
      title={refreshLabel}
      busy={preparing}
      disabled={disabled}
      onClick={refresh}
    >
      <Icon name={playback.url ? 'refresh' : 'eye'} />
    </BusyButton>
  );
  return (
    <div className="editor-playback" data-transport={editPoints ? 'multitrack' : undefined}>
      <div className="playback-buttons">
        {editPoints && (
          <IconButton
            className="transport-cut"
            label="上一个剪点"
            icon={<Icon name="prevEdit" size={16} />}
            size="sm"
            variant="ghost"
            disabled={!state.ready || previous === undefined}
            onClick={() => {
              if (previous !== undefined) playback.seek(previous);
            }}
          />
        )}
        <IconButton
          label="上一帧"
          icon={<Icon name={editPoints ? 'frameLeft' : 'prev'} />}
          size="sm"
          variant="ghost"
          aria-keyshortcuts="ArrowLeft"
          disabled={!state.ready}
          onClick={() => command('step', -1)}
        />
        <IconButton
          className="transport-play"
          label={state.playing ? '暂停' : '播放'}
          icon={<Icon name={state.playing ? 'pause' : 'play'} size={18} />}
          size="sm"
          aria-keyshortcuts="Space"
          disabled={!state.ready}
          onClick={() => command(state.playing ? 'pause' : 'play')}
        />
        <IconButton
          label="下一帧"
          icon={<Icon name={editPoints ? 'frameRight' : 'next'} />}
          size="sm"
          variant="ghost"
          aria-keyshortcuts="ArrowRight"
          disabled={!state.ready}
          onClick={() => command('step', 1)}
        />
        {editPoints && (
          <IconButton
            className="transport-cut"
            label="下一个剪点"
            icon={<Icon name="nextEdit" size={16} />}
            size="sm"
            variant="ghost"
            disabled={!state.ready || next === undefined}
            onClick={() => {
              if (next !== undefined) playback.seek(next);
            }}
          />
        )}
      </div>
      <span className="playback-time" title={metadata}>
        {frameTime(frame, state.fps)}{' '}
        <small>/ {frameTime(Math.ceil(state.duration * state.fps), state.fps)}</small>
      </span>
      {editPoints ? (
        <div className="transport-tools">
          {metadata && <span className="transport-format">{metadata}</span>}
          {reload}
          {tools}
        </div>
      ) : (
        reload
      )}
    </div>
  );
}
