// 展示单条导出摘要及当前状态允许的操作，不接收工程内容或输出路径。
import { useId, useState } from 'react';
import { Badge, Button, Icon, ProgressBar } from '@/components/ui';
import type { QueueAction, QueueItem } from '@/domain/exportQueue';
import { QualityReportView } from '@/pages/smartEdit/components/QualityReport';

const statusLabels: Record<QueueItem['status'], string> = {
  queued: '排队中',
  running: '导出中',
  pausing: '正在暂停',
  paused: '已暂停',
  cancelling: '正在取消',
  cancelled: '已取消',
  failed: '导出失败',
  completed: '已完成',
  interrupted: '已中断',
};
const stages: Record<string, string> = {
  starting: '启动媒体处理',
  prepare: '准备素材',
  preparing: '准备素材',
  preprocess: '预处理素材',
  extract: '提取素材帧',
  probe: '读取视频信息',
  'waiting-media': '等待本地媒体任务结束',
  'checking-encoder': '选择可用编码器',
  'range-render': '合成选定范围',
  'segment-render': '渲染多轨分段',
  'segment-reuse': '复用已完成分段',
  'segment-join': '拼接多轨分段',
  'mlt-encode': '合成并编码多轨视频',
  'ffmpeg-encode': '编码视频',
  'delivery-encode': '编码所选版本',
  'sequence-encode': '顺序剪辑编码',
  'caption-encode': '合成字幕',
  'subtitle-write': '写入独立字幕',
  'audio-mix': '保留原画面并混音',
  'audio-normalize': '调整音频响度',
  'audio-encode': '混音并编码音频',
  'encoder-fallback': '切换兼容编码方式',
  'copy-base': '写入视频文件',
  'cache-hit': '复用已校验的媒体结果',
  'verify-base': '检查编码结果',
  'verify-probe': '核对成片规格',
  'verify-decode': '逐帧核验画面和音频',
  'verify-hash': '校验成片文件',
  render: '渲染画面',
  encode: '编码视频',
  mux: '封装音视频',
  joining: '拼接片段',
  'retiming-source': '准备变速原片',
  verify: '检查输出文件',
  publishing: '保存完整输出',
  completed: '处理完成',
  done: '处理完成',
};
const backends: Record<string, string> = {
  cpu: 'CPU',
  videotoolbox: 'VideoToolbox',
  nvenc: 'NVENC',
  qsv: 'QSV',
  amf: 'AMF',
  copy: '保留原视频流',
};
const timestamp = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  hour12: false,
});

function elapsed(milliseconds: number) {
  if (milliseconds < 1000) return '不足 1 秒';
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  return (minutes ? minutes + ' 分 ' : '') + (seconds % 60) + ' 秒';
}

function fileSize(bytes: number) {
  if (bytes < 1000) return bytes + ' B';
  if (bytes < 1000000) return Math.round(bytes / 1000) + ' KB';
  return bytes >= 1000000000 ? (bytes / 1000000000).toFixed(2) + ' GB' : (bytes / 1000000).toFixed(1) + ' MB';
}

type QueueRowProps = {
  item: QueueItem;
  history: boolean;
  disabled: boolean;
  onAction: (action: QueueAction, id?: string) => void;
};

export function QueueRow({ item, history, disabled, onAction }: QueueRowProps) {
  const { id, status, stage, backend, percent, bytes, createdAt, finishedAt } = item;
  const completed = status === 'completed';
  const [expanded, setExpanded] = useState(false);
  const reportId = useId();
  const quality = history && completed ? item.quality : undefined;
  const failed = status === 'failed' || status === 'interrupted';
  const progress =
    percent !== undefined && Number.isFinite(percent)
      ? Math.floor(Math.max(0, Math.min(100, percent)))
      : undefined;
  const encoding = backend && Object.hasOwn(backends, backend) ? backends[backend] : undefined;
  const stageLabel = stage && Object.hasOwn(stages, stage) ? stages[stage] : '正在处理';
  const time = new Date(finishedAt ?? createdAt);
  return (
    <li className="export-queue-row" tabIndex={0} aria-label={item.fileName}>
      <div className="export-queue-info">
        <div className="export-queue-name">
          <strong>{item.fileName}</strong>
          <Badge
            label={statusLabels[status]}
            variant={
              completed
                ? 'success'
                : failed
                  ? 'error'
                  : status === 'paused'
                    ? 'warning'
                    : status === 'running'
                      ? 'info'
                      : 'neutral'
            }
          />
        </div>
        <div className="export-queue-meta">
          <span>{item.projectName}</span>
          <span>{item.label}</span>
          {encoding && <span>{encoding}</span>}
        </div>
        {history && (
          <div className="export-queue-meta">
            {Number.isFinite(time.getTime()) && (
              <time dateTime={time.toISOString()}>{timestamp.format(time)}</time>
            )}
            {finishedAt !== undefined && finishedAt >= createdAt && (
              <span>总耗时 {elapsed(finishedAt - createdAt)}</span>
            )}
            {bytes !== undefined && bytes >= 0 && <span>{fileSize(bytes)}</span>}
          </div>
        )}
        {!history && status !== 'queued' && (status === 'running' || progress !== undefined) && (
          <ProgressBar
            label={status === 'running' ? stageLabel : '导出进度'}
            value={progress}
            hasValueLabel
            active={status === 'running'}
          />
        )}
        {item.message && (
          <p className="export-queue-message" data-failed={failed}>
            {item.message}
          </p>
        )}
      </div>
      <div className="export-queue-actions">
        {(status === 'running' || status === 'queued') && (
          <Button size="sm" disabled={disabled} onClick={() => onAction('pause', id)}>
            暂停
          </Button>
        )}
        {status === 'paused' && (
          <Button size="sm" disabled={disabled} onClick={() => onAction('resume', id)}>
            恢复
          </Button>
        )}
        {status === 'queued' && (
          <Button size="sm" disabled={disabled} onClick={() => onAction('first', id)}>
            置顶
          </Button>
        )}
        {!history && status !== 'cancelling' && (
          <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onAction('cancel', id)}>
            取消
          </Button>
        )}
        {quality && (
          <Button
            size="sm"
            aria-expanded={expanded}
            aria-controls={reportId}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? '收起质检报告' : '查看质检报告'}
          </Button>
        )}
        {completed && (
          <Button
            size="sm"
            title="在文件夹中查看"
            icon={<Icon name="search" />}
            disabled={disabled}
            onClick={() => onAction('reveal', id)}
          >
            定位
          </Button>
        )}
        {status === 'failed' && item.retryable && (
          <Button size="sm" disabled={disabled} onClick={() => onAction('retry', id)}>
            重试
          </Button>
        )}
      </div>
      {quality && (
        <div className="export-queue-quality" id={reportId} hidden={!expanded}>
          {expanded && <QualityReportView report={quality} />}
        </div>
      )}
    </li>
  );
}
