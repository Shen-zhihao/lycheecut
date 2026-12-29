// 图片只从当前项目已绑定的可用素材中选择，确认前核对槽位和素材标识。
import { useState } from 'react';
import { Button, FormDialog, Selector } from '@/components/ui';
import type { LocalAsset } from '@/native';

interface GraphicImageDialogProps {
  images: { value: string; label: string }[];
  assets: Record<string, LocalAsset>;
  replacing: boolean;
  onClose: () => void;
  onCommit: (slot: string) => void;
}

export default function GraphicImageDialog({
  images,
  assets,
  replacing,
  onClose,
  onCommit,
}: GraphicImageDialogProps) {
  const [selection, setSelection] = useState<{ slot: string; assetId: string }>();
  const current =
    selection &&
    images.some(({ value }) => value === selection.slot && assets[value]?.asset_id === selection.assetId);
  const title = replacing ? '更换图片' : '添加图片';
  return (
    <FormDialog
      title={title}
      onClose={onClose}
      size="compact"
      height="content"
      trackChanges={false}
      actions={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant="primary"
            disabled={!current}
            onClick={() => {
              if (current) onCommit(selection.slot);
            }}
          >
            {replacing ? '确认更换' : '确认添加'}
          </Button>
        </>
      }
    >
      <Selector
        label="素材库图片"
        options={images}
        value={current ? selection.slot : ''}
        searchable
        placeholder="选择工程中的图片"
        error={selection && !current ? '图片已变更，请重新选择。' : undefined}
        onChange={(slot) => {
          const assetId = assets[slot]?.asset_id;
          if (assetId && images.some(({ value }) => value === slot)) setSelection({ slot, assetId });
        }}
      />
    </FormDialog>
  );
}
