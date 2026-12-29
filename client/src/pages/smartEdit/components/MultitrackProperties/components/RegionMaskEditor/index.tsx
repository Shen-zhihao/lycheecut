// 将工程播放头转换为片内源帧，编辑钢笔蒙版与局部调整，保留原有遮罩。
import { useLayoutEffect, useMemo, useState } from 'react';
import { Button, Icon, IconButton, Selector, Switch } from '@/components/ui';
import { sampleMask, type RegionMask } from '@/domain/timeline';
import {
  InspectorSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { Choice, Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import MaskPath from '@/pages/smartEdit/components/MultitrackProperties/components/RegionMaskEditor/components/MaskPath';
import './style.css';

interface RegionMaskEditorProps {
  editor: EffectEditor;
  frame: number;
  fps: number;
}

export default function RegionMaskEditor({ editor, frame, fps }: RegionMaskEditorProps) {
  const { clip, change } = editor;
  const mask = clip.effects?.regionMask;
  const disabled = editor.disabled || !!clip.disabled || !!clip.effects?.disabled;
  const [selection, setSelection] = useState<number>();
  useLayoutEffect(() => setSelection(undefined), [clip.id, clip.start, frame]);
  const keys = mask?.keyframes ?? [];
  const selected = keys.find((key) => key.frame === selection);
  const at = selected?.frame ?? frame - clip.start;
  const active = keys.find((key) => key.frame === at);
  const inside = Number.isSafeInteger(at) && at >= 0 && at < clip.duration;
  const full = keys.length >= 32 && !active;
  const points = useMemo(() => mask && sampleMask(mask, at), [mask, at]);

  function save(patch: Partial<RegionMask>) {
    if (!disabled && mask) change({ regionMask: { ...mask, ...patch } });
  }

  function writeKey(path: RegionMask['points']) {
    if (!inside || full) return;
    const keyframes = active
      ? keys.map((key) => (key === active ? { frame: at, points: path } : key))
      : [...keys, { frame: at, points: path }].sort((left, right) => left.frame - right.frame);
    save({ keyframes });
  }

  return (
    <InspectorSection
      title="钢笔蒙版"
      marked={!!mask}
      actions={
        mask && (
          <IconButton
            label="移除蒙版"
            icon={<Icon name="trash" />}
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              setSelection(undefined);
              change({ regionMask: undefined });
            }}
          />
        )
      }
    >
      {mask && points ? (
        <fieldset disabled={disabled} data-editor-shortcuts="off">
          <Choice
            label="作用方式"
            value={mask.mode}
            options={[
              ['blur', '局部模糊'],
              ['grade', '局部调色'],
              ['cutout', '保留选区'],
            ]}
            disabled={disabled}
            change={(mode) => save({ mode })}
          />
          <MaskPath
            key={clip.id + ':' + at}
            points={points}
            inverted={mask.inverted}
            feather={mask.feather}
            disabled={disabled || (!!keys.length && (!inside || full))}
            animated={!!keys.length}
            reshape={(path) => (keys.length ? writeKey(path) : save({ points: path }))}
            editVertices={(edit) =>
              save({
                points: edit(mask.points),
                keyframes: mask.keyframes?.map((key) => ({ frame: key.frame, points: edit(key.points) })),
              })
            }
          />
          <div className="region-mask-time">
            <span>{inside ? `片内第 ${at} 帧 · ${(at / fps).toFixed(2)} 秒` : '播放头在片段外'}</span>
            <span>{keys.length} / 32 关键帧</span>
          </div>
          {!!keys.length && (
            <Selector
              label="编辑蒙版帧"
              hideLabel
              size="sm"
              value={selected ? String(at) : 'playhead'}
              disabled={disabled}
              options={[
                { value: 'playhead', label: '跟随播放头' },
                ...keys.map((key) => ({
                  value: String(key.frame),
                  label: `关键帧 · 片内第 ${key.frame} 帧`,
                })),
              ]}
              onChange={(value) => {
                const key = keys.find((item) => String(item.frame) === value);
                setSelection(key?.frame);
              }}
            />
          )}
          <div className="clip-actions">
            <Button
              size="sm"
              disabled={disabled || !inside || full || !!active}
              onClick={() => writeKey(points)}
            >
              添加关键帧
            </Button>
            <Button
              size="sm"
              disabled={disabled || !active}
              onClick={() => {
                setSelection(undefined);
                save(
                  keys.length === 1
                    ? { points, keyframes: undefined }
                    : { keyframes: keys.filter((key) => key !== active) }
                );
              }}
            >
              删除关键帧
            </Button>
          </div>
          <p className="clip-note">
            {!inside
              ? '当前帧在片段外，请移入片段后打点。'
              : full
                ? '已达 32 个关键帧，请选中已有帧调整。'
                : keys.length
                  ? '顶点在关键帧间线性移动。调整中间帧会自动打点。'
                  : '添加首个关键帧后，可在不同时间调整路径。'}
          </p>
          <Switch
            label="反选蒙版"
            value={mask.inverted}
            disabled={disabled}
            onChange={(inverted) => save({ inverted })}
          />
          <Parameter
            label="蒙版羽化"
            value={mask.feather}
            min={0}
            max={100}
            unit="%"
            change={(feather) => save({ feather })}
          />
          {mask.mode === 'blur' && (
            <Parameter
              label="模糊强度"
              value={mask.blur ?? 16}
              min={0}
              max={100}
              change={(blur) => save({ blur })}
            />
          )}
          {mask.mode === 'grade' && (
            <>
              <Parameter
                label="局部曝光"
                value={mask.exposure ?? 0}
                min={-2}
                max={2}
                step={0.05}
                unit="EV"
                change={(exposure) => save({ exposure })}
              />
              <Parameter
                label="局部饱和度"
                value={mask.saturation ?? 0}
                min={-100}
                max={100}
                change={(saturation) => save({ saturation })}
              />
            </>
          )}
        </fieldset>
      ) : (
        <Button
          size="sm"
          disabled={disabled}
          onClick={() =>
            change({
              regionMask: {
                points: [
                  { x: 20, y: 20 },
                  { x: 80, y: 20 },
                  { x: 80, y: 80 },
                  { x: 20, y: 80 },
                ],
                mode: 'blur',
                blur: 16,
                feather: 12,
                inverted: false,
              },
            })
          }
        >
          添加蒙版
        </Button>
      )}
    </InspectorSection>
  );
}
