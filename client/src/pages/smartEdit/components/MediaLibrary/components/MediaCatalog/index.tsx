// 素材库的组织筛选、素材箱管理和动态集合入口。
import { useId, useMemo, useRef, useState } from 'react';
import { Button, Icon, Popover } from '@/components/ui';
import {
  editMediaCatalog,
  emptyMediaCatalogFilter,
  mediaBinBranch,
  mediaBinPaths,
  sameMediaCatalogFilter,
  UNFILED_MEDIA_BIN,
  type MediaCatalog as MediaCatalogValue,
  type MediaCatalogEdit,
  type MediaCatalogFilter,
} from '@/domain/mediaCatalog';
import type { MediaLibraryItem } from '@/domain/mediaLibrary';
import AssetOrganization from '@/pages/smartEdit/components/MediaLibrary/components/MediaCatalog/components/AssetOrganization';
import BinManager from '@/pages/smartEdit/components/MediaLibrary/components/MediaCatalog/components/BinManager';
import CollectionManager from '@/pages/smartEdit/components/MediaLibrary/components/MediaCatalog/components/CollectionManager';
import TagPicker from '@/pages/smartEdit/components/MediaLibrary/components/MediaCatalog/components/TagPicker';
import './style.css';

export type MediaCatalogProps = {
  catalog: MediaCatalogValue;
  items: readonly MediaLibraryItem[];
  selectedAssetIds?: readonly string[];
  locked: boolean;
  filter: MediaCatalogFilter;
  onFilterChange: (filter: MediaCatalogFilter) => void;
  onChange: (catalog: MediaCatalogValue) => void;
};

export default function MediaCatalog({
  catalog,
  items,
  selectedAssetIds,
  locked,
  filter,
  onFilterChange,
  onChange,
}: MediaCatalogProps) {
  const [dialog, setDialog] = useState<'bins' | 'collections'>();
  const [tagsOpen, setTagsOpen] = useState(false);
  const [appliedCollectionId, setAppliedCollectionId] = useState('');
  const tagsId = useId();
  const tagButton = useRef<HTMLButtonElement>(null);
  const paths = useMemo(() => mediaBinPaths(catalog.bins), [catalog.bins]);
  const itemIndex = useMemo(() => {
    const index = new Map<string, MediaLibraryItem>();
    for (const item of items) {
      if (item.assetId && !index.has(item.assetId)) index.set(item.assetId, item);
    }
    return index;
  }, [items]);
  const selected = [...new Set(selectedAssetIds)].flatMap((assetId) => {
    const item = itemIndex.get(assetId);
    return item ? [{ ...item, assetId }] : [];
  });
  const activeCollection = catalog.collections.find(
    (collection) => collection.id === appliedCollectionId && sameMediaCatalogFilter(collection.filter, filter)
  );
  const missingBin =
    filter.binId && filter.binId !== UNFILED_MEDIA_BIN && !paths.some(({ id }) => id === filter.binId);

  function commit(edit: MediaCatalogEdit): string | undefined {
    if (locked) return '当前工程为只读，无法修改素材组织。';
    const result = editMediaCatalog(catalog, edit, [...itemIndex.keys()]);
    if (!result.ok) return result.message;
    if (result.catalog !== catalog) onChange(result.catalog);
    if (edit.type === 'deleteBin' && mediaBinBranch(catalog.bins, edit.id).has(filter.binId)) {
      onFilterChange({ ...filter, binId: '' });
    }
  }

  return (
    <section className="media-catalog" aria-label="素材组织">
      <div className="media-catalog-bar" role="group" aria-label="组织筛选">
        <select
          aria-label="素材箱筛选"
          title={paths.find(({ id }) => id === filter.binId)?.path ?? '按素材箱查看，包含下级箱'}
          value={filter.binId}
          onChange={(event) => onFilterChange({ ...filter, binId: event.currentTarget.value })}
        >
          <option value="">全部素材箱</option>
          <option value={UNFILED_MEDIA_BIN}>未归类</option>
          {missingBin && (
            <option value={filter.binId} disabled>
              素材箱已移除
            </option>
          )}
          {paths.map(({ id, path }) => (
            <option key={id} value={id}>
              {path}
            </option>
          ))}
        </select>
        <Button
          ref={tagButton}
          size="sm"
          variant="ghost"
          aria-label="标签筛选"
          aria-haspopup="dialog"
          aria-expanded={tagsOpen}
          aria-controls={tagsOpen ? tagsId : undefined}
          data-active={filter.tag ? true : undefined}
          title={filter.tag || '按标签筛选'}
          onClick={() => setTagsOpen(!tagsOpen)}
        >
          <span>{filter.tag || '标签'}</span>
          <Icon name="chevD" size={12} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="heart" size={14} />}
          aria-pressed={filter.favorite}
          aria-label="只看收藏"
          title="只看收藏"
          onClick={() => onFilterChange({ ...filter, favorite: !filter.favorite })}
        >
          收藏
        </Button>
      </div>
      {tagsOpen && (
        <Popover
          id={tagsId}
          label="按标签筛选"
          anchor={tagButton}
          open
          width={264}
          initialFocus="input[type=search]"
          onClose={() => setTagsOpen(false)}
        >
          <TagPicker
            catalog={catalog}
            tag={filter.tag}
            onSelect={(tag) => {
              onFilterChange({ ...filter, tag });
              setTagsOpen(false);
              tagButton.current?.focus({ preventScroll: true });
            }}
          />
        </Popover>
      )}
      <div className="media-catalog-bar media-catalog-collections" role="group" aria-label="素材组织操作">
        <select
          aria-label="智能集合"
          title={activeCollection?.name || '应用智能集合'}
          value={activeCollection?.id ?? ''}
          onChange={(event) => {
            const choice = catalog.collections.find(({ id }) => id === event.currentTarget.value);
            setAppliedCollectionId(choice?.id ?? '');
            onFilterChange(choice ? { ...choice.filter } : emptyMediaCatalogFilter());
          }}
        >
          <option value="" disabled={!activeCollection}>
            智能集合
          </option>
          {catalog.collections.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="ghost"
          label="管理素材箱"
          disabled={locked}
          onClick={() => setDialog('bins')}
        />
        <Button
          size="sm"
          variant="ghost"
          label="管理智能集合"
          disabled={locked}
          onClick={() => setDialog('collections')}
        />
      </div>
      {selected.length > 0 && (
        <AssetOrganization
          key={JSON.stringify(selected.map(({ assetId }) => assetId))}
          selected={selected}
          catalog={catalog}
          paths={paths}
          locked={locked}
          onEdit={commit}
        />
      )}
      {dialog === 'bins' && (
        <BinManager
          catalog={catalog}
          paths={paths}
          initialBin={filter.binId}
          locked={locked}
          onEdit={commit}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog === 'collections' && (
        <CollectionManager
          collections={catalog.collections}
          paths={paths}
          filter={filter}
          locked={locked}
          onEdit={commit}
          onClose={() => setDialog(undefined)}
        />
      )}
    </section>
  );
}
