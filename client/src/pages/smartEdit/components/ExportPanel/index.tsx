// 多轨导出保留工作台监视器。选项独立滚动，文件规格和主操作始终可见。
import { BusyButton } from '@/components/Loading';
import { ExportWaiting } from '@/components/TaskWaiting';
import { Button, Icon, Input } from '@/components/ui';
import type { useBackgroundExport } from '@/pages/smartEdit/hooks/useBackgroundExport';
import { frameTime } from '@/hooks/useEditorPlayback';
import { invoke, isDesktop } from '@/native';
import { DeliveryControls, type DeliveryProps } from '@/pages/smartEdit/components/DeliveryControls';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { QualityReportView } from '@/pages/smartEdit/components/QualityReport';
import type { QualityIssue } from '@/domain/exportQuality';
import './style.css';

type ExportPanelProps = DeliveryProps & {
  app: EditorController;
  showCaptions: () => void;
  background: ReturnType<typeof useBackgroundExport>;
  qualityMessage?: string;
  onLocateQuality?: (issue: QualityIssue) => void;
  onSuggestQuality?: (issue: QualityIssue) => void;
};
function sizeLabel(bytes: number) {
  if (bytes < 1000000) return Math.max(1, Math.round(bytes / 1000)) + ' KB';
  return bytes >= 1000000000 ? (bytes / 1000000000).toFixed(2) + ' GB' : (bytes / 1000000).toFixed(1) + ' MB';
}
export function ExportPanel({
  app,
  state,
  disabled,
  showCaptions,
  background,
  qualityMessage,
  onLocateQuality,
  onSuggestQuality,
}: ExportPanelProps) {
  const { video, settings, captionRequired, problem, estimate, value, frames, extension } = state;
  const { canPause, message, resume } = app.timelineExportStatus(value);
  const outputIssue = captionRequired && app.captionProblem;
  const active = app.renderMode === 'export' && Boolean(app.activeTask);
  const quality = app.exportQuality;
  const canReview = quality?.source && !disabled && !background.busy;
  const blocked = disabled || !isDesktop || Boolean(problem || outputIssue);
  const duration = frames ? frameTime(frames.end - frames.start, state.source.fps) : '';
  const kind = settings.kind === 'subtitles' ? '字幕' : video ? '视频' : '音频';
  const status = /\.(srt|ass)$/i.test(app.output)
    ? '字幕已保存'
    : /\.(mp3|wav|m4a)$/i.test(app.output)
      ? '音频已保存'
      : '成片已保存';
  return (
    <section className="delivery-layout" aria-label="导出设置" data-editor-shortcuts="off">
      <div className="delivery-scroll">
        <div className="queue-links">
          <Button
            variant="ghost"
            size="sm"
            icon={<Icon name="list" size={15} />}
            onClick={() => background.open('queue')}
          >
            {background.count ? '队列 · ' + background.count : '任务队列'}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => background.open('history')}>
            导出历史
          </Button>
        </div>
        <DeliveryControls state={state} disabled={disabled} />
        {video && (
          <label className="check delivery-burn">
            <Input
              type="checkbox"
              disabled={disabled}
              checked={app.subtitles}
              onChange={(event) => app.setSubtitles(event.target.checked)}
            />
            烧录字幕
          </label>
        )}
        {outputIssue && (
          <div role="alert" className="notice warn">
            {outputIssue}
            <Button size="sm" variant="secondary" disabled={disabled} onClick={showCaptions}>
              检查字幕
            </Button>
          </div>
        )}
        {state.profile && video && (
          <p className="delivery-note">自定义编码按整片合成。使用默认编码可在支持的工程中分段续渲。</p>
        )}
        {app.activeTask && app.renderMode !== 'export' && (
          <BusyButton className="button secondary" onClick={() => app.run(app.closePreview)}>
            关闭预览
          </BusyButton>
        )}
        {app.output && (
          <div className="delivery-saved">
            <p className="notice ok" role="status">
              {app.exportFingerprint !== app.fingerprint
                ? status + ' · 工程已修改'
                : app.movieReview?.checked && status === '成片已保存'
                  ? status + ' · 文件核验通过'
                  : status}
            </p>
            <BusyButton
              className="button secondary"
              onClick={() => app.run(() => invoke('show_output', { path: app.output }))}
            >
              在文件夹中查看
            </BusyButton>
            {quality && (
              <>
                {!quality.source && (
                  <p className="delivery-note" role="status">
                    这份质检报告只读。请重新导出当前工程后再定位或修复。
                  </p>
                )}
                {qualityMessage && (
                  <p className="delivery-note" role="status">
                    {qualityMessage}
                  </p>
                )}
                <QualityReportView
                  report={quality.report}
                  onLocate={canReview ? onLocateQuality : undefined}
                  onSuggest={canReview ? onSuggestQuality : undefined}
                />
              </>
            )}
          </div>
        )}
      </div>
      <div className="delivery-footer">
        {message && (
          <div className="notice warn" role="status">
            <p>{message}</p>
            {resume && !problem && (
              <BusyButton className="button secondary" disabled={blocked} onClick={() => app.run(resume)}>
                继续导出
              </BusyButton>
            )}
          </div>
        )}
        {app.render?.type === 'error' && !app.activeTask && !message && (
          <p className="notice err" role="alert">
            导出失败，请检查素材和导出设置。
          </p>
        )}
        {active ? (
          <ExportWaiting
            event={app.render}
            active
            canPause={canPause}
            cancel={() => app.run(app.cancelExport)}
          />
        ) : (
          <>
            {problem ? (
              <p role="alert" className="delivery-problem">
                {problem}
              </p>
            ) : (
              <div className="delivery-summary" role="status">
                <strong>
                  {extension.toUpperCase()}
                  <span>
                    {video
                      ? state.width + ' × ' + state.height + ' · ' + settings.fps + ' fps'
                      : settings.kind === 'audio'
                        ? '48 kHz · 双声道'
                        : '独立字幕'}
                  </span>
                </strong>
                <div>
                  <span>{duration}</span>
                  {estimate !== undefined && <span>预计 {sizeLabel(estimate)}</span>}
                </div>
              </div>
            )}
            {background.issue && (
              <p role="alert" className="delivery-problem">
                {background.issue}
              </p>
            )}
            <div className="queue-choices">
              <Button
                size="sm"
                variant="secondary"
                disabled={blocked || background.busy}
                onClick={background.single}
                title="选择文件夹，在后台导出当前设置"
              >
                后台导出
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={disabled || !isDesktop || background.busy}
                onClick={() => background.open('batch')}
                title="组合时间线与平台预设"
              >
                批量导出
              </Button>
            </div>
            <BusyButton
              className="button primary"
              showLoadingLabel
              disabled={blocked || background.busy}
              onClick={() => app.run(() => app.startExport(value))}
            >
              {video && (value || problem) ? '导出所选版本' : '导出' + kind}
            </BusyButton>
          </>
        )}
      </div>
    </section>
  );
}
