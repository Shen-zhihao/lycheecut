// 标记素材入出点、映射源音画，并在确认后一次性应用覆盖候选。
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, FormDialog, Icon, IconButton, Input } from '@/components/ui';
import { emptyTimeline } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  availableTracks,
  placeSource,
  resolvePlacementRange,
  type PlacementAnchor,
  type PlacementMode,
  type SourceMapping,
  type SourcePlacementResult,
} from '@/pages/smartEdit/components/MediaLibrary/lib/placeSource';
import {
  sourceFrames,
  type SourceSelection,
} from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import './style.css';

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

type PendingOverwrite = {
  result: SourcePlacementResult;
  timeline: EditorController['timeline'];
  assets: EditorController['assets'];
  editing: EditorController['editing'];
  generation: number;
  timelineId: string;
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
  const overwriteButton = useRef<HTMLButtonElement>(null);
  const timingId = useId();
  const [anchor, setAnchor] = useState<PlacementAnchor>('playhead');
  const [mapping, setMapping] = useState<SourceMapping>('embedded');
  const [snap, setSnap] = useState(true);
  const [trackId, setTrackId] = useState('');
  const [audioTrackId, setAudioTrackId] = useState('');
  const [pending, setPending] = useState<PendingOverwrite>();
  const asset = app.assets[selection.slot];
  const fps = app.timeline?.fps ?? 30;
  const frames = sourceFrames(asset, fps);
  const timeline = app.timeline ?? emptyTimeline();
  const tracks = availableTracks(timeline, asset);
  const target = trackId ? tracks.find((track) => track.id === trackId) : tracks[0];
  const mapsAudio = mapping === 'audio' || mapping === 'separate';
  const audioTracks = mapsAudio ? availableTracks(timeline, 'audio') : [];
  const audioTarget = audioTrackId ? audioTracks.find((track) => track.id === audioTrackId) : audioTracks[0];
  const hasTarget = (mapping === 'audio' || target) && (!mapsAudio || audioTarget);
  const { start, end, frame } = selection;
  const timing = { range: { start, end }, playheadFrame, snap, anchor };
  let placement: ReturnType<typeof resolvePlacementRange> | undefined;
  let timingProblem = '';
  try {
    placement = resolvePlacementRange(timeline, asset, timing);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    timingProblem = error.message;
  }
  const conflict = pending?.result.overwrite;
  const stale = Boolean(
    pending &&
    (pending.timeline !== app.timeline ||
      pending.assets !== app.assets ||
      pending.editing !== app.editing ||
      pending.generation !== app.editorProject.generation ||
      pending.timelineId !== app.timelineBook.activeId)
  );

  useLayoutEffect(() => {
    if (scrollOnOpen) panel.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  function applyPlacement(result: SourcePlacementResult) {
    // 同一回调内提交全部状态，时间线历史只记录一步。
    app.setAssets(result.assets);
    if (result.editing !== app.editing) app.setEditing(result.editing);
    app.setTimeline(result.timeline);
    const names = result.audioTrack
      ? result.track.name + '」与「' + result.audioTrack.name
      : result.track.name;
    app.setNotice(
      '选段已加入「' + names + '」 · ' + frameTime(result.clip.start, result.timeline.fps) + '，可撤销。'
    );
  }

  function place(mode: PlacementMode) {
    if (locked || pending) return;
    onEndPreview();
    void app.run(async () => {
      const result = placeSource(app, {
        ...timing,
        slot: selection.slot,
        mode,
        trackId,
        mapping,
        audioTrackId: audioTarget?.id ?? audioTrackId,
      });
      if (result.overwrite && (result.overwrite.conflicts.length || result.overwrite.removedCaptions)) {
        setPending({
          result,
          timeline: app.timeline,
          assets: app.assets,
          editing: app.editing,
          generation: app.editorProject.generation,
          timelineId: app.timelineBook.activeId,
        });
        return;
      }
      applyPlacement(result);
    });
  }

  function confirmOverwrite() {
    if (!pending || stale || locked) return;
    setPending(undefined);
    void app.run(async () => applyPlacement(pending.result));
  }

  const rangeText = (first: number, last: number) => frameTime(first, fps) + ' – ' + frameTime(last - 1, fps);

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
        <time title={'选段共 ' + (end - start) + ' 帧'}>{((end - start) / fps).toFixed(2)} 秒</time>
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
          aria-valuetext={frameTime(frame, fps)}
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
        <time title="源素材时码">{frameTime(frame, fps).slice(3)}</time>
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
          <time>{frameTime(start, fps).slice(3)}</time>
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
          <time>{frameTime(end - 1, fps).slice(3)}</time>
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
      <div className="source-controls-settings">
        <div className="source-controls-alignment">
          <select
            aria-label="三点编辑对齐方式"
            aria-describedby={timingId}
            value={anchor}
            disabled={locked}
            onChange={(event) => {
              const value = event.target.value;
              if (value === 'playhead' || value === 'sourceIn' || value === 'sourceOut') setAnchor(value);
            }}
          >
            <option value="playhead">源 I/O ＋ 播放头</option>
            <option value="sourceIn">节目 I/O ＋ 源入点</option>
            <option value="sourceOut">节目 I/O ＋ 源出点</option>
          </select>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={snap}
            disabled={locked}
            title="播放头落点在 5 帧内吸附切点、标记与区间边界。节目 I/O 直接使用标记帧。"
            onClick={() => setSnap(!snap)}
          >
            <Icon name="magnet" size={14} />
            {snap ? '吸附' : '自由'}
          </Button>
        </div>
        <div className="source-controls-timing" id={timingId}>
          {placement ? (
            <>
              <span>
                节目 <time>{rangeText(placement.start, placement.start + placement.duration)}</time>
              </span>
              <span>
                来源 <time>{rangeText(placement.source.start, placement.source.end)}</time>
              </span>
            </>
          ) : (
            <span className="source-controls-warning" role="status">
              {timingProblem}
            </span>
          )}
        </div>
        {asset.kind === 'video' && (
          <label className="source-controls-field">
            <span>源音画</span>
            <select
              aria-label="源音画映射"
              value={mapping}
              disabled={locked}
              onChange={(event) => {
                const value = event.target.value;
                if (value === 'embedded' || value === 'picture' || value === 'separate' || value === 'audio')
                  setMapping(value);
              }}
            >
              <option value="embedded">画面与原声</option>
              <option value="picture">仅画面</option>
              <option value="separate" disabled={asset.has_audio !== true}>
                画面 ＋ 独立原声
              </option>
              <option value="audio" disabled={asset.has_audio !== true}>
                仅原声
              </option>
            </select>
          </label>
        )}
        {mapping !== 'audio' && (
          <label className="source-controls-field">
            <span>{asset.kind === 'audio' ? '音频轨' : '视频轨'}</span>
            <select
              aria-label={asset.kind === 'audio' ? '音频目标轨道' : '视频目标轨道'}
              title="追加、插入和覆盖使用所选轨道，叠放自动选择上层"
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
          </label>
        )}
        {mapsAudio && (
          <label className="source-controls-field">
            <span>原声音轨</span>
            <select
              aria-label="原声音频目标轨道"
              title="叠放要求这条音轨在落点范围内空闲"
              value={audioTarget?.id ?? ''}
              disabled={locked || !audioTracks.length}
              onChange={(event) => setAudioTrackId(event.target.value)}
            >
              {!audioTarget && (
                <option value="" disabled>
                  {audioTracks.length ? '重新选轨' : '无可用音轨'}
                </option>
              )}
              {audioTracks.map((track) => (
                <option key={track.id} value={track.id}>
                  {track.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="media-range-actions source-controls-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={locked || !hasTarget}
          label="追加"
          title="将源选段放到所选轨道末尾"
          onClick={() => place('append')}
        />
        <Button
          size="sm"
          disabled={locked || (mapsAudio && !audioTarget)}
          label="叠放"
          title="将源选段叠放到播放头处，画面自动选择空闲上层轨道"
          onClick={() => place('overlay')}
        />
        <Button
          size="sm"
          disabled={locked || !hasTarget || !placement}
          label="插入"
          title="在三点编辑的落点切开目标轨，目标轨和同步锁轨的后续片段顺移"
          onClick={() => place('insert')}
        />
        <Button
          ref={overwriteButton}
          size="sm"
          disabled={locked || !hasTarget || !placement}
          label="覆盖"
          title="按三点编辑区间覆盖目标轨；覆盖已有片段或字幕前会显示预演"
          onClick={() => place('overwrite')}
        />
      </div>
      {pending && conflict && (
        <FormDialog
          title="确认覆盖"
          role="alertdialog"
          size="compact"
          height="content"
          returnFocus={overwriteButton.current}
          trackChanges={false}
          feedback={stale ? '时间线、字幕或素材已变化。请取消并重新预演。' : undefined}
          onClose={() => setPending(undefined)}
          actions={
            <>
              <Button label="取消" onClick={() => setPending(undefined)} />
              <Button
                variant="destructive"
                label="确认覆盖"
                disabled={locked || stale}
                onClick={confirmOverwrite}
              />
            </>
          }
        >
          <div className="source-overwrite-preview">
            <p>
              节目范围 <time>{rangeText(conflict.range.start, conflict.range.end)}</time>（含两端）
            </p>
            <p>
              将覆盖 {conflict.conflicts.length} 个片段的重叠内容，移除 {conflict.removedCaptions} 条字幕。
            </p>
            {conflict.conflicts.length > 0 && (
              <ul aria-label="被覆盖的片段区间">
                {conflict.conflicts.map((item) => (
                  <li key={item.clipId}>
                    <span>{timeline.tracks.find((track) => track.id === item.trackId)?.name}</span>
                    <time>{rangeText(item.start, item.end)}</time>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </FormDialog>
      )}
    </div>
  );
}
