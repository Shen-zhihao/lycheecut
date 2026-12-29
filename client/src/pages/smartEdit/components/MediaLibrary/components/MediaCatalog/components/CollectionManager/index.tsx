// 保存整组当前筛选条件，允许显式更新已有集合的规则、名称或移除集合。
import { useState } from 'react';
import { Button, CheckboxInput, FormDialog, Input } from '@/components/ui';
import {
  MEDIA_CATALOG_LIMITS,
  UNFILED_MEDIA_BIN,
  type MediaCatalogEdit,
  type MediaCatalogFilter,
  type MediaCollection,
  type mediaBinPaths,
} from '@/domain/mediaCatalog';

type CollectionManagerProps = {
  collections: readonly MediaCollection[];
  paths: ReturnType<typeof mediaBinPaths>;
  filter: MediaCatalogFilter;
  locked: boolean;
  onEdit: (edit: MediaCatalogEdit) => string | undefined;
  onClose: () => void;
};

export default function CollectionManager({
  collections,
  paths,
  filter,
  locked,
  onEdit,
  onClose,
}: CollectionManagerProps) {
  const [target, setTarget] = useState('');
  const collection = collections.find(({ id }) => id === target);
  return (
    <FormDialog title="管理智能集合" size="compact" height="content" onClose={onClose} trackChanges={false}>
      <div className="media-catalog-editor">
        <label className="media-catalog-field">
          编辑的智能集合
          <select value={collection?.id ?? ''} onChange={(event) => setTarget(event.currentTarget.value)}>
            <option value="">将当前筛选存为新集合</option>
            {collections.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <CollectionForm
          key={collection?.id ?? ''}
          {...{ paths, collection, filter, locked, onEdit }}
          onSaved={setTarget}
        />
      </div>
    </FormDialog>
  );
}

function CollectionForm({
  paths,
  collection,
  filter,
  locked,
  onEdit,
  onSaved,
}: {
  paths: ReturnType<typeof mediaBinPaths>;
  collection?: MediaCollection;
  filter: MediaCatalogFilter;
  locked: boolean;
  onEdit: (edit: MediaCatalogEdit) => string | undefined;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState(collection?.name ?? '');
  const [replaceRule, setReplaceRule] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const rule = collection && !replaceRule ? collection.filter : filter;
  const summary = [
    rule.query.trim() && '搜索词「' + rule.query.trim() + '」',
    rule.kind === 'video' ? '视频' : rule.kind === 'audio' ? '音频' : rule.kind === 'image' && '图片',
    rule.status === 'ready' ? '文件可用' : rule.status === 'missing' && '文件缺失',
    rule.onTimeline === 'yes' ? '已上轨' : rule.onTimeline === 'no' && '未上轨',
    rule.binId === UNFILED_MEDIA_BIN
      ? '未归类'
      : rule.binId && (paths.find(({ id }) => id === rule.binId)?.path ?? '素材箱已移除'),
    rule.tag && '标签「' + rule.tag + '」',
    rule.favorite && '只看收藏',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <form
      className="media-catalog-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (locked || confirming) return;
        const id = collection?.id ?? crypto.randomUUID();
        const message = onEdit({ type: 'saveCollection', id, name, filter: rule });
        setError(message);
        if (!message) {
          setName(name.trim());
          setReplaceRule(false);
          onSaved(id);
        }
      }}
    >
      <label className="media-catalog-field">
        智能集合名称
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
      {collection && (
        <CheckboxInput
          label="用当前筛选更新规则"
          value={replaceRule}
          disabled={locked || confirming}
          onChange={(value) => {
            setReplaceRule(value);
            setError(undefined);
          }}
        />
      )}
      <p className="media-catalog-rule">
        <strong>集合条件</strong>
        <span>{summary || '全部素材'}</span>
        <small>素材和时间线变化后，集合会按这些条件重新筛选。</small>
      </p>
      {error && (
        <p className="ui-field-error" role="alert">
          {error}
        </p>
      )}
      {collection && confirming ? (
        <div className="media-catalog-confirm">
          <p role="alert">删除此集合只清除保存的筛选条件，保留素材组织。</p>
          <div className="media-catalog-editor-actions">
            <Button size="sm" variant="secondary" label="取消删除" onClick={() => setConfirming(false)} />
            <Button
              size="sm"
              variant="destructive"
              label="确认删除智能集合"
              disabled={locked}
              onClick={() => {
                const message = onEdit({ type: 'deleteCollection', id: collection.id });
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
            label="保存集合"
            disabled={locked || !name.trim()}
          />
          {collection && (
            <Button
              size="sm"
              variant="ghost"
              label="删除智能集合"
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
