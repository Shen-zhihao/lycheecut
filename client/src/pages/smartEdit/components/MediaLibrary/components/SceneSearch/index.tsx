// 按当前工作区复用镜头索引，命中后按源时钟打开可上轨的区间。
import { useState } from 'react';
import { Button, Icon, Input } from '@/components/ui';
import { publicScene, type IndexedScene, type SceneHit } from '@/domain/visualIntelligence';
import type { MediaLibraryItem } from '@/domain/mediaLibrary';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { visualAnalysis } from '@/pages/smartEdit/lib/visualAnalysis';
import { useVisionTask } from '@/pages/smartEdit/hooks/useVisionTask';
import VisionProgress from '@/pages/smartEdit/components/VisionProgress';
import MediaVisuals from '@/pages/smartEdit/components/MediaVisuals';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import type { SourceSelection } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import './style.css';

type SceneSearchProps = {
  app: EditorController;
  items: MediaLibraryItem[];
  locked: boolean;
  onOpen: (selection: SourceSelection) => void;
};
export default function SceneSearch({ app, items, locked, onOpen }: SceneSearchProps) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<IndexedScene[]>([]);
  const [matches, setMatches] = useState<{ text: string; rows: SceneHit[] }>();
  const [limit, setLimit] = useState(6);
  const { progress, run, cancel, error } = useVisionTask();
  const fps = app.timeline?.fps ?? 30;
  const sources = items.flatMap((item) => {
    const asset = app.assets[item.id];
    return availableMedia(asset) && asset.kind !== 'audio' ? [{ assetId: item.id, asset }] : [];
  });
  const disabled = locked || !!progress;
  function analyze() {
    if (disabled || !sources.length) return;
    void run(
      (work) => visualAnalysis(app, work, (analysis) => analysis.index(sources)),
      (rows) => {
        setIndex(rows);
        setMatches(undefined);
        setLimit(6);
      }
    );
  }
  function search() {
    const text = query.trim();
    if (disabled || !text || !index.length) return;
    void run(
      (work) => visualAnalysis(app, work, (analysis) => analysis.search(index, text)),
      (rows) => {
        setMatches({ text, rows });
        setLimit(6);
      }
    );
  }
  const visible = matches?.rows ?? index.slice(0, limit).map(publicScene);
  return (
    <section className="scene-search" data-editor-shortcuts="off" aria-label="素材画面分析">
      <Button
        size="sm"
        disabled={!!progress}
        variant="ghost"
        aria-expanded={expanded}
        icon={<Icon name={expanded ? 'chevD' : 'chevR'} />}
        onClick={() => setExpanded(!expanded)}
      >
        AI 场景与语义搜索
      </Button>
      {expanded && (
        <div className="scene-search-body">
          {!sources.length ? (
            <p>请先导入可用的视频或图片。</p>
          ) : (
            <>
              <div className="scene-search-line">
                <span>
                  {index.length ? '已分析 ' + index.length + ' 个镜头' : sources.length + ' 项可用素材'}
                </span>
                <Button size="sm" disabled={disabled} onClick={analyze}>
                  {index.length ? '更新分析' : '分析素材画面'}
                </Button>
              </div>
              {!index.length ? (
                <p>
                  中文图文模型约 191
                  MB，按需下载。素材和检索词仅在本机处理。重开工程后点「分析素材画面」，会复用当前工作区的有效索引，单独分析新增或变更的素材。
                </p>
              ) : (
                <>
                  <div className="scene-search-line">
                    <Input
                      type="search"
                      maxLength={120}
                      aria-label="按画面语义搜索"
                      placeholder="如 海边的夕阳"
                      value={query}
                      disabled={disabled}
                      onChange={(e) => {
                        setQuery(e.target.value);
                        if (!e.target.value.trim()) setMatches(undefined);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          search();
                        }
                      }}
                    />
                    <Button variant="primary" size="sm" disabled={!query.trim() || disabled} onClick={search}>
                      查找画面
                    </Button>
                  </div>
                  {matches && (
                    <div className="scene-search-line">
                      <span role="status">
                        「{matches.text}」 · {matches.rows.length} 处
                      </span>
                      <Button
                        size="sm"
                        variant="bare"
                        onClick={() => {
                          setQuery('');
                          setMatches(undefined);
                          setLimit(6);
                        }}
                      >
                        查看全部
                      </Button>
                    </div>
                  )}
                  {matches && !matches.rows.length && <p role="status">没有关联画面，请换个描述。</p>}
                  <div className="scene-hits">
                    {visible.slice(0, limit).map((hit) => {
                      const { assetId: slot, startFrame, endFrame, posterFrame, labels, score } = hit;
                      const asset = app.assets[slot];
                      if (!availableMedia(asset)) return null;
                      const tag = labels.join(' · ') || '待复核画面';
                      const range = frameTime(startFrame, fps) + ' – ' + frameTime(endFrame, fps);
                      return (
                        <button
                          type="button"
                          className="scene-hit"
                          key={slot + ':' + startFrame}
                          disabled={disabled}
                          aria-label={'定位镜头 ' + asset.name + ' ' + tag + ' ' + range}
                          onClick={() =>
                            onOpen({
                              slot,
                              assetId: asset.asset_id,
                              frame: posterFrame,
                              start: startFrame,
                              end: endFrame,
                            })
                          }
                        >
                          <span className="scene-thumbnail">
                            <MediaVisuals
                              item={{
                                asset,
                                id: slot,
                                name: asset.name,
                                start: 0,
                                end: 1 / fps,
                                offset: asset.kind === 'image' ? 0 : posterFrame / fps,
                              }}
                              start={0}
                              end={1 / fps}
                              px={48 * fps}
                              kind="video"
                              enabled
                              paused={disabled}
                            />
                          </span>
                          <span>
                            <strong>{tag}</strong>
                            <small>{asset.name}</small>
                            <small>{range}</small>
                            {score !== undefined && <small>相似度 {score.toFixed(2)}</small>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {limit < (matches?.rows.length ?? index.length) && (
                    <Button size="sm" onClick={() => setLimit(limit + 6)}>
                      更多镜头
                    </Button>
                  )}
                  <p>标签和切点由抽帧估算。点击镜头可在源监视器复查并调整入出点。</p>
                </>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {progress && <VisionProgress title="正在分析素材画面" progress={progress} onCancel={cancel} />}
    </section>
  );
}
