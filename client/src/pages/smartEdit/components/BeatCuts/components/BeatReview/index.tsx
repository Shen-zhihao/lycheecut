// 预览输出时码，按选中的源帧添加标记、分割视频或单独微调一个剪点。
import { useId, useMemo, useState } from 'react';
import { Button, Input, Selector, Tabs } from '@/components/ui';
import type { MultitrackTimeline } from '@/domain/multitrack';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { Beat } from '@/pages/smartEdit/components/BeatCuts/lib/beatAnalysis';
import { planBeats, type BeatMode } from '@/pages/smartEdit/components/BeatCuts/lib/beatEdits';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

const pageSize = 12;

export default function BeatReview({
  app,
  timeline,
  sourceId,
  beats,
  onApply,
}: {
  app: EditorController;
  timeline: MultitrackTimeline;
  sourceId: string;
  beats: Beat[];
  onApply: (next: MultitrackTimeline, notice: string) => void;
}) {
  const panelId = useId();
  const [mode, setMode] = useState<BeatMode>('mark');
  const [trackId, setTrackId] = useState('');
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState(new Set<number>());
  const [error, setError] = useState('');
  const { assets, editing } = app;
  const plan = useMemo(
    () => planBeats({ timeline, assets, editing }, sourceId, beats, mode, trackId),
    [timeline, assets, editing, sourceId, beats, mode, trackId]
  );
  const { rows, problem } = plan;
  const tracks = timeline.tracks
    .filter((track) => track.kind === 'video')
    .map((track) => ({
      value: track.id,
      label: track.name + (track.locked ? ' · 已锁定' : track.hidden ? ' · 已隐藏' : ''),
      disabled: track.locked || track.hidden,
    }));
  const time = (frame: number) =>
    frameTime(Math.round(app.timeMap.toOutput(frame / timeline.fps) * timeline.fps), timeline.fps);
  const rolling = mode === 'roll';
  const count = selection.size;
  const overLimit = mode === 'split' && timeline.clips.length + count > 1000;
  const action =
    mode === 'mark' ? '添加 ' + count + ' 个标记' : rolling ? '微调剪点' : '分割 ' + count + ' 处';
  const pages = Math.ceil(rows.length / pageSize);

  function select(next: Set<number>) {
    setSelection(next);
    setError('');
  }
  function clear() {
    select(new Set());
    setPage(0);
  }
  function selectEvery(step: number) {
    select(new Set(rows.filter((row, index) => index % step === 0 && !row.reason).map((row) => row.frame)));
  }
  function changePage(next: number) {
    if (rolling) select(new Set());
    setPage(next);
  }
  function apply() {
    if (!count || overLimit || problem) return;
    let next: MultitrackTimeline;
    try {
      next = plan.apply(selection);
    } catch {
      setError('无法应用所选鼓点，请核对视频片段和转场边界。');
      return;
    }
    onApply(next, '已' + action + '，可一步撤销。');
  }

  return (
    <>
      <Tabs<BeatMode>
        label="鼓点用途"
        size="sm"
        panelId={panelId}
        value={mode}
        items={[
          { value: 'mark', label: '加标记' },
          { value: 'split', label: '按拍分割' },
          { value: 'roll', label: '微调剪点' },
        ]}
        onChange={(value) => {
          if (value === mode) return;
          setMode(value);
          clear();
        }}
      />
      <div className="beat-review" role="tabpanel" id={panelId} aria-label="鼓点候选">
        {mode !== 'mark' && (
          <Selector
            label="视频轨"
            size="sm"
            hideLabel
            options={tracks}
            value={trackId}
            placeholder={tracks.length ? '选择目标视频轨' : '暂无视频轨'}
            disabled={!tracks.length}
            onChange={(value) => {
              setTrackId(value);
              clear();
            }}
          />
        )}
        <p>
          {mode === 'mark'
            ? '仅添加标记，保留已有标记和剪点。'
            : rolling
              ? '仅微调相邻无声视频的一个剪点，最多 5 帧。跳过特效、淡变和字幕关联片段，总时长不变。'
              : '只在选中轨道新增剪点，原剪点、配乐和字幕不动。'}
        </p>
        {problem ? (
          <p role="status">{problem}</p>
        ) : rows.length === 0 ? (
          <p role="status">没有可安全微调的邻近剪点。</p>
        ) : (
          <>
            <div className="beat-tools">
              <span>
                {rows.length} {rolling ? '处可微调' : '个候选'} · 成片时码
              </span>
              {!rolling && (
                <>
                  <Button size="sm" variant="ghost" onClick={() => selectEvery(1)}>
                    全选
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => selectEvery(4)}>
                    每 4 拍
                  </Button>
                  <Button size="sm" variant="ghost" onClick={clear} disabled={!count}>
                    清空
                  </Button>
                </>
              )}
            </div>
            <div
              className="beat-list"
              key={page}
              role="group"
              aria-label={rolling ? '选一个剪点' : '选取鼓点'}
            >
              {rows.slice(page * pageSize, (page + 1) * pageSize).map((row) => {
                const id = row.from ?? row.frame;
                return (
                  <label key={id} data-selected={selection.has(id)}>
                    <Input
                      type={rolling ? 'radio' : 'checkbox'}
                      name={rolling ? panelId : undefined}
                      disabled={!!row.reason}
                      checked={selection.has(id)}
                      onChange={(event) => {
                        const next = rolling ? new Set<number>() : new Set(selection);
                        if (event.target.checked) next.add(id);
                        else next.delete(id);
                        select(next);
                      }}
                    />
                    <span>
                      {row.from !== undefined && time(row.from) + ' → '}
                      {time(row.frame)}
                    </span>
                    <span>
                      {row.reason ??
                        (row.from !== undefined
                          ? (row.frame > row.from ? '+' : '') + (row.frame - row.from) + ' 帧'
                          : '强度 ' + Math.round(row.strength * 100) + '%')}
                    </span>
                  </label>
                );
              })}
            </div>
            {(error || overLimit) && (
              <p role="alert">
                {overLimit ? '最多还能分割 ' + (1000 - timeline.clips.length) + ' 处，请减少选择。' : error}
              </p>
            )}
            <footer>
              {pages > 1 && (
                <>
                  <Button size="sm" variant="ghost" disabled={!page} onClick={() => changePage(page - 1)}>
                    上一页
                  </Button>
                  <span>
                    {page + 1} / {pages}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={page + 1 === pages}
                    onClick={() => changePage(page + 1)}
                  >
                    下一页
                  </Button>
                </>
              )}
              <Button size="sm" variant="primary" disabled={!count || overLimit} onClick={apply}>
                {rolling ? '确认微调' : action}
              </Button>
            </footer>
          </>
        )}
      </div>
    </>
  );
}
