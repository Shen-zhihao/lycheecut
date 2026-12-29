// 起始帧编辑平移整个对象，I/O 按包含当前帧的区间裁剪，缩短时同步约束两端动效。
import { Button } from '@/components/ui';
import type { TimelineGraphic } from '@/domain/timeline';
import GraphicNumber from '@/pages/smartEdit/components/GraphicsWorkspace/components/GraphicNumber';
import {
  markGraphic,
  motionLimit,
  retimeGraphic,
  setGraphicMotion,
  type GraphicChange,
} from '@/pages/smartEdit/components/GraphicsWorkspace/lib/graphicEdits';
import { Choice } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import { InspectorSection } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';

interface GraphicTimingProps {
  graphic: TimelineGraphic;
  playheadFrame: number;
  maximum: number;
  locked: boolean;
  change: (update: GraphicChange) => void;
}

export default function GraphicTiming({
  graphic,
  playheadFrame,
  maximum,
  locked,
  change,
}: GraphicTimingProps) {
  const { start, duration, entrance, exit } = graphic;
  const end = start + duration;
  const minimum = entrance && exit ? 2 : 1;
  const limit = motionLimit(graphic);
  const inPoint = markGraphic(graphic, 'in', playheadFrame, maximum);
  const outPoint = markGraphic(graphic, 'out', playheadFrame, maximum);
  return (
    <InspectorSection title="时间与动效" expanded>
      <div className="graphic-grid">
        <GraphicNumber
          label="起始帧"
          integer
          value={start}
          min={0}
          max={maximum - duration}
          disabled={locked}
          onCommit={(frame) =>
            change((current) => retimeGraphic(current, frame, frame + current.duration, maximum))
          }
        />
        <GraphicNumber
          label="持续帧数"
          integer
          value={duration}
          min={minimum}
          max={maximum - start}
          disabled={locked}
          onCommit={(frames) =>
            change((current) => retimeGraphic(current, current.start, current.start + frames, maximum))
          }
        />
        <Button
          size="sm"
          disabled={locked || !inPoint || inPoint === graphic}
          aria-keyshortcuts="I"
          onClick={() => change((current) => markGraphic(current, 'in', playheadFrame, maximum))}
        >
          入点 I
        </Button>
        <Button
          size="sm"
          disabled={locked || !outPoint || outPoint === graphic}
          aria-keyshortcuts="O"
          onClick={() => change((current) => markGraphic(current, 'out', playheadFrame, maximum))}
        >
          出点 O
        </Button>
      </div>
      <p className="graphic-note">
        第 {start}–{end - 1} 帧 · I/O 包含播放头所在帧。
      </p>
      <div className="graphic-grid">
        {(['entrance', 'exit'] as const).map((side) => {
          const entering = side === 'entrance';
          const blocked = duration === 1 && Boolean(entering ? exit : entrance);
          return (
            <Choice
              key={side}
              label={entering ? '入场' : '退场'}
              value={graphic[side] ?? 'none'}
              options={
                [
                  ['none', '无'],
                  ['fade', entering ? '淡入' : '淡出'],
                  ['rise', '上移'],
                ] as const
              }
              disabled={locked || blocked}
              change={(motion) =>
                change((current) => setGraphicMotion(current, side, motion === 'none' ? undefined : motion))
              }
            />
          );
        })}
      </div>
      {(entrance || exit) && (
        <>
          <GraphicNumber
            label="单端动效帧数"
            integer
            min={1}
            max={limit}
            value={graphic.motionFrames ?? Math.min(12, limit)}
            disabled={locked}
            onCommit={(motionFrames) => change((current) => ({ ...current, motionFrames }))}
          />
          <p className="graphic-note">
            {duration === 1 ? '仅 1 帧时可设置一端动效。' : '入退场共用帧数，缩短图文时自动限制动效长度。'}
          </p>
        </>
      )}
    </InspectorSection>
  );
}
