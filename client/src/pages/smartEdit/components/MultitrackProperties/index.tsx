// 多轨剪辑的片段检查器，负责工程画幅、片段时码及按组编辑和复制效果。
import { useState, useLayoutEffect } from 'react';
import MotionAnalysis, { type MotionResult } from '@/pages/smartEdit/components/MotionAnalysis';
import MotionBinding from '@/pages/smartEdit/components/MotionBinding';
import AutoReframe, { type ReframeCopy } from '@/pages/smartEdit/components/AutoReframe';
import SubjectCutout from '@/pages/smartEdit/components/SubjectCutout';
import RegionMaskEditor from '@/pages/smartEdit/components/MultitrackProperties/components/RegionMaskEditor';
import { OptionSelect, Button, Icon, IconButton, Switch } from '@/components/ui';
import { BusyButton } from '@/components/Loading';
import { TimeInput } from '@/components/TemplateItemProperties';
import { timelineLimits, type TimelineFps } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import { invoke, isDesktop, type LocalAsset } from '@/native';
import { relinkLibraryAsset } from '@/lib/editorMedia';
import {
  InspectorSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import { AudioEffects } from '@/pages/smartEdit/components/MultitrackProperties/components/AudioEffects';
import { VisualEffects } from '@/pages/smartEdit/components/MultitrackProperties/components/VisualEffects';
import { PlaybackEffects } from '@/pages/smartEdit/components/MultitrackProperties/components/PlaybackEffects';
import SelectionSummary from '@/pages/smartEdit/components/MultitrackProperties/components/SelectionSummary';
import KeyframeEditor, {
  type KeyframePreset,
} from '@/pages/smartEdit/components/MultitrackProperties/components/KeyframeEditor';
import {
  BatchTransitionPresets,
  ClipTiming,
} from '@/pages/smartEdit/components/MultitrackProperties/components/ClipTiming';
import {
  clipTiming,
  type TransitionMode,
} from '@/pages/smartEdit/components/MultitrackProperties/lib/clipTiming';
import {
  effectGroups,
  mergeEffects,
  type EffectCopy,
} from '@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups';
import './style.css';

type MultitrackPropertiesProps = {
  app: EditorController;
  editing: MultitrackEditing;
  onReframeCopy?: ReframeCopy;
  onSplit?: () => void;
  locked: boolean;
};

const frameRates = [24, 25, 30, 50, 60] as const satisfies readonly TimelineFps[];
const formats = [
  [1920, 1080, '横屏 16:9'],
  [1080, 1920, '竖屏 9:16'],
  [1080, 1440, '竖屏 3:4'],
  [1440, 1080, '横屏 4:3'],
  [1080, 1080, '方形 1:1'],
  [3840, 2160, '4K 横屏 16:9'],
] as const;

export function MultitrackProperties({
  app,
  editing,
  onSplit,
  locked,
  onReframeCopy,
}: MultitrackPropertiesProps) {
  const { clip, t, patch } = editing;
  const [copied, copy] = useState<EffectCopy>();
  const [motion, setMotion] = useState<MotionResult>();
  useLayoutEffect(
    () => setMotion(undefined),
    [app.editorRevision, app.timelineBook.activeId, app.editorProject.generation, editing.clip?.id]
  );
  const [keyframePreset, setKeyframePreset] = useState<KeyframePreset>();
  // 同一片段重新选中后按原先选择的方式恢复。该选择只属于本次检查器会话。
  const [modes, setModes] = useState<Record<string, TransitionMode>>({});
  const selection = clip
    ? JSON.stringify([app.editorProject.generation, app.timelineBook.activeId, clip.id, clip.asset])
    : '';
  const track = t.tracks.find((item) => item.id === clip?.track);
  const readOnly = locked || (!!clip && (!track || !!track.locked));
  const hasContent =
    t.clips.length > 0 || Boolean(t.adjustments?.length || t.graphics?.length || t.nested?.length);
  const asset = clip && app.assets[clip.asset];
  const audioOnly = track?.kind === 'audio';
  const image = asset?.kind === 'image';
  const editor: EffectEditor | undefined = clip && {
    clip,
    disabled: readOnly || !!clip.effects?.disabled,
    copied,
    copy,
    change: (changes) => {
      if (!readOnly && !clip.effects?.disabled)
        patch(clip.id, { effects: mergeEffects(clip.effects, changes) });
    },
  };
  const timing = clip && clipTiming(clip, app.timeMap, asset, app.timeline?.fps);

  return (
    <fieldset className="clip-inspector" disabled={readOnly} aria-label="片段属性">
      <div className="clip-choice clip-format">
        <span>工程画幅</span>
        <OptionSelect
          aria-label="工程画幅"
          disabled={readOnly}
          value={`${t.width}x${t.height}`}
          onChange={(value) => {
            const format = formats.find(([width, height]) => `${width}x${height}` === value);
            if (!readOnly && format) app.setTimeline({ ...t, width: format[0], height: format[1] });
          }}
        >
          {!formats.some(([width, height]) => t.width === width && t.height === height) && (
            <option value={t.width + 'x' + t.height}>
              {t.width} × {t.height}
            </option>
          )}
          {formats.map(([width, height, label]) => (
            <option key={label} value={`${width}x${height}`}>
              {label}
            </option>
          ))}
        </OptionSelect>
      </div>
      <div className="clip-choice">
        <span>工程帧率</span>
        <OptionSelect
          aria-label="工程帧率"
          disabled={readOnly || hasContent}
          value={String(t.fps)}
          onChange={(value) => {
            const fps = frameRates.find((rate) => String(rate) === value);
            if (!readOnly && !hasContent && fps && fps !== t.fps) app.setTimeline({ ...t, fps });
          }}
        >
          {frameRates.map((rate) => (
            <option key={rate} value={String(rate)}>
              {rate} fps
            </option>
          ))}
        </OptionSelect>
      </div>
      {hasContent && (
        <p className="clip-note">为保持片段时码，工程帧率仅可在空时间线中修改。导出时可另选帧率。</p>
      )}
      {editing.selectedIds.length > 1 ? (
        <>
          <SelectionSummary app={app} editing={editing} locked={readOnly} />
          <BatchTransitionPresets app={app} editing={editing} locked={readOnly} />
        </>
      ) : clip && editor && timing ? (
        <div key={selection} className="clip-selection">
          <div className="clip-summary">
            <Icon name={audioOnly ? 'volume' : image ? 'layers' : 'film'} size={17} />
            <div>
              <h2 title={asset?.name}>{asset?.name || '缺失素材'}</h2>
              <span>
                {track?.name} · {clip.duration} 帧
              </span>
            </div>
            <Switch
              label="效果"
              disabled={readOnly}
              value={!clip.effects?.disabled}
              onChange={(enabled) => {
                if (!readOnly)
                  patch(clip.id, {
                    effects: mergeEffects(clip.effects, { disabled: enabled ? undefined : true }),
                  });
              }}
            />
          </div>
          {(!asset?.path || asset.missing) && (
            <p className="clip-warning" role="status">
              请重新关联素材
            </p>
          )}
          {readOnly && (
            <p className="clip-note" role="status">
              {track?.locked ? '轨道已锁定' : '当前工程暂不可编辑'}
            </p>
          )}
          {clip.effects?.disabled && <p className="clip-note">效果已停用，重新开启可沿用当前参数。</p>}
          <span className="ui-sr-only" role="status">
            {copied && '已复制' + effectGroups[copied.group].label}
          </span>
          <InspectorSection title="片段属性" expanded>
            <div className="clip-choice">
              <span>轨道</span>
              <OptionSelect
                aria-label="轨道"
                disabled={readOnly}
                value={clip.track}
                onChange={(value) => {
                  if (
                    !readOnly &&
                    t.tracks.some((item) => item.id === value && item.kind === track?.kind && !item.locked)
                  )
                    patch(clip.id, { track: value });
                }}
              >
                {t.tracks
                  .filter((item) => item.kind === track?.kind)
                  .map((item) => (
                    <option key={item.id} value={item.id} disabled={item.locked}>
                      {item.name}
                      {item.locked ? ' · 已锁定' : ''}
                    </option>
                  ))}
              </OptionSelect>
            </div>
            <div className="clip-time-grid">
              {(
                [
                  ['start', '时间轴位置'],
                  ['in', '素材起点'],
                  ['duration', '播放时长'],
                ] as const
              ).map(([key, label]) => (
                <TimeInput
                  key={key}
                  label={label}
                  value={timing.values[key]}
                  fps={t.fps}
                  disabled={readOnly}
                  change={(seconds) => {
                    if (!readOnly) patch(clip.id, timing.change(key, seconds));
                  }}
                />
              ))}
            </div>
            {!image && !clip.audioDetached && (
              <Parameter
                label="音量"
                value={clip.volume_db}
                min={-60}
                max={12}
                unit="dB"
                disabled={readOnly}
                change={(volume_db) => {
                  if (!readOnly) patch(clip.id, { volume_db });
                }}
              />
            )}
            <div className="clip-actions">
              <Button size="sm" icon={<Icon name="cut" />} disabled={readOnly || !onSplit} onClick={onSplit}>
                在播放头分割
              </Button>
              <BusyButton
                className="button secondary small"
                disabled={readOnly || !isDesktop}
                onClick={() =>
                  app.run(async () => {
                    const replacement = await app.withLocalFiles(() =>
                      invoke<LocalAsset | null>('choose_media', { slot: clip.asset })
                    );
                    if (!replacement) return;
                    if (
                      replacement.kind !== 'image' &&
                      (replacement.duration ?? 0) > timelineLimits.assetSeconds
                    )
                      throw Error('单个素材不能超过 60 分钟。');
                    const uses = t.clips.filter((item) => item.asset === clip.asset);
                    const detached = uses.some((item) => item.detachedFrom || item.audioDetached);
                    if (detached && (replacement.kind !== 'video' || !replacement.has_audio))
                      throw Error('已分离原声的素材需要重新关联有声视频。');
                    if (!detached && (replacement.kind === 'audio') !== audioOnly)
                      throw Error('替换素材须匹配轨道类型');
                    if (
                      replacement.kind !== 'image' &&
                      (!replacement.duration ||
                        uses.some(
                          (item) =>
                            item.in + (item.sourceDuration ?? item.duration) >
                            Math.floor((replacement.duration ?? 0) * t.fps + 0.01)
                        ))
                    )
                      throw Error('素材时长不足，无法覆盖工程中的全部引用。');
                    app.setAssets(
                      relinkLibraryAsset(app.assets, clip.asset, replacement, t, app.timelineBook)
                    );
                  })
                }
              >
                重新关联素材
              </BusyButton>
              <IconButton
                size="sm"
                variant="ghost"
                label={
                  editing.linkedSelection
                    ? '请先选中画面再移除'
                    : editing.selectedIds.length > 1
                      ? '请从多选菜单移除'
                      : !audioOnly && asset?.has_audio && !clip.audioDetached
                        ? '移除画面和原声'
                        : '移除片段'
                }
                disabled={editing.linkedSelection || editing.selectedIds.length > 1}
                icon={<Icon name="trash" />}
                onClick={() => {
                  if (readOnly) return;
                  editing.remove(clip.id);
                }}
              />
            </div>
          </InspectorSection>
          <ClipTiming
            mode={modes[selection] ?? 'extend'}
            setMode={(mode) => setModes((previous) => ({ ...previous, [selection]: mode }))}
            timing={timing}
            editor={editor}
            app={app}
            editing={editing}
            locked={readOnly}
            audioOnly={audioOnly}
          />
          <KeyframeEditor
            preset={keyframePreset}
            onCopyPreset={setKeyframePreset}
            fps={t.fps}
            editor={editor}
            frame={editing.frame}
            audioOnly={audioOnly || editing.linkedSelection}
            hasAudio={!image && !clip.audioDetached && asset?.has_audio !== false}
          />
          {!audioOnly && (
            <>
              <AutoReframe app={app} editor={editor} onCopy={onReframeCopy} />
              <VisualEffects editor={editor} />
              <RegionMaskEditor editor={editor} frame={editing.frame} fps={t.fps} />
              {!image && (
                <MotionAnalysis
                  app={app}
                  clip={clip}
                  frame={editing.frame}
                  locked={editor.disabled}
                  onResult={setMotion}
                />
              )}
              {!image && (
                <SubjectCutout app={app} editor={editor} frame={editing.frame} onResult={setMotion} />
              )}
              {motion && motion.clipId === clip.id && (
                <MotionBinding
                  app={app}
                  result={motion}
                  locked={editor.disabled}
                  onClose={() => setMotion(undefined)}
                />
              )}
            </>
          )}
          {!image && (
            <>
              <PlaybackEffects
                app={app}
                editing={editing}
                editor={editor}
                frame={editing.frame}
                audioOnly={audioOnly}
              />
              {!clip.audioDetached && <AudioEffects editor={editor} audioOnly={audioOnly} timeline={t} />}
            </>
          )}
        </div>
      ) : (
        <p className="clip-empty">在时间轴中选择片段，拖动两侧边缘裁剪。</p>
      )}
      {editing.error && (
        <p className="notice err" role="status">
          {editing.error}
        </p>
      )}
      <p className="clip-note">
        多轨修改停止后自动更新预览。模板动画在模板模式编辑，导出的模板视频可导入轨道。
      </p>
    </fieldset>
  );
}
