// 单个接点沿用片段补丁，多个接点先统一校验，再提交一个可撤销的时间线版本。
import { useState } from 'react';
import { Button, CheckboxInput } from '@/components/ui';
import { Parameter } from '@/pages/smartEdit/components/MultitrackProperties/components/Parameter';
import { TransitionLibrary } from '@/pages/smartEdit/components/MultitrackProperties/components/ClipTiming/components/TransitionLibrary';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  currentPreset,
  planTransitions,
  type TransitionJunction,
  type TransitionPreset,
} from '@/pages/smartEdit/lib/transitionPresets';
import './style.css';

type TransitionEditorProps = {
  app: EditorController;
  editing: MultitrackEditing;
  blocked: boolean;
  points: TransitionJunction[];
  batch: boolean;
};

export function TransitionEditor({ app, editing, blocked, points, batch }: TransitionEditorProps) {
  const { t } = editing;
  const [excluded, setExcluded] = useState<string[]>([]);
  const available = points.filter((point) => !point.problem && point.range);
  const chosen = available.filter(({ right }) => !excluded.includes(right.id));
  const first = chosen[0] ?? available[0];
  const [preset, setPreset] = useState<TransitionPreset>(() =>
    !first || first.audio ? 'dissolve' : currentPreset(first.right)
  );
  const [duration, setDuration] = useState<number>();
  if (!points.length)
    return <p className="clip-note">请选择同一画面轨上相邻的两个或更多片段。音轨不参与批量转场。</p>;

  const list = batch && (
    <div className="transition-targets">
      <div>
        <strong>
          已选 {chosen.length} / {points.length} 个接点
        </strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={!available.length}
          onClick={() =>
            setExcluded(chosen.length === available.length ? available.map(({ right }) => right.id) : [])
          }
        >
          {available.length && chosen.length === available.length ? '清空选择' : '全选可用'}
        </Button>
      </div>
      <ul aria-label="转场接点">
        {points.map(({ left, right, problem, range }) => {
          const track = t.tracks.find((item) => item.id === right.track);
          const label = (track?.name ?? '画面轨') + ' · ' + (left.start + left.duration) + ' 帧';
          return (
            <li key={right.id}>
              <CheckboxInput
                label={label}
                disabled={!!problem}
                value={!problem && !excluded.includes(right.id)}
                onChange={(checked) => {
                  setExcluded((current) =>
                    checked ? current.filter((id) => id !== right.id) : [...current, right.id]
                  );
                }}
              />
              <span>
                {app.assets[left.asset]?.name ?? '缺失素材'} → {app.assets[right.asset]?.name ?? '缺失素材'}
              </span>
              {problem ? (
                <p className="clip-warning">{problem}</p>
              ) : (
                range && (
                  <span>
                    {range.overlap ? '已重叠 ' + range.overlap + ' 帧 · ' : ''}可用{' '}
                    {Math.max(1, range.minimum)}–{range.maximum} 帧
                  </span>
                )
              )}
            </li>
          );
        })}
      </ul>
      <p className="clip-note">只延伸或收回勾选片段的片头，保留片尾与其他轨道的位置。全部接点一起撤销。</p>
    </div>
  );
  if (!first?.range || !chosen.length) {
    return (
      <fieldset disabled={blocked} className="clip-transition">
        {list}
        <p className="clip-warning" role="status">
          {!batch
            ? points[0].problem
            : available.length
              ? '请勾选需要应用的接点。'
              : '没有可用接点，请先处理列表中的问题。'}
        </p>
      </fieldset>
    );
  }

  const { range, right, audio } = first;
  const minimum = Math.max(1, ...chosen.map((point) => point.range?.minimum ?? 0));
  const maximum = Math.min(...chosen.map((point) => point.range?.maximum ?? 0));
  const shared = maximum >= minimum;
  const frames = duration ?? Math.max(minimum, Math.min(range.initial, maximum));
  const withinRange = Math.max(minimum, Math.min(frames, maximum));
  const { cut, overlap } = range;
  const movement = frames - overlap;
  const extend = range.mode === 'extend';
  const seconds =
    app.timeMap.toOutput(cut / (app.timeline?.fps ?? 30)) -
    app.timeMap.toOutput((cut - frames) / (app.timeline?.fps ?? 30));
  const project = { timeline: t, assets: app.assets, timeMap: app.timeMap };
  function candidate(style: TransitionPreset | 'restore', length: number) {
    try {
      return planTransitions(project, chosen, style, length);
    } catch (reason) {
      return reason instanceof Error ? reason.message : '请检查接点与可用时长。';
    }
  }
  const result = candidate(preset, frames);
  const restore = !batch && overlap > 0 ? candidate('restore', 0) : undefined;
  function commit(plan: typeof result) {
    if (blocked || typeof plan === 'string' || !plan.changed) return;
    if (batch) {
      app.setTimeline((current) => (current === t ? plan.timeline : current));
      return;
    }
    const clip = plan.timeline.clips.find((item) => item.id === right.id);
    if (!clip) return;
    // 显式保留 duration，让移动整段也能作为含淡入和样式的完整编辑通过 patch。
    editing.patch(clip.id, {
      start: clip.start,
      in: clip.in,
      duration: clip.duration,
      fade_in: clip.fade_in,
      effects: clip.effects,
    });
  }
  return (
    <fieldset className="clip-transition" disabled={blocked}>
      {list}
      {blocked && (
        <p className="clip-warning" role="status">
          {editing.linkedSelection ? '联动原声请在画面行调整转场。' : '当前接点暂不可编辑。'}
        </p>
      )}
      {!shared ? (
        <p className="clip-warning" role="status">
          接点没有共同可用时长，请减少勾选范围。
        </p>
      ) : (
        <>
          {!audio && (
            <TransitionLibrary
              preset={preset}
              frames={frames}
              minimum={minimum}
              maximum={maximum}
              seconds={seconds}
              curve={right.effects?.curve ?? 'linear'}
              choose={(style, length) => {
                setPreset(style);
                if (length !== undefined) setDuration(length);
              }}
            />
          )}
          {frames !== withinRange && (
            <Button size="sm" onClick={() => setDuration(withinRange)}>
              按当前余量改为 {withinRange} 帧
            </Button>
          )}
          <Parameter
            label="重叠时长"
            value={frames}
            min={minimum}
            max={maximum}
            unit="帧"
            change={setDuration}
          />
          <div className="clip-transition-info">
            {!batch && (
              <p>
                前段可用 {range.left} 帧 · 本段可用 {range.right} 帧
              </p>
            )}
            <p>
              可用 {minimum}–{maximum} 帧 · {batch ? '首个接点' : '选定'} {seconds.toFixed(2)} 秒
            </p>
            {!batch &&
              (extend ? (
                <p>仅调整片头，片尾和后续镜头不动。</p>
              ) : (
                <p>
                  {movement
                    ? '应用后本段' +
                      (movement > 0 ? '前移' : '后移') +
                      ' ' +
                      Math.abs(movement) +
                      ' 帧，' +
                      (movement > 0 && range.following ? '片尾空隙增加，' : '') +
                      '其他片段和字幕不动。'
                    : '保留素材范围和位置。'}
                </p>
              ))}
            {restore &&
              (typeof restore === 'string' ? (
                <p className="clip-warning">当前无法恢复切点。{restore}</p>
              ) : (
                <p>
                  恢复时{extend ? '收回片头' : '整段后移'} {overlap} 帧。
                </p>
              ))}
          </div>
          {typeof result === 'string' && (
            <p className="clip-warning" role="status">
              {result}
            </p>
          )}
          {typeof result !== 'string' && !result.changed && (
            <p className="clip-note" role="status">
              所选接点已使用此设置。
            </p>
          )}
          <div className="clip-actions">
            <Button
              size="sm"
              variant="primary"
              disabled={typeof result === 'string' || !result.changed}
              onClick={(event) => {
                const invalid = event.currentTarget
                  .closest('fieldset')
                  ?.querySelector<HTMLInputElement>('input:invalid');
                if (invalid) invalid.reportValidity();
                else commit(result);
              }}
            >
              {batch
                ? '批量应用到 ' + (typeof result === 'string' ? chosen.length : result.changed) + ' 个接点'
                : overlap
                  ? '更新转场'
                  : '应用转场'}
            </Button>
            {restore && (
              <Button size="sm" disabled={typeof restore === 'string'} onClick={() => commit(restore)}>
                恢复切点
              </Button>
            )}
          </div>
        </>
      )}
    </fieldset>
  );
}
