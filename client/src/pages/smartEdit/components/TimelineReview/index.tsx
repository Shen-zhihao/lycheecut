// 在审片区展示本机检查的范围和疑点，按当前播放版本循环定位。
import { Button, Icon } from '@/components/ui';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import type { TimelineReviewController } from '@/pages/smartEdit/hooks/useTimelineReview';
import type { EditScope } from '@/pages/smartEdit/lib/editProposal';
import type { ReviewIssue } from '@/pages/smartEdit/lib/skillReview';
import './style.css';

const labels = {
  black_frames: '疑似黑场', static_picture: '画面长时间静止', scene_change: '镜头切换',
  cut_jump: '切点画面跳变', short_frame: '疑似短残帧', quiet: '混音低音量或留白',
  caption_bounds: '字幕越界', caption_overlap: '字幕重叠', alignment_unchecked: '时码待核对',
  missing_caption: '缺少字幕', number_difference: '字幕数字疑点', wording_difference: '字幕措辞疑点',
  script_number_difference: '原声数字疑点', script_wording_difference: '原声措辞疑点',
} satisfies Record<ReviewIssue['kind'], string>;

function scopeName(scope: EditScope) {
  return scope.kind === 'all' ? '全片' : scope.kind === 'clip' ? '当前片段' : '选中 ' + scope.ids.length + ' 句';
}

export default function TimelineReview({ review, playback, ready, selection, candidate, showStop }: {
  review: TimelineReviewController;
  playback: EditorPlayback;
  ready: boolean;
  selection: EditScope;
  candidate: boolean;
  showStop: boolean;
}) {
  const { state, start, disabled, dismiss } = review;
  const report = state?.phase === 'complete' ? state.report : undefined;
  const scope = state?.phase === 'complete' ? state.scope : selection;
  return <section className="timeline-review" aria-label="本机审片">
    {state?.phase === 'running' ? <>
      <p role="status" className="helper">{state.message}</p>
      <Button label="取消审片" size="sm" onClick={dismiss} />
    </> : <>
      <div className="transcript-heading">
        <Button size="sm" variant="secondary" icon={<Icon name="eye" />} label="一键审片"
          disabled={disabled} onClick={() => void start()} />
        <small>{candidate ? '候选' : '工程'} · {scopeName(selection)}</small>
      </div>
      {state?.phase === 'failed' && <p role="alert" className="notice err">{state.message}</p>}
      {!state && <p className="helper">本机检查画面、声音和字幕，不修改工程。</p>}
      {report && <section className="timeline-review-report" aria-label="审片报告">
        <strong role="status">{report.version} · {scopeName(scope)} · {report.issues.length} 处疑点</strong>
        <small>已检查 {report.coverage.length} 个区间，共 {(report.coverage.reduce((sum, item) => sum + item.endFrame - item.startFrame, 0) / 30).toFixed(2)} 秒</small>
        {report.unchecked.length > 0 && <p className="notice warn">未检查或待核对 · {report.unchecked.join('，')}</p>}
        {report.visualTruncated && <p className="notice warn">画面疑点超过 200 处，仅列出前 200 处。</p>}
        {report.quietTruncated && <p className="notice warn">低音量区间超过 200 处，仅列出前 200 处。</p>}
        <p className="helper">点击疑点循环查看。画面内容、字幕遮挡和听感请人工核对。</p>
        {report.issues.length > 0 && <div className="timeline-review-issues">
          {report.issues.map((issue, index) => <Button key={index} variant="bare" disabled={!ready}
            onClick={() => {
              const range = report.coverage.find(item => item.startFrame <= issue.startFrame && item.endFrame >= issue.endFrame);
              if (range) playback.loop(Math.max(range.startFrame, issue.startFrame - 18), Math.min(range.endFrame, issue.endFrame + 18));
            }}>
            <span>{labels[issue.kind]}</span>
            <small>{(issue.startFrame / 30).toFixed(2)}–{(issue.endFrame / 30).toFixed(2)} 秒</small>
            {issue.detail && <small>{issue.detail}</small>}
          </Button>)}
        </div>}
        <div className="transcript-heading">
          {showStop && playback.state.looping && <Button size="sm" label="停止循环" onClick={() => playback.command('pause')} />}
          <Button size="sm" variant="ghost" label="收起报告" onClick={() => {
            if (playback.state.looping) playback.command('pause');
            dismiss();
          }} />
        </div>
      </section>}
    </>}
  </section>;
}
