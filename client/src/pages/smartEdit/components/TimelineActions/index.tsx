// 时间线工具栏处理标记、区间循环和波纹确认，沿用工作区的快捷键冲突与输入保护。
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button, Icon, IconButton, Popover } from '@/components/ui';
import { frameTime, type EditorPlayback } from '@/hooks/useEditorPlayback';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { loopFrames, type RangePoint, type TimelineMarker } from '@/pages/smartEdit/lib/timelineInteraction';
import { useBindings } from '@/shortcuts/bindings';
import { timelineShortcut } from '@/pages/smartEdit/components/TimelineActions/lib/timelineShortcut';
import './style.css';

interface TimelineActionsProps {
  editing: MultitrackEditing;
  locked: boolean;
  onSplit?: () => void;
  playback: EditorPlayback;
  map: EditorController['timeMap'];
  thumbnails: boolean;
  onThumbnails: () => void;
  onAdjustment: () => void;
  onMarker: (marker: TimelineMarker) => void;
}

export default function TimelineActions({
  editing,
  locked,
  onSplit,
  playback,
  map,
  thumbnails,
  onThumbnails,
  onAdjustment,
  onMarker,
}: TimelineActionsProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const rippleAnchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const { t, ripple } = editing;
  const full = t.tracks.length >= 24;
  const disabled =
    locked ||
    !editing.clip ||
    editing.trackLocked ||
    editing.linkedSelection ||
    editing.selectedIds.length > 1;
  const unavailable = locked || !t.clips.length || playback.state.target !== null || Boolean(editing.draft);
  const range = loopFrames(t, map);
  const looping = playback.state.looping;
  const bindings = useBindings();
  const ownerDocument = useWorkspaceDocument();

  function mark() {
    const existing = editing.mark();
    if (existing) onMarker(existing);
  }

  function setPoint(point: RangePoint) {
    if (looping) playback.command('pause');
    editing.range(point);
  }

  useEffect(() => {
    if (locked) setOpen(false);
  }, [locked, full]);
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (unavailable) return;
    const key = timelineShortcut(event, anchor.current, bindings);
    if (!key) return;
    event.preventDefault();
    if (key === 'q' || key === 'w') {
      if (!playback.mediaReady || editing.linkedSelection || editing.selectedIds.length > 1) return;
      const main = t.tracks.find((track) => track.kind === 'video');
      const underHead = t.clips.filter(
        (c) => c.track === main?.id && c.start < editing.frame && editing.frame < c.start + c.duration
      );
      const id = editing.clip?.id ?? (underHead.length === 1 ? underHead[0].id : undefined);
      if (!id) return;
      playback.command('pause');
      editing.requestRipple(key === 'q' ? 'trimHead' : 'trimTail', id);
    } else if (key === 'nudgeBack' || key === 'nudgeForward') {
      if (editing.linkedSelection || editing.trackLocked) return;
      editing.nudge((key === 'nudgeBack' ? -1 : 1) * (event.shiftKey ? 5 : 1));
    } else if (key === 'group' || key === 'ungroup') editing.collect(key);
    else if (key === 'm') mark();
    else setPoint(key === 'i' ? 'in' : 'out');
  });
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => handleShortcut(event);
    ownerDocument.addEventListener('keydown', keydown);
    return () => ownerDocument.removeEventListener('keydown', keydown);
  }, [ownerDocument]);

  return (
    <>
      <IconButton
        ref={anchor}
        variant="bare"
        label="添加轨道"
        icon={<Icon name="plus" size={17} />}
        aria-expanded={open}
        disabled={locked || (full && !t.clips.length)}
        onClick={() => setOpen(!open)}
      />
      <Popover
        open={open && !locked}
        anchor={anchor}
        onClose={() => setOpen(false)}
        label="添加轨道"
        width={156}
        className="timeline-menu"
      >
        {(['video', 'audio'] as const).map((kind) => (
          <Button
            key={kind}
            disabled={full}
            variant="ghost"
            size="sm"
            icon={<Icon name={kind === 'video' ? 'video' : 'volume'} size={16} />}
            onClick={() => {
              editing.addTrack(kind);
              setOpen(false);
              anchor.current?.focus();
            }}
          >
            {kind === 'video' ? '添加视频轨' : '添加音频轨'}
          </Button>
        ))}
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="layers" size={16} />}
          disabled={locked || !t.clips.length || (t.adjustments?.length ?? 0) >= 8}
          onClick={() => {
            setOpen(false);
            onAdjustment();
          }}
        >
          添加调整图层
        </Button>
      </Popover>
      <IconButton
        variant="bare"
        label="在播放头分割"
        icon={<Icon name="cut" size={16} />}
        disabled={disabled || !onSplit}
        onClick={onSplit}
      />
      <div ref={rippleAnchor} className="timeline-action-group">
        <Button
          variant="bare"
          className="timeline-command"
          disabled={disabled}
          title="删除片段并收拢后方内容"
          onClick={() => editing.requestRipple('delete')}
        >
          波纹删除
        </Button>
        <Button
          variant="bare"
          className="timeline-command"
          disabled={disabled}
          title="闭合所选片段前的间隙"
          onClick={() => editing.requestRipple('gap')}
        >
          闭合间隙
        </Button>
      </div>
      <Popover
        open={Boolean(ripple) && !locked}
        anchor={rippleAnchor}
        onClose={editing.cancelRipple}
        width={310}
        label="确认波纹操作"
        initialFocus=".ripple-cancel"
        placement="top"
      >
        {ripple && (
          <div className="timeline-ripple">
            <strong>
              {ripple.mode === 'trimHead'
                ? '波纹修剪片头'
                : ripple.mode === 'trimTail'
                  ? '波纹修剪片尾'
                  : ripple.mode === 'delete'
                    ? editing.linkedSelection
                      ? '波纹删除画面和原声'
                      : '波纹删除片段'
                    : '闭合前方间隙'}
            </strong>
            <span>
              {frameTime(Math.round(map.toOutput(ripple.plan.start / t.fps) * t.fps), t.fps)} –{' '}
              {frameTime(Math.round(map.toOutput(ripple.plan.end / t.fps) * t.fps), t.fps)}
            </span>
            {ripple.plan.movedTracks.length > 0 && <p>向前移动 · {ripple.plan.movedTracks.join('、')}</p>}
            {ripple.plan.stationaryTracks.length > 0 && (
              <p>位置不变 · {ripple.plan.stationaryTracks.join('、')}</p>
            )}
            {ripple.plan.primary ? (
              <p>
                字幕移动 {ripple.plan.shifted} 句，移除 {ripple.plan.removed}{' '}
                句。曲线、标记和入出点随主轨调整。
              </p>
            ) : (
              <p>主轨、字幕和标记保持原位。</p>
            )}
            <footer>
              <Button className="ripple-cancel" variant="secondary" size="sm" onClick={editing.cancelRipple}>
                取消
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={locked}
                onClick={() => {
                  playback.command('pause');
                  if (ripple.mode === 'trimHead' || ripple.mode === 'trimTail')
                    playback.resumeAtSourceFrame(ripple.plan.start);
                  editing.confirmRipple();
                }}
              >
                {ripple.mode === 'delete' ? '确认删除' : ripple.mode === 'gap' ? '确认闭合' : '确认修剪'}
              </Button>
            </footer>
          </div>
        )}
      </Popover>
      <IconButton
        variant="bare"
        label="吸附"
        icon={<Icon name="magnet" size={16} />}
        aria-pressed={editing.snap}
        onClick={() => editing.setSnap(!editing.snap)}
      />
      <IconButton
        variant="bare"
        label="显示视频缩略图"
        icon={<Icon name="film" size={16} />}
        aria-pressed={thumbnails}
        onClick={onThumbnails}
      />
      <div className="timeline-action-group timeline-range-tools" role="group" aria-label="标记和播放区间">
        <IconButton
          variant="bare"
          label="添加标记（M）"
          icon={<Icon name="bookmark" size={15} />}
          aria-keyshortcuts="M"
          disabled={unavailable}
          onClick={mark}
        />
        {(['in', 'out'] as const).map((point) => {
          const input = point === 'in';
          const key = input ? 'I' : 'O';
          const value = input ? t.inFrame : t.outFrame;
          const title = input ? '设为入点（I）' : '设为出点，包含当前帧（O）';
          return (
            <Button
              key={point}
              variant="bare"
              className="timeline-command timeline-point"
              aria-keyshortcuts={key}
              aria-label={title}
              aria-pressed={value !== undefined}
              disabled={unavailable}
              title={
                value === undefined
                  ? title
                  : title + ' · ' + frameTime(Math.round(map.toOutput(value / t.fps) * t.fps), t.fps)
              }
              onClick={() => setPoint(point)}
            >
              {key}
            </Button>
          );
        })}
        <Button
          variant="bare"
          className="timeline-command"
          aria-pressed={looping}
          aria-label={looping ? '停止循环' : '循环播放区间'}
          title={range ? '循环播放入点到出点' : '先设置入点和出点'}
          disabled={locked || (!looping && (!range || !playback.mediaReady))}
          icon={<Icon name={looping ? 'pause' : 'play'} size={12} />}
          onClick={() => {
            if (looping) playback.command('pause');
            else if (range) playback.loop(range.start, range.end);
          }}
        >
          {looping ? '停止' : '循环'}
        </Button>
        {(t.inFrame !== undefined || t.outFrame !== undefined) && (
          <IconButton
            variant="bare"
            label="清除入出点"
            icon={<Icon name="x" size={13} />}
            disabled={locked}
            onClick={() => setPoint('clear')}
          />
        )}
      </div>
    </>
  );
}
