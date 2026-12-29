// 仅用两幅示意画面预览入场曲线，不读取工程素材、不触发工程预览。
import { useEffect, useState } from 'react';
import { Icon, IconButton, Input } from '@/components/ui';
import type { FadeCurve } from '@/domain/timeline';
import type { TransitionPreset } from '@/pages/smartEdit/lib/transitionPresets';
import './style.css';

type PreviewProps = { preset: TransitionPreset; seconds: number; curve: FadeCurve };

export function TransitionPreview({ preset, seconds, curve }: PreviewProps) {
  const [progress, setProgress] = useState(0.5);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const start = performance.now();
    let frame = requestAnimationFrame(advance);
    function advance(now: number) {
      const position = Math.max(0, (now - start) / (seconds * 1000));
      setProgress(Math.min(1, position));
      if (position < 1) frame = requestAnimationFrame(advance);
      else setPlaying(false);
    }
    return () => cancelAnimationFrame(frame);
  }, [playing, seconds]);

  const amount =
    curve === 'smooth'
      ? progress ** 2 * (3 - 2 * progress)
      : curve === 'in'
        ? progress ** 2
        : curve === 'out'
          ? 1 - (1 - progress) ** 2
          : progress;
  const black = preset === 'black';
  const wipe = preset === 'wipe';
  return (
    <div className="transition-preview">
      <div className="transition-sample" aria-hidden="true">
        <span style={{ opacity: black ? Math.max(0, 1 - progress * 2) : 1 }}>A</span>
        <span
          style={{
            opacity: black ? Math.max(0, progress * 2 - 1) : wipe ? 1 : amount,
            clipPath: wipe ? 'inset(0 ' + (1 - amount) * 100 + '% 0 0)' : undefined,
          }}
        >
          B
        </span>
      </div>
      <div className="transition-playback">
        <IconButton
          size="sm"
          variant="ghost"
          label={playing ? '暂停预览' : '预览转场'}
          icon={<Icon name={playing ? 'pause' : 'play'} size={14} />}
          onClick={() => {
            if (!playing) setProgress(0);
            setPlaying(!playing);
          }}
        />
        <Input
          aria-label="转场示意进度"
          type="range"
          min={0}
          max={100}
          step={1}
          value={Math.round(progress * 100)}
          onChange={(event) => {
            setPlaying(false);
            setProgress(event.currentTarget.valueAsNumber / 100);
          }}
        />
        <span>示意 · {seconds.toFixed(2)} 秒</span>
      </div>
    </div>
  );
}
