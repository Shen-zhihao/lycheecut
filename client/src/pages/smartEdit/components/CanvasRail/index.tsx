// 画布左栏展示主轨镜头和其余工程素材，筛选和布局仅影响当前导航。
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Icon, IconButton, Input } from '@/components/ui';
import { frameTime, type EditorPlayback } from '@/hooks/useEditorPlayback';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import MediaVisuals from '@/pages/smartEdit/components/MediaVisuals';
import {
  filterRailItems,
  railItems,
  type RailItem,
} from '@/pages/smartEdit/components/CanvasRail/lib/railItems';
import './style.css';

type RailProps = {
  app: EditorController;
  editing: MultitrackEditing;
  playback: EditorPlayback;
  locked: boolean;
  onOpen: (slot?: string) => void;
  onImport: () => void;
  canImport: boolean;
  onReview: () => void;
};

type Layout = 'large' | 'grid' | 'list';

export default function CanvasRail({
  app,
  editing,
  playback,
  locked,
  onOpen,
  onImport,
  canImport,
  onReview,
}: RailProps) {
  const { t } = editing;
  const [folded, setFolded] = useState(false);
  const [query, setQuery] = useState('');
  const [layout, setLayout] = useState<Layout>();
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const { shots, sources } = useMemo(
    () => railItems(t, app.assets, app.timeMap),
    [t, app.assets, app.timeMap]
  );
  const current = shots
    .filter(
      ({ clip }) =>
        !clip.disabled && clip.start <= editing.frame && clip.start + clip.duration > editing.frame
    )
    .at(-1);
  const visibleShots = useMemo(() => filterRailItems(shots, query), [shots, query]);
  const visibleSources = useMemo(() => filterRailItems(sources, query), [sources, query]);
  const count = visibleShots.length + visibleSources.length;
  const empty = !shots.length && !sources.length;
  const view = layout ?? ((visibleShots.length || visibleSources.length) > 3 ? 'grid' : 'large');

  useLayoutEffect(() => {
    setQuery('');
  }, [app.editorProject.generation, app.timelineBook.activeId]);

  useLayoutEffect(() => {
    if (!strip.current || folded) return;
    const selected = strip.current.querySelector<HTMLButtonElement>('[aria-current="true"]');
    if (selected) selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    else if (query) strip.current.scrollTop = 0;
  }, [current?.id, folded, query, view]);

  function clearSearch() {
    setQuery('');
    search.current?.focus();
  }

  function entry(item: RailItem) {
    const { clip, asset, name, start, end, frames, missing } = item;
    const time = frameTime(frames, t.fps);
    const duration =
      frames < t.fps ? frames + ' 帧' : frames >= 3600 * t.fps ? time.slice(0, 8) : time.slice(3, 8);
    const label = clip ? `镜头 ${Number(item.number)} · ${name}` : `打开素材库 · ${name}`;
    const active = !!clip && clip.id === current?.id;
    const audio = asset?.kind === 'audio';
    const image = asset?.kind === 'image';
    const type = image ? '图片' : audio ? '音频' : '视频';
    return (
      <button
        type="button"
        key={item.id}
        className={clip ? 'canvas-shot' : 'canvas-source'}
        title={frames ? label + ' · ' + time : label}
        aria-label={label}
        aria-description={
          [missing && '素材离线', clip?.disabled && '已禁用', frames > 0 && time].filter(Boolean).join(' ') ||
          undefined
        }
        aria-current={active ? 'true' : undefined}
        aria-pressed={clip ? editing.selectedIds.includes(clip.id) : undefined}
        disabled={locked && !!clip}
        onClick={() => {
          if (!clip) return onOpen(missing ? undefined : item.id);
          playback.command('pause');
          editing.setSelected(clip.id);
          if (playback.state.ready) playback.seek(Math.round(start * t.fps));
        }}
      >
        <span className="shot-image">
          <span className="shot-fallback" data-offline={missing}>
            <Icon name={missing ? 'alert' : image ? 'file' : audio ? 'volume' : 'video'} size={20} />
            <span>{missing ? '素材离线' : type}</span>
          </span>
          {!missing && (
            <MediaVisuals
              item={item}
              start={start}
              end={audio ? end : Math.min(end, start + 0.5)}
              px={1}
              kind={audio ? 'audio' : 'video'}
              compact
              poster={!audio}
              enabled={!locked && !folded}
              paused={playback.state.playing}
            />
          )}
          {clip?.disabled && <span className="shot-off">已禁用</span>}
        </span>
        <span className="shot-caption">
          <span className="shot-name" dir="auto">
            {name}
          </span>
          {clip && (
            <span className="shot-number">
              {active && <Icon name="play" size={11} />}
              {item.number}
            </span>
          )}
          {asset && <span className="shot-type">{type}</span>}
          {frames > 0 && <span className="shot-duration">{duration}</span>}
        </span>
      </button>
    );
  }

  const toggle = folded ? '展开镜头导航' : '收起镜头导航';
  return (
    <aside className="canvas-rail" aria-label="镜头导航" data-folded={folded} data-layout={view}>
      <header>
        <Button
          variant="ghost"
          className="rail-library"
          size="sm"
          aria-label="素材"
          title="打开素材库"
          onClick={() => onOpen()}
        >
          {folded ? (
            <Icon name="film" size={18} />
          ) : (
            <>
              <strong>素材</strong>
              <Icon name="chevR" size={14} />
            </>
          )}
        </Button>
        <Button
          variant="ghost"
          className="rail-import"
          size="sm"
          aria-label="导入素材"
          title="导入素材"
          disabled={locked || !canImport}
          onClick={onImport}
        >
          <Icon name="plus" size={16} />
          {!folded && '导入'}
        </Button>
        <IconButton
          className="rail-fold"
          size="sm"
          variant="ghost"
          label={toggle}
          title={toggle}
          icon={<Icon name={folded ? 'chevR' : 'back'} size={16} />}
          aria-expanded={!folded}
          aria-controls={id}
          onClick={() => setFolded((old) => !old)}
        />
      </header>
      {!folded && !empty && (
        <>
          <div className="rail-search">
            <Icon name="search" size={15} />
            <Input
              ref={search}
              type="search"
              placeholder="搜索素材"
              aria-label="搜索素材"
              aria-controls={id}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !query || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                clearSearch();
              }}
            />
            {query && (
              <IconButton
                label="清除搜索"
                size="sm"
                variant="ghost"
                icon={<Icon name="x" size={14} />}
                onClick={clearSearch}
              />
            )}
          </div>
          <div className="rail-toolbar">
            <span role="status">
              {query.trim()
                ? `${count} 项`
                : shots.length
                  ? `镜头 ${shots.length}`
                  : `素材 ${sources.length}`}
            </span>
            <div role="group" aria-label="镜头视图">
              {(
                [
                  ['large', '大图'],
                  ['grid', '网格'],
                  ['list', '列表'],
                ] as const
              ).map(([mode, label]) => (
                <Button
                  key={mode}
                  size="sm"
                  variant="ghost"
                  aria-pressed={view === mode}
                  aria-controls={id}
                  onClick={() => setLayout(mode)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        </>
      )}
      <div ref={strip} className="canvas-shots" id={id} hidden={folded}>
        {visibleShots.length > 0 && (
          <div className="rail-items" data-view={view}>
            {visibleShots.map(entry)}
          </div>
        )}
        {visibleSources.length > 0 && (
          <>
            {visibleShots.length > 0 && (
              <div className="rail-secondary">其他素材 {visibleSources.length}</div>
            )}
            <div className="rail-items" data-view={visibleShots.length && view === 'large' ? 'list' : view}>
              {visibleSources.map(entry)}
            </div>
          </>
        )}
        {!count && (
          <div className="rail-empty">
            <Icon name={empty ? 'film' : 'search'} size={24} />
            <strong>{empty ? '还没有素材' : '没有匹配的素材'}</strong>
            {empty ? (
              <span>可导入视频、图片或音频</span>
            ) : (
              <Button size="sm" variant="ghost" onClick={clearSearch}>
                显示全部
              </Button>
            )}
          </div>
        )}
      </div>
      <Button
        variant="ghost"
        className="rail-review"
        size="sm"
        aria-label="审片"
        title="审片"
        onClick={onReview}
      >
        <Icon name="eye" size={18} />
        {!folded && (
          <>
            <span>审片</span>
            <Icon name="chevR" size={15} />
          </>
        )}
      </Button>
    </aside>
  );
}
