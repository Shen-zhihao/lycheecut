// 声音默认沿用片段淡变，可独立设定帧数、曲线、频段增益和人声处理。
import type { Timeline } from '@/domain/timeline';
import { Switch } from '@/components/ui';
import { Choice, Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import {
  EffectSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { curveOptions } from '@/pages/smartEdit/components/MultitrackProperties/data/curves';

export function AudioEffects({
  editor,
  audioOnly,
  timeline,
}: {
  editor: EffectEditor;
  audioOnly: boolean;
  timeline: Timeline;
}) {
  const { clip, change, disabled } = editor;
  const effects = clip.effects ?? {};
  const independent = effects.audioIn !== undefined || effects.audioOut !== undefined;
  const audioIn = effects.audioIn ?? clip.fade_in;
  const end = clip.start + clip.duration;
  const next = timeline.clips.find(
    (item) => item.track === clip.track && item.start > clip.start && item.start < end
  );
  const audioOut = effects.audioOut ?? Math.max(clip.fade_out, next ? end - next.start : 0);
  return (
    <>
      <EffectSection editor={editor} group="audioFade" expanded={audioOnly}>
        <Switch
          label="独立声音淡变"
          value={independent}
          disabled={disabled}
          onChange={(enabled) =>
            change(enabled ? { audioIn, audioOut } : { audioIn: undefined, audioOut: undefined })
          }
        />
        {independent ? (
          <>
            <Parameter
              label="声音淡入"
              min={0}
              max={Math.max(0, clip.duration - audioOut)}
              value={audioIn}
              unit="帧"
              change={(audioIn) => change({ audioIn })}
            />
            <Parameter
              label="声音淡出"
              min={0}
              max={Math.max(0, clip.duration - audioIn)}
              value={audioOut}
              unit="帧"
              change={(audioOut) => change({ audioOut })}
            />
          </>
        ) : (
          <p className="clip-note">
            跟随{audioOnly ? '片段' : '画面'}淡变与转场，淡入 {audioIn} 帧，淡出 {audioOut} 帧。
          </p>
        )}
        <Choice
          label="声音曲线"
          value={effects.audioCurve ?? 'linear'}
          disabled={disabled}
          options={curveOptions}
          change={(audioCurve) => change({ audioCurve })}
        />
      </EffectSection>
      <EffectSection editor={editor} group="equalizer">
        {(
          [
            ['bass', '低频'],
            ['mid', '中频'],
            ['treble', '高频'],
          ] as const
        ).map(([key, label]) => (
          <Parameter
            key={key}
            label={label}
            value={effects[key] ?? 0}
            min={-12}
            max={12}
            unit="dB"
            change={(value) => change({ [key]: value })}
          />
        ))}
      </EffectSection>
      <EffectSection editor={editor} group="voice">
        <Switch
          label="对白增强"
          value={!!effects.voice}
          disabled={disabled}
          onChange={(voice) => change({ voice })}
        />
        <Parameter
          label="降噪"
          min={0}
          max={100}
          unit="%"
          value={effects.denoise ?? 0}
          change={(denoise) => change({ denoise })}
        />
        <Parameter
          label="配乐压低"
          min={0}
          max={24}
          unit="dB"
          value={effects.duck ?? 0}
          change={(duck) => change({ duck })}
        />
        <p className="clip-note">在配乐片段上设置遇到对白时的衰减量，0 dB 关闭。</p>
      </EffectSection>
    </>
  );
}
