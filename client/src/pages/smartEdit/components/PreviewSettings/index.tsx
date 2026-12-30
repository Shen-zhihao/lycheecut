// 仅调整当前工作台的预览任务，不写入工程或成片参数。
import { useId, useRef, useState } from 'react';
import { Button, Icon, Popover, Switch } from '@/components/ui';
import type { TimelineFps } from '@/domain/timeline';
import { previewSizes } from '@/lib/previewPolicy';
import type { PreviewCache } from '@/pages/smartEdit/hooks/usePreviewCache';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import './style.css';

type PreviewSettingsProps = {
  fps: TimelineFps;
  value: EditorController['previewSettings'];
  onChange: EditorController['setPreviewSettings'];
  disabled: boolean;
  cache?: PreviewCache;
};

export function PreviewSettings({ fps, value, onChange, disabled, cache }: PreviewSettingsProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  const { proxy = false, maxSide = 720, alphaView } = value ?? {};
  return (
    <>
      <Button
        ref={anchor}
        className="preview-settings-trigger"
        data-alpha={alphaView}
        variant="ghost"
        size="sm"
        aria-label="预览设置"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={
          '预览设置 · ' +
          (alphaView === 'grid'
            ? '透明网格'
            : alphaView === 'matte'
              ? '黑白遮罩'
              : proxy
                ? '按需代理'
                : '直接预览') +
          ' · 长边 ' +
          maxSide +
          ' px · ' +
          fps +
          ' fps'
        }
        onClick={() => setOpen(!open)}
      >
        <Icon name={alphaView ? 'layers' : 'chip'} size={15} />
        <span>
          {alphaView === 'grid' ? '透明网格' : alphaView === 'matte' ? '黑白遮罩' : proxy ? '代理' : '预览'}{' '}
          {maxSide}
        </span>
      </Button>
      <Popover
        id={id}
        open={open}
        anchor={anchor}
        label="预览设置"
        align="end"
        width={272}
        onClose={() => setOpen(false)}
        initialFocus="[role=switch]"
      >
        <div className="preview-settings" data-editor-shortcuts="off">
          <div className="preview-settings-heading">
            <strong>预览设置 · {fps} fps</strong>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled || !value}
              onClick={() => onChange(undefined)}
            >
              恢复默认
            </Button>
          </div>
          <Switch
            label="按需代理"
            value={proxy}
            disabled={disabled}
            onChange={(enabled) => onChange({ proxy: enabled, maxSide, alphaView })}
          />
          <p>开启后按需生成预览副本，首次准备可能需要一些时间。</p>
          <div role="group" aria-label="透明度预览">
            <span>透明度预览</span>
            <div className="preview-size-options alpha-options">
              {(
                [
                  [undefined, '正常'],
                  ['grid', '透明网格'],
                  ['matte', '黑白遮罩'],
                ] as const
              ).map(([mode, label]) => (
                <Button
                  key={label}
                  size="sm"
                  label={label}
                  variant={alphaView === mode ? 'primary' : 'secondary'}
                  disabled={disabled}
                  aria-pressed={alphaView === mode}
                  onClick={() => {
                    if (alphaView !== mode) onChange({ proxy, maxSide, alphaView: mode });
                  }}
                />
              ))}
            </div>
          </div>
          <div role="group" aria-label="预览长边（像素）">
            <span>预览长边 · px</span>
            <div className="preview-size-options">
              {previewSizes.map((size) => (
                <Button
                  key={size}
                  size="sm"
                  variant={size === maxSide ? 'primary' : 'secondary'}
                  aria-pressed={size === maxSide}
                  disabled={disabled}
                  onClick={() => {
                    if (size !== maxSide) onChange({ proxy, maxSide: size, alphaView });
                  }}
                >
                  {size}
                </Button>
              ))}
            </div>
          </div>
          <p>调整后会重新加载预览，工程和导出画质保持不变。</p>
          {cache?.shown && (
            <section className="preview-cache-controls" aria-label="局部预渲染">
              <strong>局部预渲染</strong>
              {cache.supported === false ? (
                <p>当前效果需要整段预览，无法单独缓存所选区间。</p>
              ) : cache.supported === undefined ? (
                <p role="status">{cache.message || '正在读取分段缓存状态。'}</p>
              ) : (
                <>
                  <p>
                    {cache.ranges.length
                      ? '时间标尺已标记 ' + cache.ranges.length + ' 个可复用区间。'
                      : '暂无可复用区间。'}
                  </p>
                  {cache.help && <p>{cache.help}</p>}
                  <Switch
                    label="空闲时预渲染选区"
                    value={cache.idle}
                    disabled={disabled}
                    onChange={cache.setIdle}
                  />
                  {cache.progress !== undefined ? (
                    <>
                      <progress max={100} value={cache.progress} aria-label="预渲染进度" />
                      <Button label="取消预渲染" size="sm" onClick={cache.cancel} />
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      label="预渲染选区"
                      disabled={!cache.canWarm}
                      onClick={cache.warm}
                    />
                  )}
                  {cache.message && <p role="status">{cache.message}</p>}
                </>
              )}
            </section>
          )}
        </div>
      </Popover>
    </>
  );
}
