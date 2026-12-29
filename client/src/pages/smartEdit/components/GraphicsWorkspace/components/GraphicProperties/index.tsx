// 当前图文的内容、样式和画布布局；文字允许输入法先完成组合，再校验与提交。
import { useLayoutEffect, useState } from 'react';
import { Button, Switch, Textarea } from '@/components/ui';
import type { TimelineGraphic } from '@/domain/timeline';
import GraphicColor from '@/pages/smartEdit/components/GraphicsWorkspace/components/GraphicColor';
import GraphicNumber from '@/pages/smartEdit/components/GraphicsWorkspace/components/GraphicNumber';
import {
  graphicTextProblem,
  safePosition,
  type GraphicChange,
} from '@/pages/smartEdit/components/GraphicsWorkspace/lib/graphicEdits';
import { Choice } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import { InspectorSection } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';

interface GraphicPropertiesProps {
  graphic: TimelineGraphic;
  locked: boolean;
  change: (update: GraphicChange) => void;
}

function GraphicText({
  graphic,
  locked,
  change,
}: GraphicPropertiesProps & { graphic: Extract<TimelineGraphic, { kind: 'text' }> }) {
  const [draft, setDraft] = useState<string>();
  useLayoutEffect(() => setDraft(undefined), [graphic.text]);
  const text = draft ?? graphic.text;
  const problem = graphicTextProblem(text);
  return (
    <>
      <label className="graphic-text">
        <span>
          文字内容 <small>{Array.from(text).length} / 200 · 最多 4 行</small>
        </span>
        <Textarea
          aria-label="文字内容"
          rows={3}
          value={text}
          disabled={locked}
          aria-invalid={!!problem || undefined}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(undefined);
            }
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          onBlur={() => {
            if (locked || draft === undefined || problem) return;
            if (draft !== graphic.text)
              change((current) => (current.kind === 'text' ? { ...current, text: draft } : current));
            setDraft(undefined);
          }}
        />
      </label>
      {problem && <small role="alert">{problem}</small>}
      <div className="graphic-grid">
        <GraphicNumber
          label="字号"
          value={graphic.fontSize}
          min={1}
          max={25}
          disabled={locked}
          onCommit={(fontSize) =>
            change((current) => (current.kind === 'text' ? { ...current, fontSize } : current))
          }
        />
        <Choice
          label="文字对齐"
          value={graphic.align}
          disabled={locked}
          options={
            [
              ['left', '左对齐'],
              ['center', '居中'],
              ['right', '右对齐'],
            ] as const
          }
          change={(align) => change((current) => (current.kind === 'text' ? { ...current, align } : current))}
        />
      </div>
      <Switch
        label="文字背景"
        value={!!graphic.background}
        disabled={locked}
        onChange={(enabled) =>
          change((current) => {
            if (current.kind !== 'text') return current;
            const next = { ...current };
            if (enabled) next.background = '#20242C';
            else delete next.background;
            return next;
          })
        }
      />
      {graphic.background && (
        <GraphicColor
          label="背景颜色"
          value={graphic.background}
          disabled={locked}
          onCommit={(background) =>
            change((current) => (current.kind === 'text' ? { ...current, background } : current))
          }
        />
      )}
    </>
  );
}

export default function GraphicProperties({ graphic, locked, change }: GraphicPropertiesProps) {
  const fields = [
    ['x', '横坐标'],
    ['y', '纵坐标'],
    ['width', '宽度'],
    ['height', '高度'],
    ['opacity', '不透明度'],
  ] as const;
  return (
    <>
      {graphic.kind !== 'image' && (
        <InspectorSection title={graphic.kind === 'text' ? '文字样式' : '形状样式'} expanded>
          {graphic.kind === 'text' ? (
            <GraphicText graphic={graphic} locked={locked} change={change} />
          ) : (
            <Choice
              label="形状"
              value={graphic.shape}
              disabled={locked}
              options={
                [
                  ['rectangle', '矩形'],
                  ['ellipse', '椭圆'],
                ] as const
              }
              change={(shape) =>
                change((current) => (current.kind === 'shape' ? { ...current, shape } : current))
              }
            />
          )}
          <GraphicColor
            label={graphic.kind === 'text' ? '文字颜色' : '填充颜色'}
            value={graphic.color}
            disabled={locked}
            onCommit={(color) =>
              change((current) => (current.kind === 'image' ? current : { ...current, color }))
            }
          />
        </InspectorSection>
      )}
      <InspectorSection title="位置与大小" expanded>
        <p className="graphic-note">坐标以图文中心为准，宽高按画布百分比计算。</p>
        <div className="graphic-grid">
          {fields.map(([field, label]) => (
            <GraphicNumber
              key={field}
              label={label}
              value={graphic[field]}
              min={field === 'width' || field === 'height' ? 1 : 0}
              max={100}
              disabled={locked}
              slider={field === 'opacity'}
              onCommit={(value) => change((current) => ({ ...current, [field]: value }))}
            />
          ))}
        </div>
        <div className="graphic-heading">
          安全区对齐 <small>边距 5%</small>
        </div>
        <div className="graphic-grid graphic-grid-three">
          {(
            [
              ['x', 'width', '靠左', '水平居中', '靠右'],
              ['y', 'height', '靠上', '垂直居中', '靠下'],
            ] as const
          ).map(([axis, dimension, start, center, end]) =>
            (['start', 'center', 'end'] as const).map((side, index) => {
              const position = safePosition(graphic[dimension], side);
              return (
                <Button
                  key={axis + side}
                  size="sm"
                  disabled={locked || position === undefined || graphic[axis] === position}
                  onClick={() => {
                    if (position !== undefined) change((current) => ({ ...current, [axis]: position }));
                  }}
                >
                  {[start, center, end][index]}
                </Button>
              );
            })
          )}
        </div>
        {(graphic.width > 90 || graphic.height > 90) && (
          <p className="graphic-note">尺寸超过安全区的方向仅可居中。</p>
        )}
      </InspectorSection>
    </>
  );
}
