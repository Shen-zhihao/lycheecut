// 绑定同工程图文父级，并在子层局部帧上编辑独立的画布位移路径。
import { useMemo, useState } from 'react';
import { Button, Icon, IconButton, Selector, Switch } from '@/components/ui';
import { bindGraphic, graphicPose, motionAt, type TimelineGraphic } from '@/domain/timeline';
import { InspectorSection } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import GraphicNumber from '@/pages/smartEdit/components/GraphicsWorkspace/components/GraphicNumber';
import {
  setMotionPoint,
  removeMotionPoint,
  type GraphicChange,
} from '@/pages/smartEdit/components/GraphicsWorkspace/lib/graphicEdits';
import './style.css';

interface MotionProps {
  graphic: TimelineGraphic;
  graphics: TimelineGraphic[];
  playheadFrame: number;
  locked: boolean;
  writing: boolean;
  setWriting: (enabled: boolean) => void;
  change: (update: GraphicChange) => void;
  nameOf: (layer: TimelineGraphic) => string;
  locate: (frame: number) => void;
}

export default function GraphicMotion({
  graphic,
  graphics,
  locked,
  playheadFrame,
  writing,
  setWriting,
  change,
  nameOf,
  locate,
}: MotionProps) {
  const [issue, setIssue] = useState('');
  const frame = Math.min(graphic.duration - 1, Math.max(0, playheadFrame - graphic.start));
  const list = graphic.motionPath ?? [];
  const current = list.find((point) => point.frame === frame);
  const offset = motionAt(list, frame);
  const blocked = locked || (!current && list.length >= 32);
  const candidates = useMemo(
    () =>
      graphics
        .filter((layer) => layer !== graphic)
        .map((item) => {
          try {
            bindGraphic(graphics, graphic, item.id, graphic.start);
            return { item, disabled: false };
          } catch {
            return { item, disabled: true };
          }
        }),
    [graphic, graphics]
  );
  const parent = graphics.find((item) => item.id === graphic.parentId);
  function bind(id: string) {
    try {
      const next = bindGraphic(graphics, graphic, id || undefined, graphic.start + frame);
      setIssue('');
      change((layer) => (layer === graphic ? next : layer));
    } catch (error) {
      setIssue(error instanceof Error ? error.message : '当前图层无法关联。');
    }
  }
  function write(x: number, y: number) {
    if (blocked) return;
    change((layer) => setMotionPoint(layer, { frame, x, y }));
  }
  const position = graphicPose(graphics, graphic, graphic.start + frame);
  const previous = list.filter((point) => point.frame < frame).at(-1);
  const next = list.find((point) => point.frame > frame && point.frame < graphic.duration);
  return (
    <InspectorSection title="父级与路径" marked={!!parent || !!list.length} expanded>
      <div className="graphic-motion">
        <Selector
          label="父级图层"
          value={graphic.parentId ?? ''}
          disabled={locked || !candidates.length}
          size="sm"
          options={[
            { label: '独立图层', value: '' },
            ...candidates.map(({ item, disabled }) => ({
              value: item.id,
              label: nameOf(item),
              description: '图层 ' + (graphics.indexOf(item) + 1),
              disabled,
            })),
          ]}
          onChange={bind}
        />
        {parent && (
          <div className="graphic-heading">
            <small>
              {position.disabled ? '父级已隐藏' : '合成不透明度 ' + Number(position.opacity.toFixed(1)) + '%'}
            </small>
            <Button size="sm" variant="ghost" disabled={locked} label="解除关联" onClick={() => bind('')} />
          </div>
        )}
        {issue && <p role="alert">{issue}</p>}
        <Switch label="画布写入路径" value={writing} disabled={locked} onChange={setWriting} />
        <div className="graphic-path-tools">
          <IconButton
            size="sm"
            variant="ghost"
            label="上一图文路径点"
            icon={<Icon name="prevEdit" size={14} />}
            disabled={locked || !previous}
            onClick={() => previous && locate(previous.frame)}
          />
          <Button
            size="sm"
            variant={current ? 'secondary' : 'primary'}
            disabled={blocked}
            icon={<Icon name={current ? 'min' : 'plus'} size={13} />}
            label={current ? '删除路径点' : '添加路径点'}
            onClick={() =>
              current ? change((layer) => removeMotionPoint(layer, frame)) : write(offset.x, offset.y)
            }
          />
          <IconButton
            size="sm"
            variant="ghost"
            label="下一图文路径点"
            icon={<Icon name="nextEdit" size={14} />}
            disabled={locked || !next}
            onClick={() => next && locate(next.frame)}
          />
        </div>
        <div className="graphic-heading">
          <GraphicNumber
            label="路径帧"
            integer
            min={0}
            max={graphic.duration - 1}
            value={frame}
            disabled={locked}
            onCommit={locate}
          />
          <small>{list.length} / 32 点</small>
        </div>
        <div className="graphic-grid">
          <GraphicNumber
            label="路径 X"
            value={Number(offset.x.toFixed(3))}
            min={-100}
            max={100}
            disabled={blocked}
            onCommit={(x) => write(x, offset.y)}
          />
          <GraphicNumber
            label="路径 Y"
            value={Number(offset.y.toFixed(3))}
            min={-100}
            max={100}
            disabled={blocked}
            onCommit={(y) => write(offset.x, y)}
          />
        </div>
        {!!list.length && (
          <div className="graphic-path-list" role="group" aria-label="图文路径点">
            {list.map((point) => (
              <Button
                key={point.frame}
                size="sm"
                variant="ghost"
                disabled={locked || point.frame >= graphic.duration}
                aria-pressed={point === current}
                aria-label={'定位图文路径点 ' + point.frame}
                onClick={() => locate(point.frame)}
              >
                {point.frame}
              </Button>
            ))}
          </div>
        )}
        {list.length === 32 && !current && <small role="status">已达 32 点，请先删除一个路径点。</small>}
      </div>
    </InspectorSection>
  );
}
