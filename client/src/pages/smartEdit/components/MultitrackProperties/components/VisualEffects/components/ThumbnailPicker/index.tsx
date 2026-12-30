// 只读取当前工作区同一片段已解码的本地缩略图，取色前再次核对来源。
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Button, Icon } from '@/components/ui';
import './style.css';

type ThumbnailPickerProps = {
  clipId: string;
  disabled: boolean;
  change: (color: string) => void;
};

function clipThumbnail(button: HTMLButtonElement, clipId: string) {
  const workspace = button.closest('.editor-workbench');
  if (!workspace) return;
  const images = workspace.querySelectorAll<HTMLImageElement>(
    `[data-motion-lane="video"][data-motion-clip="${CSS.escape(clipId)}"] .clip-thumbnails img`
  );
  for (const image of images) {
    if (
      image.complete &&
      image.naturalWidth &&
      image.naturalHeight &&
      image.currentSrc.startsWith('data:image/jpeg;base64,') &&
      !image.closest('[hidden]')
    )
      return image;
  }
}

export default function ThumbnailPicker({ clipId, disabled, change }: ThumbnailPickerProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const sampleButton = useRef<HTMLButtonElement>(null);
  const [sample, setSample] = useState<{ source: string } | 'unavailable'>();
  const open = !!sample && sample !== 'unavailable';
  useEffect(() => {
    if (disabled) setSample(undefined);
    else if (open) sampleButton.current?.focus();
  }, [disabled, open]);

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    if (disabled || open) return setSample(undefined);
    const image = clipThumbnail(event.currentTarget, clipId);
    const surface = canvas.current;
    const context = surface?.getContext('2d');
    if (!image || !surface || !context) return setSample('unavailable');
    surface.width = image.naturalWidth;
    surface.height = image.naturalHeight;
    try {
      context.drawImage(image, 0, 0);
    } catch {
      return setSample('unavailable');
    }
    setSample({ source: image.currentSrc });
  }

  function pick(event: MouseEvent<HTMLButtonElement>) {
    if (disabled || !open) return;
    const surface = canvas.current;
    const context = surface?.getContext('2d');
    if (!surface || !context || clipThumbnail(event.currentTarget, clipId)?.currentSrc !== sample.source)
      return setSample('unavailable');
    const { left, top, width, height } = surface.getBoundingClientRect();
    if (!width || !height) return;
    const x = Math.floor((event.detail ? (event.clientX - left) / width : 0.5) * surface.width);
    const y = Math.floor((event.detail ? (event.clientY - top) / height : 0.5) * surface.height);
    if (x < 0 || x >= surface.width || y < 0 || y >= surface.height) return;
    let pixel: ImageData;
    try {
      pixel = context.getImageData(x, y, 1, 1);
    } catch {
      return setSample('unavailable');
    }
    const [red, green, blue] = pixel.data;
    change('#' + [red, green, blue].map((channel) => channel.toString(16).padStart(2, '0')).join(''));
    setSample(undefined);
    trigger.current?.focus();
  }

  return (
    <div
      className="clip-thumbnail-picker"
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setSample(undefined);
          trigger.current?.focus();
        }
      }}
    >
      <Button
        ref={trigger}
        size="sm"
        icon={<Icon name="film" size={14} />}
        aria-expanded={open}
        disabled={disabled}
        onClick={toggle}
      >
        {open ? '取消取色' : '缩略图取色'}
      </Button>
      <Button
        ref={sampleButton}
        className="clip-thumbnail-sample"
        variant="bare"
        aria-label="选取缩略图颜色"
        hidden={!open}
        disabled={disabled}
        onClick={pick}
      >
        <canvas ref={canvas} />
      </Button>
      {open && <p className="clip-note">点击背景取色，按回车取中心色。缩略图颜色可能与原片略有差异。</p>}
      {sample === 'unavailable' && (
        <p className="clip-note" role="status">
          暂无可用缩略图。请在时间轴显示该片段后重试，或使用色板和 HEX 色号。
        </p>
      )}
    </div>
  );
}
