// 为已选工程素材批量设置所在箱、标签和收藏状态，缺失文件同样可整理。
import { useState } from 'react';
import { Button, Icon, Input } from '@/components/ui';
import {
  getMediaCatalogEntry,
  MEDIA_CATALOG_LIMITS,
  mediaTagKey,
  UNFILED_MEDIA_BIN,
  type MediaCatalog,
  type MediaCatalogEdit,
  type mediaBinPaths,
} from '@/domain/mediaCatalog';
import type { MediaLibraryItem } from '@/domain/mediaLibrary';

type AssetOrganizationProps = {
  selected: readonly (MediaLibraryItem & { assetId: string })[];
  catalog: MediaCatalog;
  paths: ReturnType<typeof mediaBinPaths>;
  locked: boolean;
  onEdit: (edit: MediaCatalogEdit) => string | undefined;
};

export default function AssetOrganization({
  selected,
  catalog,
  paths,
  locked,
  onEdit,
}: AssetOrganizationProps) {
  const [tag, setTag] = useState('');
  const [error, setError] = useState<string>();
  const selectedIds = selected.map(({ assetId }) => assetId);
  const entries = selectedIds.map((id) => getMediaCatalogEntry(catalog, id));
  const firstBin = entries[0]?.binId ?? UNFILED_MEDIA_BIN;
  const bin = entries.every((entry) => (entry?.binId ?? UNFILED_MEDIA_BIN) === firstBin) ? firstBin : '';
  const favorite = entries.every((entry) => entry?.favorite);
  const missing = selected.filter(({ status }) => status === 'missing').length;
  const sharedTags = (entries[0]?.tags ?? []).filter((label) => {
    const key = mediaTagKey(label);
    return entries.every((entry) => entry?.tags.some((value) => mediaTagKey(value) === key));
  });

  function apply(edit: MediaCatalogEdit): boolean {
    const message = onEdit(edit);
    setError(message);
    return !message;
  }

  return (
    <div className="media-catalog-selection" role="group" aria-label="已选素材整理">
      <div className="media-catalog-selection-heading">
        <div>
          <strong title={selected.length === 1 ? selected[0].name : undefined}>
            {selected.length === 1 ? selected[0].name : '已选 ' + selected.length + ' 项素材'}
          </strong>
          {missing > 0 && <small>{selected.length === 1 ? '文件缺失' : missing + ' 项文件缺失'}</small>}
        </div>
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="heart" size={14} />}
          aria-label={favorite ? '取消收藏素材' : '收藏素材'}
          aria-pressed={favorite}
          disabled={locked}
          onClick={() => apply({ type: 'setFavorite', assetIds: selectedIds, favorite: !favorite })}
        >
          {favorite ? '已收藏' : '收藏'}
        </Button>
      </div>
      <label className="media-catalog-field">
        所在素材箱
        <select
          aria-label="移动到素材箱"
          title={paths.find(({ id }) => id === bin)?.path ?? '移动到素材箱'}
          value={bin}
          disabled={locked}
          onChange={(event) => {
            const value = event.currentTarget.value;
            apply({
              type: 'moveAssets',
              assetIds: selectedIds,
              binId: value === UNFILED_MEDIA_BIN ? null : value,
            });
          }}
        >
          <option value="" disabled>
            所在箱不同
          </option>
          <option value={UNFILED_MEDIA_BIN}>未归类</option>
          {paths.map(({ id, path }) => (
            <option key={id} value={id}>
              {path}
            </option>
          ))}
        </select>
      </label>
      {sharedTags.length > 0 && (
        <div className="media-catalog-tag-chips" aria-label={selected.length === 1 ? '素材标签' : '共有标签'}>
          {sharedTags.map((label) => (
            <Button
              key={label}
              size="sm"
              variant="secondary"
              title={label}
              aria-label={'移除标签 ' + label}
              disabled={locked}
              onClick={() => apply({ type: 'removeTag', assetIds: selectedIds, tag: label })}
            >
              <span>{label}</span>
              {!locked && <Icon name="x" size={12} />}
            </Button>
          ))}
        </div>
      )}
      <form
        className="media-catalog-tag-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked && apply({ type: 'addTag', assetIds: selectedIds, tag })) setTag('');
        }}
      >
        <Input
          aria-label="添加素材标签"
          placeholder={selected.length === 1 ? '添加标签' : '为所选素材添加标签'}
          maxLength={MEDIA_CATALOG_LIMITS.tag * 2}
          value={tag}
          disabled={locked}
          onChange={(event) => {
            setTag(event.currentTarget.value);
            setError(undefined);
          }}
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          label="添加标签"
          disabled={locked || !tag.trim()}
        />
      </form>
      {error && (
        <p className="ui-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
