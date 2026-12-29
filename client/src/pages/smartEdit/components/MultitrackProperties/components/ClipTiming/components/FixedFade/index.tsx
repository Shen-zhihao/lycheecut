// 一次设置当前画面片段两端的淡变，不移动片段和独立声音包络。
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui';
import type { TimelineClip } from '@/domain/timeline';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { fixedFade } from '@/pages/smartEdit/lib/transitionPresets';
import './style.css';

type FixedFadeProps = {
  app: EditorController;
  editing: MultitrackEditing;
  clip: TimelineClip;
  disabled: boolean;
};

export function FixedFade({ app, editing, clip, disabled }: FixedFadeProps) {
  const [seconds, setSeconds] = useState(0.5);
  const values = useMemo(() => {
    try {
      return fixedFade({ timeline: editing.t, assets: app.assets, timeMap: app.timeMap }, clip, seconds);
    } catch (reason) {
      return reason instanceof Error ? reason.message : '请检查淡变范围。';
    }
  }, [editing.t, app.assets, app.timeMap, clip, seconds]);
  return (
    <details className="transition-fade">
      <summary>定长淡入淡出</summary>
      <div className="clip-actions">
        {[0.25, 0.5, 1].map((value) => (
          <Button
            key={value}
            size="sm"
            aria-pressed={seconds === value}
            variant={seconds === value ? 'primary' : 'secondary'}
            onClick={() => setSeconds(value)}
          >
            {value} 秒
          </Button>
        ))}
      </div>
      {typeof values !== 'string' ? (
        <>
          <p className="clip-note">
            本段淡入 {values.fade_in} 帧，淡出 {values.fade_out} 帧。独立声音淡变保持不变。
          </p>
          <Button
            size="sm"
            disabled={disabled || (clip.fade_in === values.fade_in && clip.fade_out === values.fade_out)}
            onClick={() => {
              if (!disabled) editing.patch(clip.id, values);
            }}
          >
            应用首尾淡变
          </Button>
        </>
      ) : (
        <p className="clip-warning" role="status">
          {values}
        </p>
      )}
    </details>
  );
}
