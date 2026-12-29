// 核对跟踪结果的用途、目标图层和防抖补偿量，一次提交到原片段所在的时间线。
import { useState } from 'react';
import { Button, FormDialog, Input } from '@/components/ui';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { MotionResult } from '@/pages/smartEdit/components/MotionAnalysis';
import { bindMotion, type MotionTarget } from '@/pages/smartEdit/lib/bindMotion';
import './style.css';

type MotionBindingProps = {
  app: EditorController;
  result: MotionResult;
  onClose: () => void;
  locked: boolean;
};

export default function MotionBinding({ app, result, onClose, locked }: MotionBindingProps) {
  const { timeline } = app;
  const [target, setTarget] = useState<MotionTarget>(
    result.kind === 'track' ? { kind: 'blur', strength: 24 } : { kind: 'stabilize', strength: 85 }
  );
  const clip = timeline?.clips.find((item) => item.id === result.clipId);
  const available = (timeline?.graphics ?? []).filter(
    (item) =>
      !item.disabled &&
      !item.motionPath?.length &&
      clip &&
      item.start < clip.start + clip.duration &&
      item.start + item.duration > clip.start
  );
  const [issue, setIssue] = useState('');
  if (!timeline || !clip) return null;
  const stabilize = result.kind === 'stabilize';
  function apply() {
    if (!timeline || locked) return;
    try {
      const next = bindMotion(timeline, result, target);
      app.setTimeline((current) => (current === timeline ? next : current));
      app.setNotice(stabilize ? '防抖已应用，可在关键帧中微调或撤销。' : '运动轨迹已应用，可撤销。');
      onClose();
    } catch (reason) {
      setIssue(reason instanceof Error ? reason.message : '轨迹无法应用，请检查当前片段。');
    }
  }
  return (
    <FormDialog
      title={stabilize ? '应用平移防抖' : '绑定跟踪轨迹'}
      size="compact"
      height="content"
      onClose={onClose}
      trackChanges={false}
      actions={
        <>
          <Button label="取消" onClick={onClose} />
          <Button label="应用到时间线" variant="primary" onClick={apply} disabled={locked} />
        </>
      }
    >
      <div className="motion-binding" data-editor-shortcuts="off">
        <p>
          {result.samples.length} 个位置 · {clip.duration} 帧 · 最低置信度{' '}
          {Math.round(100 * Math.min(...result.samples.map((point) => point.confidence)))}%
        </p>
        {stabilize ? (
          <p>将平滑短时平移并放大画面，保留原有音轨和时长。已有位置、缩放或旋转动画需先还原。</p>
        ) : (
          <label>
            绑定方式
            <select
              aria-label="绑定方式"
              value={target.kind}
              onChange={(event) => {
                const mode = event.currentTarget.value;
                setIssue('');
                if (mode === 'label') setTarget({ kind: 'label', text: '跟踪标签' });
                else if (mode === 'graphic' && available.length)
                  setTarget({ kind: 'graphic', id: available[0].id });
                else setTarget({ kind: 'blur', strength: 24 });
              }}
            >
              <option value="blur">跟踪模糊蒙版</option>
              <option value="label">新建跟踪标签</option>
              <option value="graphic" disabled={!available.length}>
                已有图文或图片
              </option>
            </select>
          </label>
        )}
        {target.kind === 'graphic' ? (
          <>
            <label>
              目标图文
              <select
                value={target.id}
                onChange={(event) => setTarget({ kind: 'graphic', id: event.currentTarget.value })}
              >
                {available.map((layer, index) => (
                  <option key={layer.id} value={layer.id}>
                    G{index + 1} ·{' '}
                    {layer.kind === 'text'
                      ? layer.text
                      : layer.kind === 'image'
                        ? app.assets[layer.asset]?.name
                        : '形状'}
                  </option>
                ))}
              </select>
            </label>
            <p>图文从当前位置随目标移动，保留图文自己的入出点。区间外保持首尾位置。</p>
          </>
        ) : target.kind === 'label' ? (
          <label>
            跟踪标签
            <Input
              maxLength={64}
              value={target.text}
              onChange={(event) => setTarget({ kind: 'label', text: event.currentTarget.value })}
            />
          </label>
        ) : (
          <label>
            {stabilize ? '防抖强度' : '模糊强度'} · {target.strength}%
            <Input
              type="range"
              min={1}
              max={100}
              step={1}
              value={target.strength}
              onChange={(event) => setTarget({ ...target, strength: event.currentTarget.valueAsNumber })}
            />
          </label>
        )}
        {target.kind === 'blur' && (
          <p>将生成可编辑的钢笔蒙版。请逐帧核对遮挡、转场与快速移动处的覆盖范围。</p>
        )}
        {issue && (
          <p role="alert" className="notice warn">
            {issue}
          </p>
        )}
      </div>
    </FormDialog>
  );
}
