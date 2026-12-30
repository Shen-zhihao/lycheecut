// 幕色预设、系统色板和 HEX 共用同一键色，输入中间态只留在面板内。
import { useEffect, useState } from 'react';
import { Button, Icon, Input } from '@/components/ui';
import { validCompositing } from '@/domain/timeline';
import ThumbnailPicker from '@/pages/smartEdit/components/MultitrackProperties/components/VisualEffects/components/ThumbnailPicker';
import { chromaPresets } from '@/pages/smartEdit/components/MultitrackProperties/components/VisualEffects/data/compositing';
import './style.css';

type ChromaColorProps = {
  clipId: string;
  value: string;
  disabled: boolean;
  change: (color: string) => void;
};

export default function ChromaColor({ clipId, value, disabled, change }: ChromaColorProps) {
  const color = value.toUpperCase();
  const [draft, setDraft] = useState<string>();
  useEffect(() => setDraft(undefined), [color, disabled]);
  const invalid = draft !== undefined && !validCompositing({ chroma: draft });

  function apply(next: string) {
    if (disabled) return;
    setDraft(undefined);
    const normalized = next.toUpperCase();
    if (normalized !== color) change(normalized);
  }

  return (
    <>
      <div className="clip-chroma-presets" role="group" aria-label="幕色预设">
        {chromaPresets.map(([preset, label]) => (
          <Button
            key={preset}
            size="sm"
            aria-pressed={color === preset}
            icon={color === preset && <Icon name="check" size={14} />}
            disabled={disabled}
            onClick={() => apply(preset)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="clip-choice">
        <span>抠除颜色</span>
        <div className="clip-chroma-color">
          <Input
            type="color"
            aria-label="抠除颜色"
            value={color}
            disabled={disabled}
            onChange={(event) => apply(event.currentTarget.value)}
          />
          <Input
            aria-label="抠除颜色 HEX"
            aria-invalid={invalid || undefined}
            value={draft ?? color}
            disabled={disabled}
            spellCheck={false}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Escape') setDraft(undefined);
                else event.currentTarget.blur();
              }
            }}
            onBlur={() => {
              if (draft !== undefined && !invalid) apply(draft);
            }}
          />
        </div>
        {invalid && (
          <small className="clip-warning" role="alert">
            请输入 # 加六位十六进制色号，按 Esc 取消。
          </small>
        )}
      </div>
      <ThumbnailPicker clipId={clipId} disabled={disabled} change={apply} />
    </>
  );
}
