// 三档预设直接应用，自由曲线只在确认后替换已保存的片内节奏。
import { useState } from 'react';
import { Button, Input, OptionSelect } from '@/components/ui';
import type { SpeedPoint } from '@/domain/timeline';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import './style.css';

type RampProps = { editor: EffectEditor; frozen: boolean };

export function SpeedRampControls({ editor, frozen }: RampProps) {
  const { clip, disabled, change } = editor;
  const { ramp, speedRamp } = clip.effects ?? {};
  const [editing, setEditing] = useState(false);
  return (
    <>
      <div className="clip-choice">
        <span>片内曲线</span>
        <OptionSelect
          aria-label="片内曲线"
          disabled={disabled || editing}
          value={editing || speedRamp ? 'custom' : (ramp ?? 'normal')}
          onChange={(value) => {
            if (disabled || editing) return;
            if (value === 'custom' && !frozen) setEditing(true);
            if (value === 'normal' || value === 'slowMiddle' || value === 'fastMiddle')
              change({ ramp: value, speedRamp: undefined });
          }}
        >
          <option value="normal">匀速</option>
          <option value="slowMiddle">快 → 慢 → 快</option>
          <option value="fastMiddle">慢 → 快 → 慢</option>
          <option value="custom" disabled={frozen}>
            自由曲线
          </option>
        </OptionSelect>
      </div>
      {frozen && <p className="clip-note">关闭定格后可编辑自由曲线。</p>}
      {editing ? (
        <SpeedRampEditor editor={editor} frozen={frozen} close={() => setEditing(false)} />
      ) : (
        speedRamp && (
          <>
            <p className="clip-note">
              已应用 {speedRamp.length} 个节点，片长保持 {clip.duration} 帧。
            </p>
            <div className="clip-actions">
              <Button size="sm" disabled={disabled || frozen} onClick={() => setEditing(true)}>
                编辑曲线
              </Button>
              <Button
                size="sm"
                disabled={disabled}
                onClick={() => change({ ramp: undefined, speedRamp: undefined })}
              >
                恢复匀速
              </Button>
            </div>
          </>
        )
      )}
    </>
  );
}

const minSpeed = 0.25;
const maxSpeed = 4;
const maxPoints = 32;
const heightAt = (speed: number) => ((maxSpeed - speed) * 100) / (maxSpeed - minSpeed);

// 等距的贝塞尔横坐标和水平端点切线与渲染器的平滑速度插值一致。
function curvePath(points: SpeedPoint[]) {
  return points
    .map(({ at, speed }, index) => {
      const x = at * 100;
      const y = heightAt(speed);
      if (!index) return `M0 ${y}`;
      const last = points[index - 1];
      const third = (x - last.at * 100) / 3;
      return `C${x - 2 * third} ${heightAt(last.speed)} ${x - third} ${y} ${x} ${y}`;
    })
    .join(' ');
}

function SpeedRampEditor({ editor, frozen, close }: RampProps & { close: () => void }) {
  const { clip, change, disabled } = editor;
  const [points, setPoints] = useState<SpeedPoint[]>(() => {
    const { ramp, speedRamp } = clip.effects ?? {};
    if (speedRamp) return speedRamp;
    const edge = ramp === 'slowMiddle' ? 2 : ramp === 'fastMiddle' ? 0.65 : 1;
    const middle = ramp === 'slowMiddle' ? 0.65 : ramp === 'fastMiddle' ? 2 : 1;
    return [
      { at: 0, speed: edge },
      { at: 0.5, speed: middle },
      { at: 1, speed: edge },
    ];
  });
  const [selected, setSelected] = useState(1);
  const [input, setInput] = useState<{ at?: string; speed?: string }>({});
  const point = points[selected];
  const endpoint = selected === 0 || selected === points.length - 1;
  const at = input.at === undefined ? point.at : Number(input.at) / 100;
  const speed = input.speed === undefined ? point.speed : Number(input.speed);
  const badTime = !endpoint && !(at > points[selected - 1].at && at < points[selected + 1].at);
  const badSpeed = !(speed >= minSpeed && speed <= maxSpeed);
  const invalid = badTime || badSpeed;
  const preview = invalid ? points : points.map((item, i) => (i === selected ? { at, speed } : item));
  const applied = clip.effects?.speedRamp;
  const unchanged =
    applied?.length === preview.length &&
    applied.every((node, i) => node.at === preview[i].at && node.speed === preview[i].speed);
  const blocked = disabled || frozen || invalid;
  const insert = Math.min(selected + 1, points.length - 1);
  const left = preview[insert - 1],
    right = preview[insert];
  const midpoint = (left.at + right.at) / 2;

  function select(index: number, next = preview) {
    if (blocked) return;
    setPoints(next);
    setSelected(index);
    setInput({});
  }

  function move(index: number, position: number, rate: number) {
    const current = preview[index];
    const inside =
      index > 0 &&
      index < preview.length - 1 &&
      position > preview[index - 1].at &&
      position < preview[index + 1].at;
    const next = {
      at: inside ? position : current.at,
      speed: Math.max(minSpeed, Math.min(maxSpeed, rate)),
    };
    select(
      index,
      preview.map((item, i) => (i === index ? next : item))
    );
  }

  return (
    <fieldset
      aria-label="编辑自由曲线"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <p className="clip-note">
        向上拖动节点加快，向下减慢。横轴为素材播放进度，片长保持 {clip.duration} 帧。
      </p>
      <div className="clip-pad speed-ramp" role="group" aria-label="自由变速曲线" aria-disabled={blocked}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line x1="0" x2="100" y1={heightAt(1)} y2={heightAt(1)} vectorEffect="non-scaling-stroke" />
          <path d={curvePath(preview)} vectorEffect="non-scaling-stroke" />
        </svg>
        {preview.map((node, index) => (
          <Button
            key={index}
            variant="bare"
            aria-label={`节点 ${index + 1}`}
            aria-pressed={index === selected}
            disabled={blocked}
            style={{ left: node.at * 100 + '%', top: heightAt(node.speed) + '%' }}
            onClick={() => select(index)}
            onPointerDown={(event) => {
              if (blocked || event.button !== 0) return;
              select(index);
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const rect = event.currentTarget.parentElement?.getBoundingClientRect();
              if (!rect?.width || !rect.height) return;
              const position = (event.clientX - rect.left) / rect.width;
              const rate = maxSpeed - ((event.clientY - rect.top) / rect.height) * (maxSpeed - minSpeed);
              move(index, Math.round(position * 1000) / 1000, Math.round(rate * 100) / 100);
            }}
            onKeyDown={(event) => {
              const x = event.key === 'ArrowLeft' ? -0.01 : event.key === 'ArrowRight' ? 0.01 : 0;
              const y = event.key === 'ArrowDown' ? -0.05 : event.key === 'ArrowUp' ? 0.05 : 0;
              if (!x && !y) return;
              event.preventDefault();
              event.stopPropagation();
              move(
                index,
                x ? Number((node.at + x).toPrecision(14)) : node.at,
                y ? Number((node.speed + y).toPrecision(14)) : node.speed
              );
            }}
          />
        ))}
      </div>
      <div className="clip-time-grid">
        <label>
          素材位置（%）
          <Input
            type="number"
            min={0}
            max={100}
            step="any"
            disabled={disabled || frozen || endpoint}
            value={input.at ?? Number((point.at * 100).toFixed(6))}
            aria-invalid={badTime}
            onChange={(event) => setInput({ ...input, at: event.currentTarget.value })}
          />
        </label>
        <label>
          相对速率（倍）
          <Input
            type="number"
            min={minSpeed}
            max={maxSpeed}
            step="any"
            disabled={disabled || frozen}
            value={input.speed ?? point.speed}
            aria-invalid={badSpeed}
            onChange={(event) => setInput({ ...input, speed: event.currentTarget.value })}
          />
        </label>
      </div>
      {invalid ? (
        <p className="clip-warning" role="alert">
          {badTime ? '位置须在前后两个节点之间。' : '相对速率须在 0.25 至 4 倍之间。'}
        </p>
      ) : (
        <p className="clip-note" role="status">
          节点 {selected + 1} / {points.length} · 相对速率 0.25～4 倍，虚线为 1 倍。整体倍率由占时决定。
        </p>
      )}
      <div className="clip-actions">
        <Button
          size="sm"
          disabled={blocked || points.length >= maxPoints || midpoint <= left.at || midpoint >= right.at}
          onClick={() => {
            const next = [...preview];
            next.splice(insert, 0, { at: midpoint, speed: (left.speed + right.speed) / 2 });
            select(insert, next);
          }}
        >
          添加节点
        </Button>
        <Button
          size="sm"
          disabled={blocked || endpoint}
          onClick={() =>
            select(
              selected - 1,
              preview.filter((_, i) => i !== selected)
            )
          }
        >
          删除节点
        </Button>
      </div>
      <div className="clip-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={blocked || unchanged}
          onClick={() => {
            if (blocked || unchanged) return;
            // 成功写入后父级随已保存的曲线更换 key。若轨道校验未通过，保留本次编辑。
            change({ ramp: undefined, speedRamp: preview });
          }}
        >
          确认曲线
        </Button>
        <Button size="sm" onClick={close}>
          取消
        </Button>
      </div>
    </fieldset>
  );
}
