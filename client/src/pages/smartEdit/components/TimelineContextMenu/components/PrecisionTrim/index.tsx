// 精确修剪只计算候选并展示将移动的帧，确认前不触碰时间线。
import { useState } from 'react';
import { Button, Input } from '@/components/ui';
import type { TimelineClip } from '@/domain/timeline';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import { trimPair } from '@/pages/smartEdit/lib/precisionTrim';
import MenuItem from '@/pages/smartEdit/components/TimelineContextMenu/components/MenuItem';
import './style.css';

const tools = [
  { value: 'rollIn', name: '滚动片头', detail: '移动前一个切点，前一段和当前段一增一减，总时长不变。' },
  { value: 'rollOut', name: '滚动片尾', detail: '移动后一个切点，当前段和下一段一增一减，总时长不变。' },
  { value: 'slip', name: '滑移素材', detail: '只调整素材入出点，片段位置和时长保持不变。' },
  { value: 'slide', name: '滑动片段', detail: '平移当前片段并修剪两侧镜头，整段时长不变。' },
] as const;
type Tool = (typeof tools)[number]['value'];
type Props = {
  app: EditorController;
  clip: TimelineClip;
  editing: MultitrackEditing;
  locked: boolean;
  playhead: number;
  ready: boolean;
  close: () => void;
};
export default function PrecisionTrim({ app, clip, editing, locked, playhead, ready, close }: Props) {
  const [mode, setMode] = useState<Tool>('slip');
  const [delta, setDelta] = useState('1');
  const frames = Number(delta);
  const canTrim = playhead > clip.start && playhead < clip.start + clip.duration && ready && !locked;
  function ripple(head: boolean) {
    if (!canTrim) return;
    editing.requestRipple(head ? 'trimHead' : 'trimTail', clip.id, true, playhead);
    close();
  }
  function preview() {
    if (locked) return '请解锁轨道后再试。';
    if (!Number.isSafeInteger(frames) || !frames) return '请输入非零整数帧，正数向右，负数向左。';
    try {
      return trimPair(app, clip.id, mode, frames);
    } catch (reason) {
      return reason instanceof Error ? reason.message : '请核对素材余量和相邻片段。';
    }
  }
  const next = preview();
  const current = typeof next === 'string' ? undefined : next.clips.find((c) => c.id === clip.id);
  return (
    <>
      <MenuItem label="波纹修剪至播放头" hint="Q" disabled={!canTrim} run={() => ripple(true)} />
      <MenuItem label="从播放头波纹修剪" hint="W" disabled={!canTrim} run={() => ripple(false)} />
      {!canTrim && <p className="context-note">将播放头移入片段，等预览就绪后使用 Q / W。</p>}
      <hr />
      <section className="precision-trim" aria-label="逐帧修剪">
        <div className="precision-tools">
          {tools.map((tool) => (
            <Button
              type="button"
              variant="ghost"
              key={tool.value}
              size="sm"
              aria-pressed={mode === tool.value}
              onClick={() => setMode(tool.value)}
            >
              {tool.name}
            </Button>
          ))}
        </div>
        <p className="context-note">{tools.find((tool) => tool.value === mode)?.detail}</p>
        <div className="precision-step">
          <Button
            size="sm"
            variant="ghost"
            aria-label="减少一帧"
            onClick={() => setDelta(String(Number.isSafeInteger(frames) ? frames - 1 : -1))}
          >
            −
          </Button>
          <Input
            type="number"
            aria-label="修剪帧数"
            value={delta}
            step={1}
            onChange={(e) => setDelta(e.target.value)}
          />
          <span>帧</span>
          <Button
            size="sm"
            variant="ghost"
            aria-label="增加一帧"
            onClick={() => setDelta(String(Number.isSafeInteger(frames) ? frames + 1 : 1))}
          >
            ＋
          </Button>
        </div>
        <p className="context-note" role="status">
          {typeof next === 'string'
            ? next
            : current && (
                <>
                  位置 {clip.start} → {current.start} · 素材入点 {clip.in} → {current.in} · 时长{' '}
                  {clip.duration} → {current.duration} 帧
                </>
              )}
        </p>
        <Button
          variant="primary"
          size="sm"
          disabled={typeof next === 'string' || locked}
          onClick={() => {
            if (typeof next === 'string' || locked || editing.t !== app.timeline) return;
            app.setTimeline(next);
            close();
          }}
        >
          应用修剪
        </Button>
      </section>
    </>
  );
}
