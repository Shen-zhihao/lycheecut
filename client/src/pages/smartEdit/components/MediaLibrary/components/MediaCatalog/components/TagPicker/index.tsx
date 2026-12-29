// 从全量项目标签中查找候选，限制当前渲染数量，让大库也能直接输入定位。
import { useMemo, useState } from 'react';
import { Button, Input } from '@/components/ui';
import { mediaTagKey, type MediaCatalog } from '@/domain/mediaCatalog';

const visibleLimit = 30;

type TagPickerProps = {
  catalog: MediaCatalog;
  tag: string;
  onSelect: (tag: string) => void;
};

export default function TagPicker({ catalog, tag, onSelect }: TagPickerProps) {
  const [query, setQuery] = useState('');
  const tags = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const { tags } of Object.values(catalog.entries)) {
      for (const label of tags) {
        const key = mediaTagKey(label);
        if (!byKey.has(key)) byKey.set(key, label);
      }
    }
    if (tag && !byKey.has(mediaTagKey(tag))) byKey.set(mediaTagKey(tag), tag);
    return [...byKey].sort((left, right) => left[1].localeCompare(right[1], 'zh-CN'));
  }, [catalog.entries, tag]);
  const queryKey = mediaTagKey(query.trim());
  const matches = queryKey ? tags.filter(([key]) => key.includes(queryKey)) : tags;

  return (
    <div className="media-catalog-tag-picker">
      <Input
        type="search"
        aria-label="搜索项目标签"
        placeholder="搜索项目标签"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      <div className="media-catalog-tag-results" role="group" aria-label="标签候选">
        <div className="media-catalog-tag-chips">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={!tag}
            label="所有标签"
            onClick={() => onSelect('')}
          />
          {matches.slice(0, visibleLimit).map(([key, label]) => (
            <Button
              key={key}
              size="sm"
              variant="secondary"
              aria-pressed={mediaTagKey(tag) === key}
              title={label}
              onClick={() => onSelect(label)}
            >
              <span>{label}</span>
            </Button>
          ))}
        </div>
        {matches.length > visibleLimit && (
          <small>匹配 {matches.length} 个标签。继续输入可定位更多标签。</small>
        )}
        {matches.length === 0 && <small>{queryKey ? '没有匹配的标签' : '工程里还没有标签'}</small>}
      </div>
    </div>
  );
}
