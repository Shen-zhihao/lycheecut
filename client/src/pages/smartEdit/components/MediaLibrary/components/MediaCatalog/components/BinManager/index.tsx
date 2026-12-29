// 编辑多级素材箱，并在删除箱及其后代前说明对归类和集合的影响。
import { useState } from 'react';
import { Button, FormDialog, Input } from '@/components/ui';
import {
  MEDIA_CATALOG_LIMITS,
  mediaBinBranch,
  type MediaBin,
  type MediaCatalog,
  type MediaCatalogEdit,
  type mediaBinPaths,
} from '@/domain/mediaCatalog';

type BinManagerProps = {
  catalog: MediaCatalog;
  paths: ReturnType<typeof mediaBinPaths>;
  initialBin: string;
  locked: boolean;
  onEdit: (edit: MediaCatalogEdit) => string | undefined;
  onClose: () => void;
};

export default function BinManager({ catalog, paths, initialBin, locked, onEdit, onClose }: BinManagerProps) {
  const [target, setTarget] = useState(() => (paths.some(({ id }) => id === initialBin) ? initialBin : ''));
  const bin = catalog.bins.find(({ id }) => id === target);
  return (
    <FormDialog title="管理素材箱" size="compact" height="content" onClose={onClose} trackChanges={false}>
      <div className="media-catalog-editor">
        <label className="media-catalog-field">
          编辑的素材箱
          <select value={bin?.id ?? ''} onChange={(event) => setTarget(event.currentTarget.value)}>
            <option value="">新建素材箱</option>
            {paths.map(({ id, path }) => (
              <option key={id} value={id}>
                {path}
              </option>
            ))}
          </select>
        </label>
        <BinForm key={bin?.id ?? ''} {...{ catalog, paths, bin, locked, onEdit }} onSaved={setTarget} />
      </div>
    </FormDialog>
  );
}

function BinForm({
  catalog,
  paths,
  bin,
  locked,
  onEdit,
  onSaved,
}: {
  catalog: MediaCatalog;
  paths: ReturnType<typeof mediaBinPaths>;
  bin?: MediaBin;
  locked: boolean;
  onEdit: (edit: MediaCatalogEdit) => string | undefined;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState(bin?.name ?? '');
  const [parentId, setParentId] = useState(bin?.parentId ?? '');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const branch = bin ? mediaBinBranch(catalog.bins, bin.id) : undefined;
  const parentOptions = paths.filter(({ id }) => !branch?.has(id));
  const removedParent = parentId && !parentOptions.some(({ id }) => id === parentId);

  return (
    <form
      className="media-catalog-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (locked || confirming) return;
        const id = bin?.id ?? crypto.randomUUID();
        const message = onEdit({ type: 'saveBin', id, name, parentId: parentId || null });
        setError(message);
        if (!message) {
          setName(name.trim());
          onSaved(id);
        }
      }}
    >
      <label className="media-catalog-field">
        素材箱名称
        <Input
          value={name}
          required
          maxLength={MEDIA_CATALOG_LIMITS.name * 2}
          disabled={locked || confirming}
          onChange={(event) => {
            setName(event.currentTarget.value);
            setError(undefined);
          }}
        />
      </label>
      <label className="media-catalog-field">
        上级素材箱
        <select
          value={parentId}
          disabled={locked || confirming}
          onChange={(event) => {
            setParentId(event.currentTarget.value);
            setError(undefined);
          }}
        >
          <option value="">顶层</option>
          {removedParent && (
            <option value={parentId} disabled>
              上级素材箱已移除
            </option>
          )}
          {parentOptions.map(({ id, path }) => (
            <option key={id} value={id}>
              {path}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p className="ui-field-error" role="alert">
          {error}
        </p>
      )}
      {bin && branch && confirming ? (
        <div className="media-catalog-confirm">
          <p role="alert">
            将移除该箱{branch.size > 1 ? '及 ' + (branch.size - 1) + ' 个子箱' : ''}。 箱内的{' '}
            {Object.values(catalog.entries).filter(({ binId }) => binId && branch.has(binId)).length}{' '}
            项素材会回到未归类，文件、标签和收藏保留。 引用这些箱的{' '}
            {catalog.collections.filter(({ filter }) => branch.has(filter.binId)).length} 个智能集合也会移除。
          </p>
          <div className="media-catalog-editor-actions">
            <Button size="sm" variant="secondary" label="取消删除" onClick={() => setConfirming(false)} />
            <Button
              size="sm"
              variant="destructive"
              label="确认删除素材箱"
              disabled={locked}
              onClick={() => {
                const message = onEdit({ type: 'deleteBin', id: bin.id });
                setError(message);
                if (!message) onSaved('');
              }}
            />
          </div>
        </div>
      ) : (
        <div className="media-catalog-editor-actions">
          <Button
            type="submit"
            size="sm"
            variant="primary"
            label="保存素材箱"
            disabled={locked || !name.trim()}
          />
          {bin && (
            <Button
              size="sm"
              variant="ghost"
              label="删除素材箱"
              disabled={locked}
              onClick={() => {
                setError(undefined);
                setConfirming(true);
              }}
            />
          )}
        </div>
      )}
    </form>
  );
}
