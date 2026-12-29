// 按成片时基展示本地规则质检。只有前台提供回调时才能定位和预览修复。
import { useId } from 'react';
import { Badge, Button } from '@/components/ui';
import {
  qualityLabel,
  type QualityReport,
  type QualityCheck,
  type QualityIssue,
} from '@/domain/exportQuality';
import { frameTime } from '@/hooks/useEditorPlayback';
import './style.css';

const checks: Record<QualityCheck, string> = {
  picture: '画面',
  audio: '音频',
  sync: '音画同步',
  captions: '字幕',
  cuts: '剪辑点',
  mix: '混音',
  crop: '取景',
  repeat: '重复画面',
};
const advice: Record<QualityIssue['kind'], string> = {
  black_frames: '画面亮度接近全黑。检查片段间隙和淡入淡出，确认是否需要补齐画面。',
  static_picture: '连续画面变化很小。检查是否有意定格，必要时缩短停留时间。',
  repeat_picture: '不同位置的画面相似。对照相邻镜头，检查是否重复插入了片段。',
  short_frame: '画面持续时间很短。逐帧检查剪辑点，移除意外残留的闪帧。',
  audio_peak: '声音接近峰值上限，可能失真。降低增益后试听响亮段落。',
  audio_drop: '声音在短时间内明显减弱。检查剪辑点、静音设置和音量曲线。',
  long_silence: '音量持续偏低。确认是否需要保留停顿，检查原声轨道。',
  av_offset: '音画时间信息存在偏差。对照动作与声音，检查轨道起点。',
  caption_bounds: '字幕可能超出安全区域。检查边距，调整字号或字幕位置。',
  caption_overlap: '多条字幕在同一时间显示。核对前一句的结束时间和后一句的起点。',
  caption_silence: '字幕显示时声音较弱。试听对应片段，检查字幕是否提前或延后。',
  cut_speech: '剪辑点靠近语音，可能截断话音。试听前后两句，把切点移到停顿处。',
  music_mask: '配乐与人声重叠时音量可能偏高。降低配乐后检查对白清晰度。',
  crop_risk: '画幅变化可能裁掉画面边缘。检查人物和文字，调整取景位置。',
};
const repairable = new Set<QualityIssue['kind']>([
  'audio_peak',
  'caption_bounds',
  'music_mask',
  'caption_overlap',
]);

type QualityReportProps = {
  report: QualityReport;
  onLocate?: (issue: QualityIssue) => void;
  onSuggest?: (issue: QualityIssue) => void;
};

export function QualityReportView({ report, onLocate, onSuggest }: QualityReportProps) {
  const title = useId();
  const { issues, fps, truncated } = report;
  const covered = report.checks.map((check) => checks[check]);
  const missing = Object.values(checks).filter((label) => !covered.includes(label));
  return (
    <section className="quality-report" aria-labelledby={title} data-editor-shortcuts="off">
      <header className="quality-report-heading">
        <h3 id={title}>成片质检</h3>
        <span>
          规则评分 <strong>{report.score}</strong> / 100
        </span>
        <span>
          {truncated ? '至少 ' : '共 '}
          {issues.length} 处疑点
        </span>
      </header>
      <div className="quality-report-coverage">
        <p>
          <b>已检查</b>
          {covered.join('、') || '无'}
        </p>
        <p>
          <b>未检查</b>
          {missing.join('、') || '无'}
        </p>
        <p>
          规则评分仅供复核。音画同步依据时间信息推断，不识别唇形。取景风险依据裁切范围推断，不做主体追踪。
        </p>
      </div>
      {truncated && (
        <p className="quality-report-truncated" role="status">
          报告已截断，仅列出部分疑点，实际总数可能更多。
        </p>
      )}
      {!covered.length ? (
        <p>本次未执行质检，无法判断成片质量。</p>
      ) : (
        !issues.length && !truncated && <p>已检查项目中未发现疑点。</p>
      )}
      {issues.length > 0 && (
        <>
          <p className="quality-report-clock">
            成片时间码 · {fps} 帧/秒 · 不含结束帧
            {report.offset > 0 && ' · 工程起点 ' + frameTime(report.offset, 30) + '（30 帧/秒）'}
          </p>
          <div className="quality-report-list" role="list" aria-label="质检疑点">
            {issues.map((issue, index) => {
              const warning = issue.severity === 'warning';
              const suggest = repairable.has(issue.kind) ? onSuggest : undefined;
              const label = qualityLabel(issue.kind);
              return (
                <div role="listitem" key={index} aria-label={label} className="quality-report-issue">
                  <div className="quality-report-line">
                    <Badge variant={warning ? 'warning' : 'neutral'} label={warning ? '警告' : '需复核'} />
                    <strong>{label}</strong>
                  </div>
                  <div className="quality-report-time">
                    <span>{frameTime(issue.startFrame, fps)}</span>–
                    <span>{frameTime(issue.endFrame, fps)}</span>
                  </div>
                  <p>{advice[issue.kind]}</p>
                  {(onLocate || suggest) && (
                    <div className="quality-report-actions">
                      {onLocate && (
                        <Button size="sm" onClick={() => onLocate(issue)}>
                          定位
                        </Button>
                      )}
                      {suggest && (
                        <Button variant="secondary" size="sm" onClick={() => suggest(issue)}>
                          预览修复
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
