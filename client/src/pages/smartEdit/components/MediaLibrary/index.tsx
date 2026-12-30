// 工程素材库。按名称、类型和已有台词挑选素材，滑看源帧并标记上轨区间。
import { Fragment, useEffect, useLayoutEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Button, Icon, IconButton, Input } from '@/components/ui';
import {
  emptyMediaCatalogFilter,
  filterMediaCatalog,
  getMediaCatalogEntry,
  hasMediaCatalogFilter,
  MEDIA_CATALOG_LIMITS,
  type MediaCatalogFilter,
} from '@/domain/mediaCatalog';
import SceneSearch from '@/pages/smartEdit/components/MediaLibrary/components/SceneSearch';
import MediaCatalog from '@/pages/smartEdit/components/MediaLibrary/components/MediaCatalog';
import MediaCard from '@/pages/smartEdit/components/MediaLibrary/components/MediaCard';
import SourceControls from '@/pages/smartEdit/components/MediaLibrary/components/SourceControls';
import {
  availableMedia,
  libraryItems,
  searchLibrary,
} from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import {
  markSource,
  sourceFrames,
  type SourceCursor,
  type SourcePreview,
  type SourceSelection,
} from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import './style.css';

type MediaLibraryProps = {
  app: EditorController;
  locked: boolean;
  playheadFrame: number;
  reveal?: { slot: string; frame: number };
  onRevealed?: () => void;
  onAdd: (slot: string) => void;
  onReference: (slot: string) => void;
  onPreview: (frame?: SourcePreview) => void;
  selected?: SourceSelection;
  onSelect: (selection?: SourceSelection) => void;
  onMonitor: (selection: SourceSelection) => void;
};

const initialFilter = emptyMediaCatalogFilter();

export default function MediaLibrary(props: MediaLibraryProps) {
  const { editorProject, timelineBook } = props.app;
  return <LibraryBrowser key={editorProject.generation + ':' + timelineBook.activeId} {...props} />;
}

function LibraryBrowser({
  app,
  locked,
  onAdd,
  onReference,
  playheadFrame,
  onPreview,
  selected,
  onSelect,
  onMonitor,
  reveal,
  onRevealed,
}: MediaLibraryProps) {
  const root = useRef<HTMLElement>(null);
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [filter, setFilter] = useState(initialFilter);
  const [organizing, setOrganizing] = useState(false);
  const [organizationIds, setOrganizationIds] = useState<string[]>([]);
  const [cursor, setCursor] = useState<SourceCursor & { slot: string; assetId: string }>();
  const items = useMemo(() => libraryItems(app.assets, app.timeline), [app.assets, app.timeline]);
  const fps = app.timeline?.fps ?? 30;
  useLayoutEffect(() => setCursor(undefined), [fps]);
  const words = app.speech?.words;
  const filtered = useMemo(
    () => searchLibrary(filterMediaCatalog(items, app.mediaCatalog, filter), filter, app.assets, words, fps),
    [items, filter, app.assets, app.mediaCatalog, words, fps]
  );
  const filtering = hasMediaCatalogFilter(filter);
  const selection =
    selected &&
    filtered.some(
      ({ item }) =>
        item.id === selected.slot &&
        item.status === 'ready' &&
        item.assetId === selected.assetId &&
        sourceFrames(app.assets[item.id], fps) >= selected.end
    )
      ? selected
      : undefined;

  function select(slot: string, frame: number, point?: 'i' | 'o' | 'clear') {
    const asset = app.assets[slot];
    if (locked || !availableMedia(asset)) return;
    const frames = sourceFrames(asset, fps);
    if (!frames) return;
    const previous = selection?.slot === slot ? selection : { start: 0, end: frames };
    const range =
      point === 'clear'
        ? { start: 0, end: frames }
        : point
          ? markSource(previous, point, frame, frames)
          : previous;
    onSelect({ ...range, frame, slot, assetId: asset.asset_id });
    if (!point || cursor?.precise !== false || cursor.slot !== slot) {
      setCursor({ slot, frame, assetId: asset.asset_id, precise: true });
    }
  }

  useLayoutEffect(() => {
    if (!reveal) return;
    const id = app.assets[reveal.slot]?.asset_id;
    const item = items.find((item) => item.assetId === id && item.status === 'ready');
    if (item && !locked && sourceFrames(app.assets[item.id], fps)) {
      setFilter(initialFilter);
      select(item.id, reveal.frame, 'clear');
    } else onRevealed?.();
  }, [reveal]);
  useLayoutEffect(() => {
    if (!reveal || !selection || selection.assetId !== app.assets[reveal.slot]?.asset_id) return;
    root.current?.querySelector('[data-selected=true]')?.scrollIntoView({ block: 'nearest' });
    onRevealed?.();
  }, [reveal, selection]);

  function close() {
    onSelect(undefined);
    setCursor(undefined);
  }

  // 鼠标尚未点击时也可标记。离开素材后只在选段区内接收快捷键，保留输入法、搜索和时间线快捷键。
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    if (key !== 'i' && key !== 'o' && key !== 'escape') return;
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      target.closest(
        'textarea, select, input:not([type="range"]), [contenteditable="true"], [role="textbox"]'
      ) ||
      target.ownerDocument.querySelector(
        'dialog[open], [role="dialog"], [role="alertdialog"], [data-popup-layer]'
      )
    )
      return;
    const hovering = cursor && !cursor.precise;
    if (!hovering && !root.current?.contains(target)) return;
    const source = hovering ? cursor : selection;
    if (!source || app.assets[source.slot]?.asset_id !== source.assetId) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'escape') close();
    else select(source.slot, source.frame, key);
  });
  useEffect(() => {
    if (locked) setCursor(undefined);
  }, [locked]);

  const listening = !locked && Boolean(selection || cursor);
  useEffect(() => {
    const owner = root.current?.ownerDocument;
    if (!listening || !owner) return;
    const keydown = (event: KeyboardEvent) => shortcut(event);
    owner.addEventListener('keydown', keydown, true);
    return () => owner.removeEventListener('keydown', keydown, true);
  }, [listening]);

  function changeFilter(next: Partial<MediaCatalogFilter>) {
    setCursor(undefined);
    setFilter({ ...filter, ...next });
  }

  return (
    <section
      className="media-library"
      aria-label="工程素材库"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setCursor(undefined);
      }}
    >
      <div className="media-library-heading">
        <strong>工程素材</strong>
        <span role="status">
          {filtering ? filtered.length + ' / ' : ''}
          {items.length} 项
        </span>
        <div className="media-library-layout" role="group" aria-label="素材布局">
          <IconButton
            label="双列缩略图"
            size="sm"
            variant="ghost"
            aria-pressed={layout === 'grid'}
            icon={<Icon name="film" />}
            onClick={() => setLayout('grid')}
          />
          <IconButton
            label="列表"
            size="sm"
            variant="ghost"
            aria-pressed={layout === 'list'}
            icon={<Icon name="list" />}
            onClick={() => setLayout('list')}
          />
        </div>
      </div>
      <div className="media-library-search">
        <Icon name="search" size={15} />
        <Input
          aria-label="搜索工程素材"
          placeholder={words?.length ? '搜索名称或转写台词' : '搜索素材名称'}
          title={words?.length ? '加引号只搜台词，也可输入名称和“台词”' : '搜索素材名称'}
          type="search"
          maxLength={MEDIA_CATALOG_LIMITS.query}
          value={filter.query}
          onChange={(event) => changeFilter({ query: event.target.value })}
        />
        {filtering && (
          <Button
            variant="bare"
            aria-label="清除筛选"
            label="重置"
            onClick={() => changeFilter(initialFilter)}
          />
        )}
      </div>
      <div className="media-library-filters" role="group" aria-label="素材筛选">
        <select
          aria-label="素材类型"
          value={filter.kind}
          onChange={(event) => {
            const kind = event.target.value;
            if (kind === 'all' || kind === 'video' || kind === 'audio' || kind === 'image')
              changeFilter({ kind });
          }}
        >
          <option value="all">类型</option>
          <option value="video">视频</option>
          <option value="audio">音频</option>
          <option value="image">图片</option>
        </select>
        <select
          aria-label="素材状态"
          value={filter.status}
          onChange={(event) => {
            const status = event.target.value;
            if (status === 'all' || status === 'ready' || status === 'missing') changeFilter({ status });
          }}
        >
          <option value="all">状态</option>
          <option value="ready">可用</option>
          <option value="missing">缺失</option>
        </select>
        <select
          aria-label="上轨状态"
          value={filter.onTimeline}
          onChange={(event) => {
            const onTimeline = event.target.value;
            if (onTimeline === 'all' || onTimeline === 'yes' || onTimeline === 'no')
              changeFilter({ onTimeline });
          }}
        >
          <option value="all">使用情况</option>
          <option value="yes">已上轨</option>
          <option value="no">未上轨</option>
        </select>
      </div>
      <SceneSearch
        key={JSON.stringify([
          app.editorProject.workspaceId,
          fps,
          items.map((item) => [item.id, item.assetId, item.status, item.duration]),
        ])}
        app={app}
        items={items}
        locked={locked}
        onOpen={(selection) => {
          setFilter(initialFilter);
          setCursor(undefined);
          onMonitor(selection);
        }}
      />
      <MediaCatalog
        catalog={app.mediaCatalog}
        items={items}
        locked={locked}
        filter={filter}
        onFilterChange={changeFilter}
        onChange={app.setMediaCatalog}
        selectedAssetIds={organizing ? organizationIds : selection ? [selection.assetId] : []}
      />
      {!!items.length && (
        <div className="media-library-organize">
          <Button
            size="sm"
            variant="ghost"
            label={organizing ? '结束批量整理' : '批量整理'}
            aria-pressed={organizing}
            disabled={locked}
            onClick={() => {
              setOrganizing(!organizing);
              setOrganizationIds([]);
            }}
          />
          {organizing && <span role="status">已选 {organizationIds.length} 项</span>}
        </div>
      )}
      {!filtered.length ? (
        <div className="media-library-empty">
          <Icon name={items.length ? 'search' : 'film'} size={24} />
          <strong>{items.length ? '没有匹配的素材' : '还没有素材'}</strong>
          <span>
            {items.length ? '换个关键词或重置筛选条件。' : '导入视频、音频或图片后，在这里挑选镜头。'}
          </span>
        </div>
      ) : (
        <>
          <small className="media-library-tip">滑看源帧 · 单击选段 · I 入点 / O 出点</small>
          <div
            className="media-library-list"
            data-layout={layout}
            onPointerLeave={() => setCursor(undefined)}
          >
            {filtered.map(({ item, matches }) => {
              const slot = item.id;
              const current = selection?.slot === slot ? selection : undefined;
              const active =
                cursor?.slot === slot && cursor.assetId === item.assetId && !locked ? cursor : undefined;
              return (
                <Fragment key={slot + ':' + item.assetId}>
                  <MediaCard
                    fps={fps}
                    item={item}
                    asset={app.assets[slot]}
                    organization={getMediaCatalogEntry(app.mediaCatalog, item.assetId)}
                    organize={
                      organizing && item.assetId
                        ? {
                            selected: organizationIds.includes(item.assetId),
                            toggle: (checked) => {
                              const id = item.assetId;
                              if (!id) return;
                              setOrganizationIds((previous) =>
                                checked
                                  ? [...new Set([...previous, id])]
                                  : previous.filter((value) => value !== id)
                              );
                            },
                          }
                        : undefined
                    }
                    locked={locked}
                    matches={matches}
                    selection={current}
                    cursor={active}
                    onAdd={onAdd}
                    onReference={onReference}
                    onPreview={onPreview}
                    onSelect={(frame) => select(slot, frame)}
                    onSkim={(frame) => {
                      if (frame === undefined || !item.assetId) setCursor(undefined);
                      else if (frame !== active?.frame)
                        setCursor({ slot, frame, assetId: item.assetId, precise: false });
                    }}
                  />
                  {current && (
                    <>
                      <Button
                        className="media-monitor-launch"
                        size="sm"
                        variant="secondary"
                        disabled={locked}
                        icon={<Icon name="film" size={14} />}
                        label="在源监视器打开"
                        onClick={() => onMonitor(current)}
                      />
                      <SourceControls
                        app={app}
                        selection={current}
                        playheadFrame={playheadFrame}
                        locked={locked}
                        scrollOnOpen={active?.precise !== false}
                        onSeek={(frame) => select(slot, frame)}
                        onMark={(point) => select(slot, current.frame, point)}
                        onClose={close}
                        onEndPreview={() => setCursor(undefined)}
                      />
                    </>
                  )}
                </Fragment>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
