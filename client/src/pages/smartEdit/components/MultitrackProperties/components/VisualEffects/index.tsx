// 画面构图、运动、调色与合成效果，均使用片段效果契约的原始单位。
import { Button, Switch } from '@/components/ui';
import {
  EffectSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { Choice, Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import { FocusPad } from '@/pages/smartEdit/components/MultitrackProperties/components/FocusPad';
import ColorGrade from '@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade';
import { LutImport } from '@/pages/smartEdit/components/MultitrackProperties/components/LutImport';
import ChromaColor from '@/pages/smartEdit/components/MultitrackProperties/components/VisualEffects/components/ChromaColor';
import {
  alphaOptions,
  blendOptions,
  greenScreen,
} from '@/pages/smartEdit/components/MultitrackProperties/components/VisualEffects/data/compositing';
import './style.css';

export function VisualEffects({ editor }: { editor: EffectEditor }) {
  const { clip, change, disabled } = editor;
  const effects = clip.effects ?? {};
  const {
    x = 0,
    y = 0,
    motion = 'still',
    motionOffset = 0,
    motionLength = clip.duration,
    mask = 'none',
  } = effects;
  return (
    <>
      <EffectSection editor={editor} group="transform">
        <Choice
          label="适配"
          value={effects.fit ?? 'contain'}
          disabled={disabled}
          options={[
            ['contain', '完整显示'],
            ['cover', '填满画幅'],
          ]}
          change={(fit) => change({ fit })}
        />
        <Parameter
          label="缩放"
          value={effects.scale ?? 100}
          min={10}
          max={300}
          unit="%"
          change={(scale) => change({ scale })}
        />
        <Parameter
          label="不透明度"
          value={effects.opacity ?? 100}
          min={0}
          max={100}
          unit="%"
          change={(opacity) => change({ opacity })}
        />
        <Choice
          label="镜头运动"
          value={motion}
          disabled={disabled}
          options={[
            ['still', '静止'],
            ['in', '推近'],
            ['out', '拉远'],
            ['pulse', '推近后拉回'],
          ]}
          change={(motion) =>
            change(motion !== 'still' && (effects.scale ?? 100) === 100 ? { motion, scale: 112 } : { motion })
          }
        />
        <FocusPad x={x} y={y} disabled={disabled} change={change} />
        <Parameter label="水平位置" value={x} min={-100} max={100} unit="%" change={(x) => change({ x })} />
        <Parameter label="垂直位置" value={y} min={-100} max={100} unit="%" change={(y) => change({ y })} />
        {motion !== 'still' && (
          <>
            {(effects.scale ?? 100) <= 100 && (
              <p className="clip-warning">请将缩放调到 100% 以上以显示运动。</p>
            )}
            <Parameter
              label="运动长度"
              value={motionLength}
              min={1}
              max={Math.max(clip.duration, motionLength, motionOffset + 1)}
              unit="帧"
              change={(motionLength) => change({ motionLength })}
            />
            <Parameter
              label="起始偏移"
              value={motionOffset}
              min={0}
              max={Math.max(motionLength - 1, motionOffset)}
              unit="帧"
              change={(motionOffset) => change({ motionOffset })}
            />
            <div className="clip-actions">
              <Button
                size="sm"
                onClick={() => change({ motionLength: undefined, motionOffset: undefined })}
                disabled={effects.motionLength === undefined && effects.motionOffset === undefined}
              >
                按整段运动
              </Button>
            </div>
            <p className="clip-note">
              {motionOffset >= motionLength - 1 ? '当前偏移已到运动末帧。' : '分割后沿用原镜头的运动进度。'}
              按整段运动会从头开始。
            </p>
          </>
        )}
      </EffectSection>
      <EffectSection editor={editor} group="grade">
        <Choice
          label="风格"
          value={effects.look ?? 'neutral'}
          disabled={disabled}
          options={[
            ['neutral', '原色'],
            ['cinema', '电影'],
            ['warm', '暖调'],
            ['cool', '冷调'],
            ['mono', '黑白'],
            ['custom', '自定义'],
          ]}
          change={(look) => change({ look })}
        />
        <Parameter
          label="强度"
          value={effects.intensity ?? 100}
          min={0}
          max={100}
          unit="%"
          change={(intensity) => change({ intensity })}
        />
        <LutImport editor={editor} />
        <Parameter
          label="曝光"
          value={effects.exposure ?? 0}
          min={-2}
          max={2}
          step={0.05}
          unit="EV"
          change={(exposure) => change({ exposure })}
        />
        {(
          [
            ['contrast', '对比度'],
            ['saturation', '饱和度'],
            ['temperature', '色温'],
            ['tint', '色调'],
          ] as const
        ).map(([key, label]) => (
          <Parameter
            key={key}
            label={label}
            value={effects[key] ?? 0}
            min={-100}
            max={100}
            change={(value) => change({ [key]: value })}
          />
        ))}
        <ColorGrade editor={editor} />
      </EffectSection>
      <EffectSection editor={editor} group="texture">
        <div className="clip-compositing">
          <Choice
            label="混合模式"
            value={effects.blend ?? 'normal'}
            disabled={disabled}
            options={blendOptions}
            change={(blend) => change({ blend })}
          />
          <Choice
            label="Alpha 输入"
            value={effects.alphaMode ?? 'straight'}
            disabled={disabled}
            options={alphaOptions}
            change={(alphaMode) => change({ alphaMode })}
          />
        </div>
        {effects.alphaMode === 'opaque' && (
          <p className="clip-note">仅忽略素材自带的透明度，抠像和蒙版仍然生效。</p>
        )}
        <Parameter
          label="颗粒"
          value={effects.grain ?? 0}
          min={0}
          max={100}
          unit="%"
          change={(grain) => change({ grain })}
        />
      </EffectSection>
      <EffectSection editor={editor} group="mask">
        <Choice
          label="遮罩"
          value={mask}
          disabled={disabled}
          options={[
            ['none', '无'],
            ['round', '圆角矩形'],
            ['circle', '圆形'],
          ]}
          change={(mask) => change({ mask })}
        />
        <Parameter
          label="羽化"
          value={effects.feather ?? 0}
          min={0}
          max={100}
          unit="%"
          disabled={mask === 'none'}
          change={(feather) => change({ feather })}
        />
        <Parameter
          label="投影"
          value={effects.shadow ?? 0}
          min={0}
          max={100}
          unit="%"
          change={(shadow) => change({ shadow })}
        />
      </EffectSection>
      <EffectSection editor={editor} group="chroma">
        <Switch
          label="启用色度抠像"
          value={!!effects.chroma}
          disabled={disabled}
          onChange={(enabled) => change({ chroma: enabled ? greenScreen : undefined })}
        />
        {effects.chroma && (
          <>
            <ChromaColor
              clipId={clip.id}
              value={effects.chroma}
              disabled={disabled}
              change={(chroma) => change({ chroma })}
            />
            <Switch
              label="反转抠像"
              value={effects.invertKey ?? false}
              disabled={disabled}
              onChange={(invertKey) => change({ invertKey })}
            />
            <Parameter
              label="相似度"
              value={effects.similarity ?? 25}
              min={1}
              max={100}
              unit="%"
              disabled={disabled}
              change={(similarity) => change({ similarity })}
            />
            <Parameter
              label="边缘柔化"
              value={effects.chromaSoftness ?? 4}
              min={0}
              max={100}
              unit="%"
              disabled={disabled}
              change={(chromaSoftness) => change({ chromaSoftness })}
            />
            <Parameter
              label="溢色抑制"
              value={effects.spillSuppression ?? 0}
              min={0}
              max={100}
              unit="%"
              disabled={disabled}
              change={(spillSuppression) => change({ spillSuppression })}
            />
          </>
        )}
      </EffectSection>
    </>
  );
}
