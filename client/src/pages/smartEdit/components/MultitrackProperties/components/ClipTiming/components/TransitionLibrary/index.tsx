// 转场样式和收藏仅更新预选值，实际接点由上层统一确认。
import { useState } from 'react';
import { Button, Icon } from '@/components/ui';
import type { FadeCurve } from '@/domain/timeline';
import { TransitionPreview } from '@/pages/smartEdit/components/MultitrackProperties/components/ClipTiming/components/TransitionPreview';
import {
  readFavorites,
  transitionPresets,
  updateFavorite,
  type TransitionPreset,
} from '@/pages/smartEdit/lib/transitionPresets';
import './style.css';

type LibraryProps = {
  preset: TransitionPreset;
  frames: number;
  seconds: number;
  curve: FadeCurve;
  minimum: number;
  maximum: number;
  choose: (preset: TransitionPreset, frames?: number) => void;
};

function localFavorites() {
  try {
    return { entries: readFavorites(localStorage), error: '' };
  } catch {
    return {
      entries: {} as ReturnType<typeof readFavorites>,
      error: '无法读取本机收藏，仍可预览和应用转场。',
    };
  }
}

export function TransitionLibrary({
  preset,
  frames,
  seconds,
  curve,
  minimum,
  maximum,
  choose,
}: LibraryProps) {
  const [favorites, setFavorites] = useState(localFavorites);
  const stored = favorites.entries[preset];
  const matching = stored === frames;
  const name = matching ? '取消收藏' : stored ? '更新收藏时长' : '收藏当前预设';
  const previewCurve =
    preset === 'smoothDissolve' ? 'smooth' : preset === 'dissolve' && curve === 'smooth' ? 'linear' : curve;
  return (
    <div className="transition-library">
      <div className="transition-options" role="group" aria-label="转场样式">
        {transitionPresets.map(([id, label]) => (
          <Button
            key={id}
            size="sm"
            variant="secondary"
            aria-pressed={preset === id}
            onClick={() => choose(id)}
            icon={preset === id ? <Icon name="check" size={14} /> : undefined}
          >
            {label}
          </Button>
        ))}
      </div>
      <TransitionPreview
        key={[preset, seconds, previewCurve].join(':')}
        preset={preset}
        seconds={seconds}
        curve={previewCurve}
      />
      <div className="transition-favorites">
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="bookmark" size={14} />}
          onClick={(event) => {
            const invalid = event.currentTarget
              .closest('fieldset')
              ?.querySelector<HTMLInputElement>('input:invalid');
            if (invalid) return invalid.reportValidity();
            try {
              updateFavorite(localStorage, preset, matching ? undefined : frames);
              setFavorites(localFavorites());
            } catch {
              setFavorites({
                ...favorites,
                error: frames > 108000 ? '收藏时长最多为 108000 帧。' : '无法更新收藏，请检查本机存储。',
              });
            }
          }}
        >
          {name}
        </Button>
        {transitionPresets.map(([id, label]) => {
          const saved = favorites.entries[id];
          if (!saved) return null;
          const unavailable = saved > maximum || saved < minimum;
          return (
            <Button
              key={id}
              size="sm"
              variant="secondary"
              disabled={unavailable}
              onClick={() => choose(id, saved)}
            >
              {label} · {saved} 帧{unavailable && '（超出余量）'}
            </Button>
          );
        })}
      </div>
      {favorites.error && (
        <p className="clip-warning" role="status">
          {favorites.error}
        </p>
      )}
      {(preset === 'smoothDissolve' || (preset === 'dissolve' && curve === 'smooth')) && (
        <p className="clip-note">
          将使用{preset === 'smoothDissolve' ? '平滑' : '线性'}画面曲线，片尾淡出也会使用此曲线。
        </p>
      )}
    </div>
  );
}
