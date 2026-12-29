// 本地导出与生成任务的等待状态和取消入口。
import { useEffect, useState } from 'react';
import ElapsedTime from '@/components/ElapsedTime';
import type { Job } from '@/api';
import { segmentProgress, type RenderEvent } from '@/native';
import Status from '@/components/Status';
import {
  BusyButton,
  FlowFrame,
  ProgressBar,
  Skeleton,
  SoundWave,
  TaskIndicator,
  jobPercent,
  percent,
  processingStates,
  useDelayed,
} from '@/components/Loading';

import './style.css';

export function AiWaiting({
  job,
  title,
  cancel,
}: {
  job: Job;
  title: string;
  cancel: () => Promise<unknown>;
}) {
  const processing = processingStates.includes(job.status);
  const active = processing || job.status === 'queued';
  const visible = useDelayed(active);
  if (!active || !visible) return null;
  return (
    <FlowFrame active={processing} variant="ai" className="ai-waiting">
      <div className="waiting-heading">
        {visible && (processing ? <SoundWave /> : <TaskIndicator status="queued" />)}
        <strong>{title}</strong>
        <ElapsedTime start={Date.parse(job.created_at || '')} end={null} />
        <BusyButton className="button small ghost" onClick={cancel}>
          取消
        </BusyButton>
      </div>
      <Status value={job.status} />
      <ProgressBar value={jobPercent(job.progress)} active={active} />
      {visible && processing && (
        <div className="waiting-text">
          <Skeleton />
          <Skeleton shape="short" />
          <Skeleton />
          <Skeleton shape="short" />
        </div>
      )}
    </FlowFrame>
  );
}

const backends: Record<string, string> = {
  cpu: 'CPU 软件编码',
  copy: '保留原视频流',
  videotoolbox: 'VideoToolbox 硬件编码',
  nvenc: 'NVENC 硬件编码',
  qsv: 'QSV 硬件编码',
  amf: 'AMF 硬件编码',
};
const stages: Record<string, string> = {
  'subtitle-write': '写入独立字幕',
  'audio-encode': '混音并编码音频',
  'range-render': '只合成选定范围',
  'audio-mix': '保留原画面并混音',
  'segment-render': '渲染多轨分段',
  'segment-reuse': '复用已完成分段',
  'segment-join': '拼接多轨分段',
  'delivery-encode': '编码所选版本',
  'audio-normalize': '调整音频响度',
  'ffmpeg-encode': '编码视频',
  'sequence-encode': '顺序剪辑编码',
  'verify-base': '检查编码结果',
  'copy-base': '写入视频文件',
  'verify-probe': '核对成片规格',
  'verify-decode': '逐帧核验画面和音频',
  'verify-hash': '校验成片文件',
  'checking-encoder': '选择可用编码器',
  'encoder-fallback': '切换兼容编码方式',
  'cache-hit': '复用已校验的媒体结果',
  'waiting-media': '等待本地媒体任务结束',
  publishing: '保存完整输出',
  'caption-encode': '合成字幕',
  joining: '拼接片段',
  'retiming-source': '准备变速原片',
  starting: '启动媒体处理',
  probe: '读取视频信息',
  normalizing: '规范化片段',
  verify: '检查输出文件',
  completed: '处理完成',
  prepare: '准备素材',
  preparing: '准备素材',
  preprocess: '预处理素材',
  extract: '提取素材帧',
  render: '渲染场景',
  rendering: '渲染场景',
  encode: '编码视频',
  encoding: '编码视频',
  mux: '封装音视频',
  muxing: '封装音视频',
  concat: '拼接片段',
  download: '读取素材',
  normalize: '规范化片段',
  compose: '合成视频',
  export: '导出视频',
  done: '处理完成',
  'mlt-encode': '合成并编码多轨视频',
};
function stageEstimate(event: RenderEvent | null) {
  if (
    !event ||
    ![
      'sequence-encode',
      'mlt-encode',
      'caption-encode',
      'verify-decode',
      'segment-render',
      'segment-join',
      'delivery-encode',
      'audio-normalize',
      'ffmpeg-encode',
    ].includes(event.stage ?? '')
  )
    return;
  const { speed, remainingSeconds } = event;
  if (
    typeof speed !== 'number' ||
    !Number.isFinite(speed) ||
    speed <= 0 ||
    typeof remainingSeconds !== 'number' ||
    !Number.isSafeInteger(remainingSeconds) ||
    remainingSeconds <= 0
  )
    return;
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  const time = minutes ? minutes + ' 分' + (seconds ? ' ' + seconds + ' 秒' : '') : seconds + ' 秒';
  return (speed < 0.1 ? '<0.1' : speed.toFixed(1)) + '× · 本阶段约剩 ' + time;
}

export function ExportWaiting({
  event,
  active,
  title = '本地导出',
  cancel,
  canPause,
}: {
  event: RenderEvent | null;
  active: boolean;
  title?: string;
  cancel: () => Promise<unknown>;
  canPause?: boolean;
}) {
  const visible = useDelayed(active);
  const value = event?.percent != null ? percent(event.percent) : jobPercent(event?.progress);
  const estimate = stageEstimate(event);
  const [expired, setExpired] = useState<RenderEvent | null>(null);
  useEffect(() => {
    if (!active || !estimate) return;
    const timeout = setTimeout(() => setExpired(event), 8000);
    return () => clearTimeout(timeout);
  }, [active, event, estimate]);
  const stage =
    event?.stage && Object.hasOwn(stages, event.stage)
      ? stages[event.stage]
      : event?.stage
        ? '正在处理（阶段未识别）'
        : '等待处理阶段';
  const chunks = event && segmentProgress(event);
  const backend =
    event?.backend && Object.hasOwn(backends, event.backend) ? backends[event.backend] : undefined;
  if (!visible) return null;
  return (
    <section className="export-waiting" aria-label={title}>
      <div className="export-waiting-details">
        <div className="waiting-heading">
          <strong>{title}</strong>
          <BusyButton className="button small secondary" onClick={cancel}>
            {canPause ? '暂停并保留进度' : '取消'}
          </BusyButton>
        </div>
        <div className="export-stage">
          <span role="status">{stage}</span>
          {value != null && <strong>{Math.floor(value)}%</strong>}
        </div>
        <ProgressBar value={value} active={active} />
        {chunks && (
          <p className="export-estimate">
            已完成 {chunks.completed}/{chunks.total} 段
            {chunks.reused !== undefined && ' · 已复用 ' + chunks.reused + ' 段'}
          </p>
        )}
        {backend && <p className="export-estimate">{backend}</p>}
        {estimate && expired !== event && <p className="export-estimate">{estimate}</p>}
      </div>
    </section>
  );
}
