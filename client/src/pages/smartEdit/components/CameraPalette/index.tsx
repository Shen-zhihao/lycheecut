// 快捷检查器跟随所选片段，未选择时定位播放头下的主轨镜头。
import { Button, Icon, IconButton } from '@/components/ui';
import type { ClipEffects } from '@/domain/timeline';
import { frameTime } from '@/hooks/useEditorPlayback';
import QuickSlider from '@/pages/smartEdit/components/CameraPalette/components/QuickSlider';
import ToneWheel from '@/pages/smartEdit/components/CameraPalette/components/ToneWheel';
import { mergeEffects } from '@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { sampleKeyframes } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import './style.css';

interface CameraPaletteProps {
  app: EditorController;
  editing: MultitrackEditing;
  locked: boolean;
  onDetails: () => void;
  onMixer?: (id: string) => void;
}

const moves = [
  ['still', '静止'],
  ['in', '推近'],
  ['pulse', '推拉'],
  ['out', '拉远'],
] as const;
const tones = [
  ['shadows', '阴影'],
  ['midtones', '中间调'],
  ['highlights', '高光'],
] as const;
const grade = [
  ['exposure', '曝光'],
  ['contrast', '对比度'],
  ['saturation', '饱和度'],
  ['temperature', '色温'],
  ['tint', '色调'],
] as const;
const transforms = [
  ['scale', '缩放'],
  ['x', '水平位置'],
  ['y', '垂直位置'],
] as const;

export default function CameraPalette({ app, editing, locked, onDetails, onMixer }: CameraPaletteProps) {
  const { t, frame, selectedIds } = editing;
  const primary = t.tracks.find((row) => row.kind === 'video' && !row.hidden);
  const current =
    editing.clip ??
    t.clips
      .filter(
        (item) => item.track === primary?.id && item.start <= frame && item.start + item.duration > frame
      )
      .sort((left, right) => right.start - left.start)[0];
  const track = t.tracks.find((row) => row.id === current?.track);
  const asset = current && app.assets[current.asset];
  const multiple = selectedIds.length > 1;
  const audio =
    editing.linkedSelection || track?.kind === 'audio' || asset?.kind === 'audio' || !!current?.detachedFrom;
  const offline = !asset || asset.missing || asset.path === '';
  const disabled = locked || multiple || !track || !!track.locked || !!current?.disabled || offline;
  const effects = current?.effects;
  const visualDisabled = disabled || !!effects?.disabled;
  const motion = effects?.motion ?? 'still';
  const scale = effects?.scale ?? 100;
  const keys = effects?.disabled ? undefined : effects?.keyframes;
  const animated = transforms.some(([key]) => keys?.[key]?.length);
  const keyTime = frame - (current?.start ?? 0) + (effects?.keyframeOffset ?? 0);
  const volume = sampleKeyframes(keys?.volume, keyTime, current?.volume_db ?? 0);
  const hasAudio = audio || (asset?.kind === 'video' && asset.has_audio && !current?.audioDetached);
  const title = multiple ? `已选 ${selectedIds.length} 段` : current ? asset?.name || '缺失素材' : '快捷调整';

  function details() {
    if (current && !editing.linkedSelection && !multiple) editing.setSelected(current.id);
    onDetails();
  }

  function adjust(changes: ClipEffects) {
    if (!current || visualDisabled || audio) return;
    editing.patch(current.id, { effects: mergeEffects(effects, changes) });
  }

  return (
    <section className="camera-palette" aria-label="快捷调整">
      <header>
        <Icon
          name={multiple ? 'layers' : audio ? 'volume' : asset?.kind === 'image' ? 'file' : 'film'}
          size={16}
        />
        <strong className="camera-filename" title={title}>
          {title}
        </strong>
        {current && !multiple && (
          <time title={`${track?.name ?? ''} · 时长 ${current.duration} 帧`}>
            {frameTime(current.duration, t.fps).replace(/^00:/, '')}
          </time>
        )}
        <IconButton
          label="打开完整属性"
          variant="bare"
          size="sm"
          onClick={details}
          icon={<Icon name="chevR" size={16} />}
        />
      </header>
      <div
        className="camera-body"
        key={JSON.stringify([
          app.editorProject.generation,
          app.timelineBook.activeId,
          current?.id,
          current?.asset,
          audio,
        ])}
      >
        {multiple ? (
          <p className="camera-note">拖动可整体移动 · 右键批量编辑</p>
        ) : !current || !asset ? (
          <>
            <p className="camera-note">
              {current ? '素材离线，请在完整属性中重新关联。' : '选择片段，或将播放头移到镜头上。'}
            </p>
            <Button variant="ghost" size="sm" label="查看工程属性" onClick={details} />
          </>
        ) : (
          <>
            {disabled && (
              <p className="camera-note" role="status">
                当前片段不可编辑
                {offline
                  ? ' · 素材离线'
                  : track?.locked
                    ? ' · 轨道已锁定'
                    : current.disabled
                      ? ' · 片段已禁用'
                      : ''}
              </p>
            )}
            {editing.error && <p role="alert">{editing.error}</p>}
            <section className="camera-group camera-playback" aria-label="播放">
              <h3>播放</h3>
              <dl>
                <div>
                  <dt>
                    {asset.kind === 'image'
                      ? '画面时长'
                      : (effects?.speedRamp || (effects?.ramp && effects.ramp !== 'normal')) &&
                          !effects.disabled
                        ? '平均速度'
                        : '播放速度'}
                  </dt>
                  {asset.kind === 'image' ? (
                    <dd>
                      {(current.duration / t.fps).toFixed(2)}
                      <small>秒</small>
                    </dd>
                  ) : (
                    <dd>
                      {Number(
                        (((current.sourceDuration ?? current.duration) / current.duration) * 100).toFixed(1)
                      )}
                      <small>%</small>
                    </dd>
                  )}
                </div>
                <div>
                  <dt>
                    {!hasAudio ? '时间线起点' : current.audioMuted || track?.muted ? '音量 · 已静音' : '音量'}
                  </dt>
                  {hasAudio ? (
                    <dd>
                      {volume.toFixed(1)}
                      <small>dB</small>
                    </dd>
                  ) : (
                    <dd>
                      {Number((current.start / t.fps).toFixed(2))}
                      <small>秒</small>
                    </dd>
                  )}
                </div>
              </dl>
              <div className="camera-ruler" aria-hidden="true">
                {frame >= current.start && frame < current.start + current.duration && (
                  <i
                    style={{
                      left: ((frame - current.start) / Math.max(1, current.duration - 1)) * 100 + '%',
                    }}
                  />
                )}
              </div>
            </section>
            {audio ? (
              <section className="camera-group" aria-label="片段音量">
                <div className="camera-heading">
                  <h3>片段音量</h3>
                  {onMixer && (
                    <Button
                      variant="bare"
                      aria-label="打开调音台"
                      icon={<Icon name="mixer" size={14} />}
                      disabled={disabled}
                      onClick={() => onMixer(current.track)}
                    >
                      调音台
                    </Button>
                  )}
                </div>
                <QuickSlider
                  label="音量"
                  min={-60}
                  max={12}
                  step={0.1}
                  unit="dB"
                  value={volume}
                  disabled={disabled || !!keys?.volume?.length}
                  change={(volume_db) => {
                    if (!disabled && !keys?.volume?.length) editing.patch(current.id, { volume_db });
                  }}
                />
                {keys?.volume?.length ? (
                  <p className="camera-note">音量由关键帧控制，请在完整属性中调整。</p>
                ) : null}
                {current.audioMuted && <p className="camera-note">此片段已静音。</p>}
              </section>
            ) : (
              <>
                {effects?.disabled && <p className="camera-note">请在完整属性中开启效果</p>}
                <section className="camera-group" aria-label="变换">
                  <div className="camera-heading">
                    <h3>镜头运动</h3>
                    <Button
                      variant="bare"
                      aria-label="重置变换"
                      disabled={
                        visualDisabled ||
                        animated ||
                        (motion === 'still' && scale === 100 && !effects?.x && !effects?.y)
                      }
                      onClick={() =>
                        adjust({ motion: undefined, scale: undefined, x: undefined, y: undefined })
                      }
                    >
                      重置
                    </Button>
                  </div>
                  <div className="camera-moves" role="group" aria-label="选择镜头运动">
                    {moves.map(([key, name]) => (
                      <Button
                        key={key}
                        variant="bare"
                        disabled={visualDisabled || !!keys?.scale?.length}
                        aria-pressed={motion === key}
                        onClick={() => {
                          if (visualDisabled || keys?.scale?.length) return;
                          editing.setSelected(current.id);
                          if (motion === key && (key === 'still' || scale !== 100)) return;
                          adjust({
                            motion: key,
                            ...(key !== 'still' && scale === 100 ? { scale: 112 } : {}),
                          });
                        }}
                      >
                        {name}
                      </Button>
                    ))}
                  </div>
                  {transforms.map(([key, label]) => (
                    <QuickSlider
                      key={key}
                      label={label}
                      min={key === 'scale' ? 10 : -100}
                      max={key === 'scale' ? 300 : 100}
                      unit="%"
                      value={sampleKeyframes(
                        keys?.[key],
                        keyTime,
                        effects?.[key] ?? (key === 'scale' ? 100 : 0)
                      )}
                      disabled={visualDisabled || !!keys?.[key]?.length}
                      change={(value) => adjust({ [key]: value })}
                    />
                  ))}
                  {animated && <p className="camera-note">由关键帧控制的参数请在完整属性中调整。</p>}
                  {motion !== 'still' && scale <= 100 && !visualDisabled && !animated && (
                    <p className="camera-note">缩放调到 100% 以上可显示运动。</p>
                  )}
                </section>
                <section className="camera-group" aria-label="调色">
                  <div className="camera-heading">
                    <h3>调色</h3>
                    <Button
                      variant="bare"
                      aria-label="重置调色"
                      disabled={
                        visualDisabled || ![...tones, ...grade].some(([key]) => effects?.[key] !== undefined)
                      }
                      onClick={() =>
                        adjust(Object.fromEntries([...tones, ...grade].map(([key]) => [key, undefined])))
                      }
                    >
                      重置
                    </Button>
                  </div>
                  <div className="camera-tones">
                    {tones.map(([key, label]) => (
                      <ToneWheel
                        key={key}
                        label={label}
                        value={effects?.[key]}
                        disabled={visualDisabled}
                        change={(color) => adjust({ [key]: color })}
                      />
                    ))}
                  </div>
                  {grade.map(([key, label]) => (
                    <QuickSlider
                      key={key}
                      label={label}
                      value={effects?.[key] ?? 0}
                      min={key === 'exposure' ? -2 : -100}
                      max={key === 'exposure' ? 2 : 100}
                      step={key === 'exposure' ? 0.05 : 1}
                      unit={key === 'exposure' ? 'EV' : undefined}
                      disabled={visualDisabled}
                      change={(value) => adjust({ [key]: value })}
                    />
                  ))}
                </section>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
