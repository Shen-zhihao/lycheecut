// 仅分析选中片段的原声音频流，确认后一次更新全部增益。
import { useEffect, useState } from 'react';
import { Button, Input } from '@/components/ui';
import { load } from '@/pages/smartEdit/components/MediaVisuals';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { TimelineClip } from '@/domain/timeline';

type Analysis =
  | { state: 'reading'; done: number }
  | { state: 'ready'; peaks: number[] }
  | { state: 'failed'; message: string };
export default function PeakLevel({
  app,
  clips,
  close,
  locked,
}: {
  app: EditorController;
  clips: TimelineClip[];
  close: () => void;
  locked: boolean;
}) {
  const [level, setLevel] = useState('-3');
  const [result, setResult] = useState<Analysis>({ state: 'reading', done: 0 });
  const [attempt, setAttempt] = useState(0);
  const timeline = app.timeline;
  const key = JSON.stringify(clips.map((c) => c.id));
  useEffect(() => {
    if (locked || !timeline) return;
    const task = new AbortController();
    async function measure() {
      const peaks: number[] = [];
      for (const clip of clips) {
        const asset = app.assets[clip.asset];
        if (!asset?.asset_id || asset.missing || asset.kind === 'image')
          throw Error('请先重新关联音频素材。');
        let peak = 0;
        for (let start = clip.in; start < clip.in + (clip.sourceDuration ?? clip.duration); start += 17970) {
          task.signal.throwIfAborted();
          const data = await load(
            {
              asset_id: asset.asset_id,
              kind: asset.kind,
              mode: 'peak',
              ...(clip.stem && { stem: clip.stem }),
              start: start / (app.timeline?.fps ?? 30),
              end:
                Math.min(start + 17970, clip.in + (clip.sourceDuration ?? clip.duration)) /
                (app.timeline?.fps ?? 30),
              count: 1,
            },
            task.signal,
            true
          );
          const p = data.peaks?.[0];
          if (data.mode !== 'peak' || typeof p !== 'number' || !Number.isFinite(p) || p < 0)
            throw Error('峰值未就绪。');
          peak = Math.max(peak, p);
        }
        if (task.signal.aborted) return;
        peaks.push(peak);
        setResult({ state: 'reading', done: peaks.length });
      }
      if (!task.signal.aborted) setResult({ state: 'ready', peaks });
    }
    setResult({ state: 'reading', done: 0 });
    void measure().catch(() => {
      if (!task.signal.aborted)
        setResult({ state: 'failed', message: '无法读取选段声音，请检查素材和音轨。' });
    });
    return () => task.abort();
  }, [attempt, locked, timeline, key, app.assets]);
  const goal = Number(level);
  const valid = !!level.trim() && Number.isFinite(goal) && goal >= -60 && goal <= 0;
  const proposed =
    result.state === 'ready' && valid
      ? result.peaks.map((peak) => (peak > 0 ? Math.round((goal - 20 * Math.log10(peak)) * 10) / 10 : null))
      : [];
  const bounded = proposed.some((gain) => gain !== null && (gain > 12 || gain < -60));
  function apply() {
    if (!timeline || !valid || result.state !== 'ready' || locked) return;
    const patch = new Map(clips.map((clip, index) => [clip.id, proposed[index]]));
    app.setTimeline({
      ...timeline,
      clips: timeline.clips.map((clip) => {
        const db = patch.get(clip.id);
        return db === undefined || db === null
          ? clip
          : { ...clip, volume_db: Math.max(-60, Math.min(12, db)) };
      }),
    });
    close();
  }
  return (
    <div className="context-peak">
      <label>
        目标采样峰值（dBFS）
        <Input
          type="number"
          min={-60}
          max={0}
          step="0.1"
          value={level}
          onChange={(event) => setLevel(event.target.value)}
        />
      </label>
      <small>按每段源音频分别计算，混音和音效仍可改变最终峰值。</small>
      {!valid && <small role="alert">请输入 −60 至 0 之间的数值。</small>}
      {result.state === 'reading' && (
        <span role="status">
          正在测量 {result.done} / {clips.length}
        </span>
      )}
      {result.state === 'failed' && (
        <>
          <span role="alert">{result.message}</span>
          <Button size="sm" label="重新测量" onClick={() => setAttempt((n) => n + 1)} />
        </>
      )}
      {result.state === 'ready' && valid && (
        <>
          <ul>
            {clips.map((clip, i) => (
              <li key={clip.id}>
                {app.assets[clip.asset]?.name} ·{' '}
                {proposed[i] === null
                  ? '静音段，跳过'
                  : Math.max(-60, Math.min(12, proposed[i] ?? 0)) + ' dB'}
              </li>
            ))}
          </ul>
          {bounded && <small>达到片段增益边界的部分按 −60 至 +12 dB 限制。</small>}
        </>
      )}
      <Button
        variant="primary"
        size="sm"
        label="应用峰值归一化"
        onClick={apply}
        disabled={locked || !proposed.some((v) => v !== null)}
      />
    </div>
  );
}
