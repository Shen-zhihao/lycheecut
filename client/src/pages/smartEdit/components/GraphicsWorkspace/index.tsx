// 管理独立图文的添加、选择与图层顺序，属性编辑只写回当前时间线。
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Icon, IconButton } from '@/components/ui';
import { emptyTimeline, timelineLimits, type TimelineGraphic } from '@/domain/timeline';
import { useBindings } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import GraphicImageDialog from '@/pages/smartEdit/components/GraphicsWorkspace/components/GraphicImageDialog';
import GraphicProperties from '@/pages/smartEdit/components/GraphicsWorkspace/components/GraphicProperties';
import GraphicTiming from '@/pages/smartEdit/components/GraphicsWorkspace/components/GraphicTiming';
import GraphicMotion from '@/pages/smartEdit/components/GraphicsWorkspace/components/GraphicMotion';
import {
  createGraphic,
  editGraphics,
  graphicImages,
  graphicLimit,
  markGraphic,
  type GraphicChange,
  type GraphicEdit,
  type GraphicPreset,
} from '@/pages/smartEdit/components/GraphicsWorkspace/lib/graphicEdits';
import './style.css';

interface GraphicsWorkspaceProps {
  app: EditorController;
  selected: string | undefined;
  onSelect: (id?: string, frame?: number) => void;
  writing: boolean;
  setWriting: (enabled: boolean) => void;
  playheadFrame: number;
  locked: boolean;
}

const presets = [
  ['title', '标题'],
  ['price', '价格牌'],
  ['badge', '角标'],
  ['rectangle', '矩形'],
  ['ellipse', '椭圆'],
] as const;

export default function GraphicsWorkspace(props: GraphicsWorkspaceProps) {
  const { app } = props;
  const scope = JSON.stringify([app.editorProject.generation, app.timelineBook.activeId]);
  return <GraphicsPanel key={scope} {...props} />;
}

function GraphicsPanel({
  app,
  selected,
  onSelect,
  playheadFrame,
  locked,
  writing,
  setWriting,
}: GraphicsWorkspaceProps) {
  const [picker, setPicker] = useState<'add' | 'replace'>();
  const bindings = useBindings();
  const selectedLayer = useRef<HTMLButtonElement>(null);
  const { assets, timeline, setTimeline } = app;
  const graphics = timeline?.graphics ?? [];
  const fps = timeline?.fps ?? 30;
  const maximum = timelineLimits.projectSeconds * fps;
  const index = graphics.findIndex((graphic) => graphic.id === selected);
  const graphic = graphics[index];
  const images = useMemo(() => graphicImages(assets), [assets]);
  const full = graphics.length >= graphicLimit;
  const canAdd =
    !locked && !full && Number.isSafeInteger(playheadFrame) && playheadFrame >= 0 && playheadFrame < maximum;

  useLayoutEffect(() => setPicker(undefined), [selected, locked]);
  useLayoutEffect(() => {
    const row = selectedLayer.current;
    const list = row?.parentElement;
    if (!row || !list) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [selected, index, graphics.length]);

  function write(edit: GraphicEdit) {
    if (locked) return;
    if (edit.type === 'remove' && timeline) {
      try {
        const remaining = editGraphics(graphics, edit);
        const result = { ...timeline };
        if (remaining.length) result.graphics = remaining;
        else delete result.graphics;
        setTimeline((current) => (current === timeline ? result : current));
        onSelect();
      } catch (reason) {
        app.setError(reason instanceof Error ? reason.message : '无法解除图层关联。');
      }
      return;
    }
    setTimeline((current) => {
      if (!current && edit.type !== 'add') return current;
      const base = current ?? emptyTimeline(fps);
      const next = editGraphics(base.graphics, edit);
      if (next === base.graphics) return current;
      const updated = { ...base };
      if (next.length) updated.graphics = next;
      else delete updated.graphics;
      return updated;
    });
  }
  function add(preset: GraphicPreset) {
    if (!canAdd) return;
    const next = createGraphic(preset, crypto.randomUUID(), playheadFrame, fps);
    if (!next) return;
    write({ type: 'add', graphic: next });
    onSelect(next.id);
  }
  function change(update: GraphicChange) {
    if (graphic) write({ type: 'update', id: graphic.id, change: update });
  }
  function graphicName(item: TimelineGraphic) {
    if (item.kind === 'text') return item.text.replaceAll('\n', ' ');
    if (item.kind === 'shape') return item.shape === 'ellipse' ? '椭圆' : '矩形';
    const asset = assets[item.asset];
    return asset?.kind === 'image' && availableMedia(asset) ? asset.name : '图片已离线';
  }

  return (
    <section
      className="graphics-workspace"
      aria-label="图文对象"
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        if (
          locked ||
          event.defaultPrevented ||
          !event.currentTarget.contains(target) ||
          !target.closest('button') ||
          target.closest('[role="combobox"]')
        )
          return;
        if (matchesKey(bindings.remove, event) || matchesKey(bindings.split, event)) {
          event.stopPropagation();
          return;
        }
        const point = matchesKey('i', event) ? 'in' : matchesKey('o', event) ? 'out' : undefined;
        if (!point || !graphic) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) change((current) => markGraphic(current, point, playheadFrame, maximum));
      }}
    >
      <div className="graphic-heading">
        <strong>添加图文</strong>
        <small>
          {graphics.length} / {graphicLimit}
        </small>
      </div>
      <div className="graphic-grid graphic-grid-three">
        {presets.map(([preset, label]) => (
          <Button
            key={preset}
            size="sm"
            aria-label={'添加' + label}
            disabled={!canAdd}
            onClick={() => add(preset)}
          >
            {label}
          </Button>
        ))}
        <Button
          size="sm"
          aria-label="添加图片"
          disabled={!canAdd || !images.length}
          onClick={() => setPicker('add')}
        >
          图片
        </Button>
      </div>
      {locked ? (
        <p className="graphic-note" role="status">
          当前工程暂不可编辑。
        </p>
      ) : full ? (
        <p className="graphic-note" role="status">
          已达 64 个图文上限，请先删除不需要的图文。
        </p>
      ) : !canAdd ? (
        <p className="graphic-note" role="status">
          请将播放头移至 120 分钟以内。
        </p>
      ) : (
        !images.length && <p className="graphic-note">请先在素材库导入图片，再添加图片图层。</p>
      )}
      {graphics.length ? (
        <div className="graphic-layer-list" role="group" aria-label="图层（上层在前）">
          {graphics
            .slice()
            .reverse()
            .map((item) => {
              const label = graphicName(item);
              return (
                <Button
                  variant="bare"
                  className="graphic-layer"
                  key={item.id}
                  ref={item.id === selected ? selectedLayer : undefined}
                  disabled={locked}
                  aria-pressed={item.id === selected}
                  title={label}
                  onClick={() => onSelect(item.id)}
                >
                  <Icon
                    name={
                      item.disabled
                        ? 'eyeOff'
                        : item.kind === 'text'
                          ? 'text'
                          : item.kind === 'image'
                            ? 'file'
                            : 'layers'
                    }
                    size={15}
                  />
                  <span>{label}</span>
                  <small>
                    {item.parentId && <Icon name="link" size={12} />}
                    {item.disabled ? '隐藏' : item.start + ' 帧'}
                  </small>
                </Button>
              );
            })}
        </div>
      ) : (
        <p className="graphic-note">新图文从播放头开始，默认显示 3 秒。</p>
      )}
      {graphic ? (
        <>
          <div className="graphic-actions">
            <IconButton
              label={graphic.disabled ? '显示图文' : '隐藏图文'}
              icon={<Icon name={graphic.disabled ? 'eyeOff' : 'eye'} />}
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => change((current) => ({ ...current, disabled: !current.disabled }))}
            />
            <Button
              size="sm"
              disabled={locked || index === graphics.length - 1}
              aria-label="上移一层"
              onClick={() => write({ type: 'move', id: graphic.id, direction: 1 })}
            >
              上移
            </Button>
            <Button
              size="sm"
              disabled={locked || index === 0}
              aria-label="下移一层"
              onClick={() => write({ type: 'move', id: graphic.id, direction: -1 })}
            >
              下移
            </Button>
            <IconButton
              label="删除图文"
              size="sm"
              variant="destructive"
              icon={<Icon name="trash" />}
              disabled={locked}
              onClick={() => write({ type: 'remove', id: graphic.id })}
            />
          </div>
          {graphic.kind === 'image' && (
            <div className="graphic-heading">
              <span className="graphic-image-name" title={graphicName(graphic)}>
                {graphicName(graphic)}
              </span>
              <Button size="sm" disabled={locked || !images.length} onClick={() => setPicker('replace')}>
                更换图片
              </Button>
            </div>
          )}
          <GraphicProperties
            key={'properties-' + graphic.id}
            graphic={graphic}
            locked={locked}
            change={change}
          />
          <GraphicMotion
            key={'motion-' + graphic.id}
            graphic={graphic}
            graphics={graphics}
            locked={locked}
            writing={writing}
            setWriting={setWriting}
            change={change}
            nameOf={graphicName}
            playheadFrame={playheadFrame}
            locate={(frame) => onSelect(graphic.id, graphic.start + frame)}
          />
          {graphic.motionPath?.length && (
            <div className="graphic-note">
              含 {graphic.motionPath.length} 个路径点
              <Button
                size="sm"
                variant="secondary"
                label="清除路径"
                disabled={locked}
                onClick={() =>
                  change((current) => {
                    const next = { ...current };
                    delete next.motionPath;
                    return next;
                  })
                }
              />
            </div>
          )}
          <GraphicTiming
            key={'timing-' + graphic.id}
            graphic={graphic}
            maximum={maximum}
            playheadFrame={playheadFrame}
            locked={locked}
            change={change}
          />
        </>
      ) : (
        graphics.length > 0 && <p className="graphic-note">选择图层以修改内容、位置和显示时间。</p>
      )}
      {picker && !locked && (picker === 'add' ? canAdd : graphic?.kind === 'image') && (
        <GraphicImageDialog
          images={images}
          assets={assets}
          replacing={picker === 'replace'}
          onClose={() => setPicker(undefined)}
          onCommit={(asset) => {
            if (picker === 'add') add({ asset });
            else
              change((current) =>
                current.kind === 'image' && current.asset !== asset ? { ...current, asset } : current
              );
            setPicker(undefined);
          }}
        />
      )}
    </section>
  );
}
