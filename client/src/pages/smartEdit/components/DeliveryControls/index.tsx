// 导出设置沿用工作台预览，按文件类型提供可用参数。
import { Button, Input, Selector } from '@/components/ui';
import { isProRes } from '@/domain/delivery';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  deliverySizes,
  loudnessTargets,
} from '@/pages/smartEdit/components/DeliveryControls/data/deliveryPresets';
import { codecLabels, formats, recipes } from '@/pages/smartEdit/components/DeliveryControls/data/encoding';
import { useDelivery } from '@/pages/smartEdit/components/DeliveryControls/hooks/useDelivery';
import { SmartFraming } from '@/pages/smartEdit/components/DeliveryControls/components/SmartFraming';
import './style.css';

export { useDelivery };
export { DeliveryOverlay } from '@/pages/smartEdit/components/DeliveryControls/components/DeliveryOverlay';
export type DeliveryProps = { state: ReturnType<typeof useDelivery>; disabled: boolean };

function choice<Value extends string | number>(
  label: string,
  value: Value,
  choices: readonly (readonly [Value, string, string?])[],
  onChange: (value: Value) => void,
  disabled: boolean
) {
  return (
    <Selector
      label={label}
      size="sm"
      disabled={disabled}
      value={String(value)}
      options={choices.map(([id, name, description]) => ({ value: String(id), label: name, description }))}
      onChange={(key) => {
        const selected = choices.find(([id]) => String(id) === key);
        if (selected) onChange(selected[0]);
      }}
    />
  );
}

export function DeliveryControls({ state, disabled }: DeliveryProps) {
  const { options, source, range, crop, update, settings, configure, choosePreset, video, sound, original } =
    state;
  const { codec, audio, audioFormat, audioKbps, format, quality, fps } = settings;
  const cropped = crop.width < 1 || crop.height < 1;
  const master = isProRes(codec);
  const sizes = deliverySizes.filter(
    (size) =>
      (size.width === options.size?.width && size.height === options.size?.height) ||
      size.width !== source.width ||
      size.height !== source.height
  );
  const sizeValue = settings.custom
    ? 'custom'
    : options.size
      ? options.size.width + 'x' + options.size.height
      : 'original';
  const frameRates = [24, 25, 30, 50, 60] as const;
  const audioRates = [128, 192, 256, 320] as const;
  const bitrate = choice(
    '音频码率',
    audioKbps,
    audioRates.map((rate) => [rate, rate + ' kbps'] as const),
    (rate) => configure({ audioKbps: rate }),
    disabled
  );
  return (
    <fieldset
      className="delivery-controls"
      disabled={disabled && state.framing.state?.phase !== 'running'}
      aria-label="本次导出"
    >
      <div className="delivery-heading">
        <strong>仅本次导出</strong>
        <Button variant="ghost" size="sm" disabled={disabled || original} onClick={state.reset}>
          重置
        </Button>
      </div>
      <div className="delivery-modes" role="group" aria-label="导出内容">
        {formats.map((item) => (
          <button
            key={item.value}
            type="button"
            disabled={disabled}
            aria-pressed={settings.kind === item.value}
            onClick={() => configure({ kind: item.value })}
          >
            {item.label}
          </button>
        ))}
      </div>
      {video && (
        <div className="delivery-recipe">
          <Selector
            label="导出预设"
            hideLabel
            size="sm"
            value={settings.preset}
            disabled={disabled}
            options={
              settings.preset === 'custom' ? [{ value: 'custom', label: '自定义' }, ...recipes] : recipes
            }
            onChange={(value) => {
              if (value !== 'custom') choosePreset(value);
            }}
          />
        </div>
      )}
      <div className="delivery-row">
        <span>范围</span>
        <Selector
          label="导出范围"
          hideLabel
          size="sm"
          disabled={disabled}
          value={options.rangeOnly ? 'range' : 'full'}
          options={[
            { value: 'full', label: '全片' },
            {
              value: 'range',
              label: '入点到出点',
              disabled: !range,
              description: range
                ? frameTime(range.end - range.start, source.fps)
                : '先在时间线上按 I、O 标记',
            },
          ]}
          onChange={(value) => {
            if (value === 'full' || (value === 'range' && range)) update({ rangeOnly: value === 'range' });
          }}
        />
      </div>
      {options.rangeOnly && range && (
        <p className="delivery-time">
          I {frameTime(range.start, source.fps)} – O {frameTime(range.end - 1, source.fps)}
        </p>
      )}
      {video && (
        <>
          <div className="delivery-row">
            <span>画幅</span>
            <Selector
              label="导出画幅"
              hideLabel
              size="sm"
              disabled={disabled}
              value={sizeValue}
              options={[
                { value: 'original', label: '原画幅', description: source.width + ' × ' + source.height },
                ...sizes.map((size) => ({
                  value: size.width + 'x' + size.height,
                  label: size.label,
                  description: size.width + ' × ' + size.height,
                })),
                { value: 'custom', label: '自定义尺寸', description: '输入宽度和高度' },
              ]}
              onChange={(value) => {
                const size = sizes.find((item) => item.width + 'x' + item.height === value);
                if (value === 'custom') {
                  configure({ custom: true, width: String(state.width), height: String(state.height) });
                  update({ offset: 0.5 });
                } else if (value === 'original' || size) update({ size, offset: 0.5 });
              }}
            />
          </div>
          {settings.custom && (
            <div className="delivery-pair">
              <label>
                宽度 · px
                <Input
                  type="number"
                  min={16}
                  max={4096}
                  step={2}
                  aria-label="导出宽度"
                  disabled={disabled}
                  value={settings.width}
                  onChange={(event) => configure({ width: event.currentTarget.value })}
                />
              </label>
              <label>
                高度 · px
                <Input
                  type="number"
                  min={16}
                  max={4096}
                  step={2}
                  aria-label="导出高度"
                  disabled={disabled}
                  value={settings.height}
                  onChange={(event) => configure({ height: event.currentTarget.value })}
                />
              </label>
            </div>
          )}
          {cropped && !state.problem && (
            <div className="delivery-position">
              <span>{options.follow ? '手动固定' : crop.width < 1 ? '左右取景' : '上下取景'}</span>
              <Input
                type="range"
                min={0}
                max={100}
                step={1}
                aria-label={crop.width < 1 ? '从左向右调整取景' : '从上向下调整取景'}
                title={options.follow ? '调整滑块会改为固定取景' : '也可直接拖动预览中的取景框'}
                value={Math.round(options.offset * 100)}
                disabled={disabled}
                onChange={(event) => update({ offset: event.currentTarget.valueAsNumber / 100 })}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled || (!options.follow && options.offset === 0.5)}
                onClick={() => update({ offset: 0.5 })}
              >
                居中
              </Button>
            </div>
          )}
          {cropped && !state.problem && state.value && <SmartFraming state={state} disabled={disabled} />}
          {cropped && state.subtitles && <p>虚线为字幕安全区，导出时字幕按新画幅排版。</p>}
          <div className="delivery-pair">
            {choice(
              '视频编码',
              codec,
              [
                ['h264', codecLabels.h264, '播放兼容性好'],
                ['hevc', codecLabels.hevc, 'HEVC · 适合压缩分享'],
                ['prores', codecLabels.prores, 'MOV · 10 位 · 适合后期'],
                ['prores4444', codecLabels.prores4444, 'MOV · 保留透明通道'],
              ],
              (next) =>
                configure(
                  isProRes(next)
                    ? { codec: next, container: 'mov', audio: 'pcm', encoder: 'cpu', quality: 'auto' }
                    : master
                      ? { codec: next, container: 'mp4', audio: 'aac', encoder: 'auto' }
                      : { codec: next }
                ),
              disabled
            )}
            {choice(
              '输出帧率',
              fps,
              frameRates.map((n) => [n, n + ' fps'] as const),
              (next) => configure({ fps: next }),
              disabled
            )}
          </div>
          {fps !== source.fps && (
            <p>
              工程为 {source.fps} fps。
              {fps > source.fps ? '高帧率输出会重复帧，不生成新动作。' : '导出时按目标帧率抽帧。'}
            </p>
          )}
          {!master ? (
            <>
              {choice(
                '画质与体积',
                quality,
                [
                  ['auto', '自动', '按输出规格选择编码参数'],
                  ['high', '高画质', '优先保留细节'],
                  ['light', '小体积', '降低视频码率'],
                  ['rate', '自定码率'],
                  ['size', '目标大小'],
                ],
                (next) => configure({ quality: next }),
                disabled
              )}
              {quality === 'rate' && (
                <label>
                  视频码率 · kbps
                  <Input
                    aria-label="视频码率（kbps）"
                    disabled={disabled}
                    type="number"
                    min={128}
                    max={200000}
                    step={1}
                    value={settings.rate}
                    onChange={(event) => configure({ rate: event.currentTarget.value })}
                  />
                </label>
              )}
              {quality === 'size' && (
                <>
                  <label>
                    目标大小 · MB
                    <Input
                      type="number"
                      aria-label="目标大小（MB）"
                      disabled={disabled}
                      min={0.01}
                      step="any"
                      value={settings.targetMB}
                      onChange={(event) => configure({ targetMB: event.currentTarget.value })}
                    />
                  </label>
                  <p>
                    {state.profile?.kind === 'video' && state.profile.bitrateKbps
                      ? '约 ' + state.profile.bitrateKbps + ' kbps · '
                      : ''}
                    按时长估算，实际文件大小会有浮动。
                  </p>
                </>
              )}
            </>
          ) : codec === 'prores4444' ? (
            <p>ProRes 4444 使用 MOV，保留透明通道。空白区域透明，文件大小随透明度细节变化。</p>
          ) : (
            <p>ProRes 422 HQ 使用 MOV 和 10 位编码，文件较大。</p>
          )}
          <details className="delivery-advanced">
            <summary>封装与音轨</summary>
            <div className="delivery-pair">
              {choice(
                '封装格式',
                settings.container,
                [
                  ['mp4', 'MP4'],
                  ['mov', 'MOV'],
                ],
                (next) =>
                  configure({ container: next, ...(next === 'mp4' && audio === 'pcm' && { audio: 'aac' }) }),
                disabled || master
              )}
              {choice(
                '编码方式',
                settings.encoder,
                [
                  ['auto', '自动'],
                  ['cpu', 'CPU'],
                ],
                (next) => configure({ encoder: next }),
                disabled || master
              )}
              {choice(
                '视频音轨',
                audio,
                [
                  ['aac', 'AAC'],
                  ...(settings.container === 'mov' ? [['pcm', 'PCM 24 位'] as const] : []),
                  ['none', '无音轨'],
                ],
                (next) => configure({ audio: next }),
                disabled
              )}
              {audio === 'aac' && bitrate}
            </div>
          </details>
        </>
      )}
      {settings.kind === 'audio' && (
        <>
          {choice(
            '音频格式',
            audioFormat,
            [
              ['mp3', 'MP3', '适合分享'],
              ['aac', 'AAC', 'M4A · 兼容移动端'],
              ['wav', 'WAV', '无损 PCM · 24 位'],
            ],
            (next) => configure({ audioFormat: next }),
            disabled
          )}
          {audioFormat !== 'wav' && bitrate}
          <p>48 kHz · 双声道{audioFormat === 'wav' ? ' · 24 位 PCM' : ''}，按当前轨道混音导出。</p>
        </>
      )}
      {settings.kind === 'subtitles' && (
        <>
          {(state.languageTracks.length > 0 || settings.trackId) && (
            <label className="delivery-track-field">
              导出字幕轨
              <select
                aria-label="导出字幕轨"
                disabled={disabled}
                value={settings.trackId ?? 'primary'}
                onChange={(event) => configure({ trackId: event.currentTarget.value })}
              >
                <option value="primary">主字幕</option>
                {state.languageTracks.map((track) => (
                  <option value={track.id} key={track.id}>
                    {track.label} · {track.language}
                  </option>
                ))}
                {settings.trackId &&
                  settings.trackId !== 'primary' &&
                  !state.languageTracks.some((track) => track.id === settings.trackId) && (
                    <option value={settings.trackId} disabled>
                      该轨已删除
                    </option>
                  )}
              </select>
            </label>
          )}
          {choice(
            '字幕格式',
            format,
            [
              ['srt', 'SRT', '纯文本与时间码'],
              ['ass', 'ASS', '保留样式和逐词效果'],
            ],
            (next) => configure({ format: next }),
            disabled
          )}
          <p>
            {format === 'srt'
              ? '生成独立字幕文件，保留正文、分行和时间码。'
              : '保留字体、颜色和逐词效果。播放端需要安装对应字体。'}
          </p>
        </>
      )}
      {sound && (
        <div className="delivery-row">
          <span>响度</span>
          <Selector
            label="响度目标"
            hideLabel
            size="sm"
            disabled={disabled}
            value={String(options.loudness ?? 'mix')}
            options={[
              { value: 'mix', label: '保留原混音' },
              ...loudnessTargets.map((target) => ({ value: String(target.value), label: target.label })),
            ]}
            onChange={(value) => {
              const loudness = loudnessTargets.find((target) => String(target.value) === value)?.value;
              if (value === 'mix' || loudness !== undefined) update({ loudness });
            }}
          />
        </div>
      )}
    </fieldset>
  );
}
