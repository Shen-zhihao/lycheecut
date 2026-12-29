// 在审片区展示本机检查的范围和疑点，按当前播放版本循环定位。
import { useMemo, useState } from 'react';
import { Button, Icon } from '@/components/ui';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import type { TimelineReviewController } from '@/pages/smartEdit/hooks/useTimelineReview';
import type { EditScope } from '@/pages/smartEdit/lib/editProposal';
import './style.css';

const levels = { urgent: '优先核对', review: '需复核', info: '仅供参考' };
const order = { urgent: 0, review: 1, info: 2 };
const signals = { picture: '画面', repeat: '重复画面', audio: '声音', sync: '音画同步' };

function scopeName(scope: EditScope) {
  return scope.kind === 'all'
    ? '全片'
    : scope.kind === 'clip'
      ? '当前片段'
      : '选中 ' + scope.ids.length + ' 句';
}

export default function TimelineReview({
  review,
  playback,
  ready,
  selection,
  candidate,
  showStop,
}: {
  review: TimelineReviewController;
  playback: EditorPlayback;
  ready: boolean;
  selection: EditScope;
  candidate: boolean;
  showStop: boolean;
}) {
  const { state, start, disabled, dismiss, priority, prioritize } = review;
  const report = state?.phase === 'complete' ? state.report : undefined;
  const scope = state?.phase === 'complete' ? state.scope : selection;
  const [onlyActionable, setOnlyActionable] = useState(false);
  const first = priority?.phase === 'done' ? priority.first : undefined;
  const issues = useMemo(
    () =>
      (report?.issues ?? [])
        .filter((item) => !onlyActionable || item.priority !== 'info')
        .sort(
          (a, b) =>
            order[a.priority] - order[b.priority] ||
            Number(first?.has(b) ?? false) - Number(first?.has(a) ?? false)
        ),
    [report, onlyActionable, first]
  );
  const quality = report?.quality;
  const checked: string[] = [];
  const missing: string[] = [];
  if (quality) {
    for (const [key, label] of Object.entries(signals)) {
      if (quality.checks.some((check) => check === key)) checked.push(label);
      else missing.push(label);
    }
  }
  const actionable = report ? report.summary.urgent + report.summary.review : 0;
  return (
    <section className="timeline-review" aria-label="本机审片">
      {state?.phase === 'running' ? (
        <>
          <p role="status" className="helper">
            {state.message}
          </p>
          <Button label="取消审片" size="sm" onClick={dismiss} />
        </>
      ) : (
        <>
          <div className="transcript-heading">
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon name="eye" />}
              label="一键审片"
              disabled={disabled}
              onClick={() => {
                setOnlyActionable(false);
                void start();
              }}
            />
            <small>
              {candidate ? '候选' : '工程'} · {scopeName(selection)}
            </small>
          </div>
          {state?.phase === 'failed' && (
            <p role="alert" className="notice err">
              {state.message}
            </p>
          )}
          {!state && <p className="helper">本机检查画面、声音和字幕，不修改工程。</p>}
          {report && (
            <section className="timeline-review-report" aria-label="审片报告">
              <strong role="status">
                {report.version} · {scopeName(scope)} · {actionable} 处需处理
              </strong>
              <div className="timeline-review-counts">
                <span>
                  <b>{report.summary.urgent}</b>优先核对
                </span>
                <span>
                  <b>{report.summary.review}</b>需复核
                </span>
                <span>
                  <b>{report.summary.info}</b>仅供参考
                </span>
              </div>
              <small>
                已覆盖 {report.coverage.length} 个区间 ·{' '}
                {(report.summary.coveredFrames / playback.state.fps).toFixed(2)} /{' '}
                {(report.frames / playback.state.fps).toFixed(2)} 秒
              </small>
              {scope.kind !== 'all' && (
                <details className="timeline-review-ranges">
                  <summary>查看成片时间范围</summary>
                  <div>
                    {report.coverage.map((range) => (
                      <small key={range.startFrame}>
                        {(range.startFrame / playback.state.fps).toFixed(2)}–
                        {(range.endFrame / playback.state.fps).toFixed(2)} 秒
                      </small>
                    ))}
                  </div>
                </details>
              )}
              {quality && (
                <div className="timeline-review-quality">
                  <strong>底片质检 {quality.score} / 100</strong>
                  <small>已检查 · {checked.join('、')}</small>
                  {!!missing.length && <small>未检查 · {missing.join('、')}</small>}
                  {quality.truncated && <small>底片质检仅返回部分疑点，实际数量可能更多。</small>}
                </div>
              )}
              {report.unchecked.length > 0 && (
                <p className="notice warn">未检查或待核对 · {report.unchecked.join('，')}</p>
              )}
              {report.visualTruncated && <p className="notice warn">画面疑点超过上限，仅列出部分结果。</p>}
              {report.quietTruncated && <p className="notice warn">低音量区间超过上限，仅列出部分结果。</p>}
              <p className="helper">
                点击条目循环定位。字幕与实录只在本机比对，字幕遮挡、语意和听感需人工核对。
              </p>
              <div className="transcript-heading">
                <Button
                  size="sm"
                  label="只看需处理"
                  aria-pressed={onlyActionable}
                  icon={onlyActionable ? <Icon name="check" size={14} /> : undefined}
                  disabled={!report.summary.info}
                  onClick={() => setOnlyActionable(!onlyActionable)}
                />
                <Button
                  size="sm"
                  label="AI 复核"
                  disabled={
                    disabled || !actionable || priority?.phase === 'done' || priority?.phase === 'failed'
                  }
                  onClick={() => void prioritize()}
                />
              </div>
              {priority?.phase === 'done' ? (
                <small role="status">
                  AI 已复核 {priority.sent} / {actionable} 项，建议优先核对 {priority.first.size}{' '}
                  项。本机分级不变。
                  {!priority.usageSaved && '本次用量记录未保存。'}
                </small>
              ) : priority?.phase === 'failed' ? (
                <p className="notice warn" role="alert">
                  AI 复核未获得有效结果，已保留本机报告。本次可能已计费，不会重发。
                </p>
              ) : priority?.phase === 'unavailable' ? (
                <small role="status">当前模型未启用、配置已变化或连接不可用。本机报告仍可使用。</small>
              ) : priority?.phase === 'sending' ? (
                <small role="status">AI 正在复核，收起报告不会撤回已发送的请求。</small>
              ) : priority?.phase === 'confirming' ? (
                <small role="status">正在核对模型配置，确认后才会发送。</small>
              ) : (
                actionable > 0 && <small>AI 仅复核编号、类型和时长，确认后发送，可能产生费用。</small>
              )}
              {issues.length > 0 ? (
                <div className="timeline-review-issues">
                  {issues.map((issue, index) => (
                    <Button
                      key={issue.kind + '-' + issue.startFrame + '-' + index}
                      className="timeline-review-item"
                      data-priority={issue.priority}
                      variant="bare"
                      disabled={!ready}
                      onClick={() => {
                        const range = report.coverage.find(
                          (item) => item.startFrame <= issue.startFrame && item.endFrame >= issue.endFrame
                        );
                        if (range)
                          playback.loop(
                            Math.max(range.startFrame, issue.startFrame - 18),
                            Math.min(range.endFrame, issue.endFrame + 18)
                          );
                      }}
                    >
                      <span className="timeline-review-title">
                        <b>{issue.label}</b>
                        <small>{levels[issue.priority]}</small>
                      </span>
                      {first?.has(issue) && <strong className="timeline-review-first">AI 建议优先</strong>}
                      <small>
                        {(issue.startFrame / playback.state.fps).toFixed(2)}–
                        {(issue.endFrame / playback.state.fps).toFixed(2)} 秒
                      </small>
                      {issue.detail && <small>{issue.detail}</small>}
                      <span>{issue.advice}</span>
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="helper">
                  {report.summary.info
                    ? '仅有参考标记，可取消筛选查看。'
                    : '已检查的范围内未发现需处理的问题。'}
                </p>
              )}
              <div className="transcript-heading">
                {showStop && playback.state.looping && (
                  <Button size="sm" label="停止循环" onClick={() => playback.command('pause')} />
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  label="收起报告"
                  onClick={() => {
                    if (playback.state.looping) playback.command('pause');
                    dismiss();
                  }}
                />
              </div>
            </section>
          )}
        </>
      )}
    </section>
  );
}
