// 只测量所选素材，预览各段可达响度和增益，确认后一次写入时间线。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Input } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import { loudnessTargets } from '@/pages/smartEdit/components/DeliveryControls/data/deliveryPresets';
import {
  matchedTimeline,
  matchLevels,
  readGoal,
  selectionProblem,
  type LoudnessSelection,
} from '@/pages/smartEdit/components/LoudnessMatch/lib/loudnessPlan';
import { measureLoudness, type ClipLoudness } from '@/pages/smartEdit/lib/audioWorkbench';
import './style.css';

type Analysis =
  | { state: 'reading' }
  | { state: 'ready'; results: ClipLoudness[]; signal: AbortSignal }
  | { state: 'failed'; message: string };

interface LoudnessMatchProps extends LoudnessSelection {
  close: () => void;
}

function signed(value: number) {
  const rounded = Number(value.toFixed(2));
  return (rounded > 0 ? '+' : '') + rounded;
}

export default function LoudnessMatch(props: LoudnessMatchProps) {
  const { app, clips, locked, close } = props;
  const fps = app.timeline?.fps ?? 30;
  const [initial] = useState<LoudnessSelection>(() => ({ app, clips, locked }));
  const [level, setLevel] = useState('-16');
  const [peak, setPeak] = useState('-1.5');
  const [analysis, setAnalysis] = useState<Analysis>({ state: 'reading' });
  const [attempt, setAttempt] = useState(0);
  const active = useRef<AbortController | null>(null);
  const problem = selectionProblem(initial, props);

  useLayoutEffect(() => {
    if (problem) return;
    const task = new AbortController();
    active.current = task;
    setAnalysis({ state: 'reading' });
    // 同一次挂载只发起一批测量。目标和真峰上限改变时只需重算建议。
    async function measure() {
      await Promise.resolve();
      if (task.signal.aborted) return;
      try {
        const results = await measureLoudness(
          initial.app,
          initial.clips.map((clip) => clip.id),
          task.signal
        );
        if (!task.signal.aborted) setAnalysis({ state: 'ready', results, signal: task.signal });
      } catch (error) {
        if (!task.signal.aborted) {
          setAnalysis({
            state: 'failed',
            message: error instanceof Error ? error.message : '测量未完成，请检查音频素材后重试。',
          });
        }
      }
    }
    void measure();
    return () => {
      task.abort();
      active.current = null;
    };
  }, [initial, problem, attempt]);

  function cancel() {
    active.current?.abort();
    close();
  }

  const goal = readGoal(level, peak);
  const rows = !problem && analysis.state === 'ready' ? matchLevels(props, analysis.results, goal) : [];
  const changed = rows.filter(({ clip, gain }) => gain !== undefined && gain !== clip.volume_db).length;

  function confirm() {
    if (!goal || !changed || problem || analysis.state !== 'ready') return;
    if (analysis.signal.aborted || active.current?.signal !== analysis.signal) return;
    const next = matchedTimeline(initial, props, rows);
    if (!next) return;
    active.current = null;
    app.setTimeline(next);
    app.setNotice('已调整 ' + changed + ' 段素材的音量，可一次撤销。');
    close();
  }

  if (problem)
    return (
      <p role="alert" className="context-note">
        {problem}
      </p>
    );
  return (
    <div
      className="loudness-match"
      onKeyDown={(event) => {
        if (event.key === 'Tab') event.stopPropagation();
      }}
    >
      <div className="loudness-presets" role="group" aria-label="目标响度预设">
        {loudnessTargets.map(({ label, value }) => (
          <Button
            key={value}
            size="sm"
            variant="secondary"
            aria-pressed={Number(level) === value}
            title={label}
            aria-label={label}
            onClick={() => setLevel(String(value))}
          >
            {value} LUFS
          </Button>
        ))}
      </div>
      <label>
        目标响度（LUFS）
        <Input
          type="number"
          required
          min={-70}
          max={-5}
          step={0.1}
          value={level}
          onChange={(event) => setLevel(event.currentTarget.value)}
        />
      </label>
      <label>
        真峰上限（dBTP）
        <Input
          type="number"
          required
          min={-18}
          max={0}
          step={0.1}
          value={peak}
          onChange={(event) => setPeak(event.currentTarget.value)}
        />
      </label>
      {!goal && <p role="alert">目标响度须在 −70 至 −5 LUFS，真峰上限须在 −18 至 0 dBTP。</p>}
      <p>按素材响度匹配，优先保护真峰值。片段增益限于 −60 至 +12 dB，后级混音和导出设置可能改变结果。</p>
      {analysis.state === 'reading' && <p role="status">正在本机测量 {clips.length} 段素材…</p>}
      {analysis.state === 'failed' && <p role="alert">{analysis.message}</p>}
      {analysis.state === 'ready' && (
        <ul
          aria-label="各片段响度建议"
          tabIndex={0}
          onKeyDown={(event) => {
            if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) event.stopPropagation();
          }}
        >
          {rows.map(({ clip, measurement, gain, note }, index) => {
            const name = app.assets[clip.asset].name;
            const stem = clip.stem === 'voice' ? '人声 · ' : clip.stem === 'background' ? '背景 · ' : '';
            const at = Math.round(app.timeMap.toOutput(clip.start / fps) * fps);
            return (
              <li key={clip.id}>
                <header>
                  <strong title={name}>
                    {index + 1}. {stem}
                    {name}
                  </strong>
                  <time>{frameTime(at, fps)}</time>
                </header>
                {measurement && (
                  <div>
                    原始 {measurement.integrated ?? '—'} LUFS · {measurement.truePeak ?? '—'} dBTP
                  </div>
                )}
                {goal && gain !== undefined && measurement?.integrated != null && (
                  <>
                    <div>
                      目标 {goal.target}，预计 {Number((measurement.integrated + gain).toFixed(2))} LUFS
                    </div>
                    <div>
                      增益 {signed(clip.volume_db)} → {signed(gain)} dB
                      {gain === clip.volume_db ? '（不变）' : '（' + signed(gain - clip.volume_db) + ' dB）'}
                    </div>
                  </>
                )}
                {note && <span>{note}</span>}
              </li>
            );
          })}
        </ul>
      )}
      <footer>
        <Button variant="ghost" size="sm" onClick={cancel}>
          {analysis.state === 'reading' ? '取消测量' : '取消'}
        </Button>
        {analysis.state === 'failed' ? (
          <Button size="sm" onClick={() => setAttempt((value) => value + 1)}>
            重新测量
          </Button>
        ) : (
          analysis.state === 'ready' && (
            <Button variant="primary" size="sm" disabled={!changed} onClick={confirm}>
              {changed ? '确认调整 ' + changed + ' 段' : '无可应用调整'}
            </Button>
          )
        )}
      </footer>
    </div>
  );
}
