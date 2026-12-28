// 片名、真实转场重叠区、波形音量线与淡变手柄，画面和原声共享片段标识。
import type { KeyboardEvent, PointerEvent } from 'react';
import { Icon } from '@/components/ui';
import type { LocalAsset } from '@/native';
import type { TimelineClip } from '@/domain/timeline';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  adjustClip,
  incomingOverlap,
  volumePosition,
  type DragMode,
} from '@/pages/smartEdit/lib/timelineInteraction';
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import './style.css';

interface ClipControlsProps {
  editing: MultitrackEditing;
  clip: TimelineClip;
  audio: boolean;
  asset?: LocalAsset;
  name: string;
  locked: boolean;
  map: EditorController['timeMap'];
  pxSec: number;
  down: (event: PointerEvent, id: string, mode: DragMode) => void;
}

const transitions = { dissolve: '叠化', black: '过黑', wipe: '擦除' };

const fadeLines = {
  linear: 'M0 100L100 0',
  in: 'M0 100Q50 100 100 0',
  out: 'M0 100Q50 0 100 0',
  smooth: 'M0 100C33.33 100 66.67 0 100 0',
};

export default function ClipControls({
  editing,
  clip,
  audio,
  asset,
  name,
  locked,
  map,
  pxSec,
  down,
}: ClipControlsProps) {
  const { t, draft } = editing;
  const fps = t.fps;
  const active = draft?.clip.id === clip.id ? draft.mode : undefined;
  const original = active ? (t.clips.find((item) => item.id === clip.id) ?? clip) : clip;
  const overlap = incomingOverlap(t, original);
  const effects = clip.effects?.disabled ? undefined : clip.effects;
  const linked = audio && t.tracks.some((track) => track.id === clip.track && track.kind === 'video');
  const separate = audio && (linked || effects?.audioIn !== undefined || effects?.audioOut !== undefined);
  const keyframes = effects?.keyframes;
  const keyTimes = new Set(
    Object.entries(keyframes ?? {})
      .filter(([channel]) => audio === (channel === 'volume'))
      .flatMap(([, points]) => points.map((point) => point.frame - (effects?.keyframeOffset ?? 0)))
      .filter((at) => at >= 0 && at < clip.duration)
  );
  const head = separate ? (effects?.audioIn ?? clip.fade_in) : clip.fade_in;
  const tail = separate ? (effects?.audioOut ?? clip.fade_out) : clip.fade_out;
  const end = clip.start + clip.duration;
  const output = (frame: number) => map.toOutput(frame / fps) * pxSec;
  const headWidth = output(clip.start + head) - output(clip.start);
  const tailWidth = output(end) - output(end - tail);
  const overlapWidth = overlap ? output(clip.start + clip.fade_in) - output(clip.start) : 0;
  const transition = transitions[effects?.transition ?? 'dissolve'];
  const curve = audio ? effects?.audioCurve : effects?.curve;
  const fadeLine =
    audio && curve === 'out' ? 'M0 100C33.33 47.64 66.67 0 100 0' : fadeLines[curve ?? 'linear'];
  const volume = clip.volume_db;
  const localFrame = Math.min(clip.duration - 1, Math.max(0, editing.frame - clip.start));
  const displayedVolume = audio
    ? sampleKeyframes(keyframes?.volume, localFrame + (effects?.keyframeOffset ?? 0), volume)
    : volume;
  const badgeSpace =
    (clip.groupId ? 16 : 0) +
    (clip.compoundId ? 16 : 0) +
    (clip.splitLinked ? 26 : 0) +
    (clip.sourceDuration ? 44 : 0);
  // 短淡入时片名让开手柄，长淡入时在手柄前截断，手柄本身始终按原帧定位。
  const width = output(end) - output(clip.start);
  const titleLeft = Math.max(overlapWidth, headWidth < Math.min(width / 3, 92) ? headWidth : 0) + 6;
  const titleRight = Math.max(
    badgeSpace ? badgeSpace + 22 : 8,
    width - tailWidth > titleLeft + 56 ? tailWidth + 6 : 0,
    headWidth > titleLeft + 56 ? width - headWidth + 6 : 0
  );
  const line = volumePosition(volume) * 100;
  const tabIndex = locked || editing.selected !== clip.id ? -1 : 0;
  const unit =
    active === 'volume'
      ? volume + ' dB'
      : active === 'fade_out' || active === 'audioOut'
        ? tail + ' 帧'
        : active === 'fade_in' || active === 'audioIn' || active === 'transition'
          ? head + ' 帧'
          : '';

  function change(event: KeyboardEvent, mode: DragMode) {
    if (locked || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const delta =
      (event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 1) * (event.shiftKey ? 5 : 1);
    if (mode === 'volume') {
      editing.patch(clip.id, { volume_db: Math.max(-60, Math.min(12, volume + delta)) });
      return;
    }
    const at =
      mode === 'transition'
        ? clip.start
        : mode === 'fade_in' || mode === 'audioIn'
          ? clip.start + head
          : end - tail;
    const offset = mode === 'transition' || mode === 'fade_out' || mode === 'audioOut' ? -delta : delta;
    const frames = (map.toOutput((at + offset) / fps) - map.toOutput(at / fps)) * fps;
    editing.patch(clip.id, adjustClip(t, clip, mode, frames, map, asset));
  }

  return (
    <div className="clip-controls" data-audio={audio || undefined}>
      {[...keyTimes].map((at) => (
        <i
          className="timeline-key"
          aria-hidden
          key={at}
          style={{ left: `clamp(5px, ${output(clip.start + at) - output(clip.start)}px, 100% - 6px)` }}
        />
      ))}
      {(['head', 'tail'] as const).map((side) => {
        const width = side === 'head' ? headWidth : tailWidth;
        if (width <= 0) return null;
        return (
          <svg
            key={side}
            className={`clip-fade-area ${side}`}
            aria-hidden="true"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            style={{ width }}
          >
            <path d={`${fadeLine}H0Z`} fill="var(--ed-clip-shade)" />
            <path d={fadeLine} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
          </svg>
        );
      })}
      {overlap && (
        <span
          className="clip-transition"
          style={{ width: overlapWidth }}
          title={transition + ' · ' + clip.fade_in + ' 帧'}
        >
          {overlapWidth > 32 && transition}
        </span>
      )}
      <span className="clip-title" style={{ left: titleLeft, right: titleRight }}>
        {audio && clip.audioMuted && <Icon name="volumeMuted" size={11} />}
        <span className="clip-title-name">
          {clip.disabled
            ? '已禁用 · '
            : audio && clip.audioMuted
              ? '已静音 · '
              : clip.audioDetached
                ? '原声已分离 · '
                : clip.detachedFrom && !clip.stem
                  ? '分离音频 · '
                  : ''}
          {unit || name}
        </span>
        {audio && !unit && !clip.disabled && !clip.audioMuted && (
          <span className="clip-title-volume">{displayedVolume.toFixed(1)} dB</span>
        )}
      </span>
      {audio && (
        <span
          className="clip-gain"
          style={{ top: line + '%' }}
          role="slider"
          tabIndex={tabIndex}
          aria-label={name + ' · 片段音量'}
          aria-orientation="vertical"
          aria-disabled={locked}
          aria-valuemin={-60}
          aria-valuemax={12}
          aria-valuenow={volume}
          aria-valuetext={volume + ' dB'}
          title={`上下拖动调整片段音量 · ${volume} dB`}
          onKeyDown={(event) => change(event, 'volume')}
          onPointerDown={(event) => down(event, clip.id, 'volume')}
        />
      )}
      {(['head', 'tail'] as const).map((side) => {
        const first = side === 'head';
        const edge = first && overlap && !separate;
        const mode = first
          ? edge
            ? 'transition'
            : separate
              ? 'audioIn'
              : 'fade_in'
          : separate
            ? 'audioOut'
            : 'fade_out';
        const value = first ? head : tail;
        const label = edge ? transition + '时长' : (separate ? '声音' : '') + (first ? '淡入' : '淡出');
        const position = edge ? 0 : first ? headWidth : tailWidth;
        return (
          <span
            key={side}
            role="slider"
            className={`clip-fade-handle ${side}`}
            tabIndex={tabIndex}
            style={{ [first ? 'left' : 'right']: 'clamp(7px, ' + position + 'px, 100% - 9px)' }}
            aria-disabled={locked}
            aria-label={name + ' · ' + label}
            aria-valuenow={value}
            aria-valuemin={0}
            aria-valuemax={clip.duration - (first ? tail : head)}
            aria-valuetext={value + ' 帧'}
            title={`${label} · ${value} 帧`}
            onKeyDown={(event) => change(event, mode)}
            onPointerDown={(event) => down(event, clip.id, mode)}
          />
        );
      })}
    </div>
  );
}
