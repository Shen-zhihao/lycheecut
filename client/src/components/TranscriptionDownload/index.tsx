// 在文稿和字幕面板展示本地转写模型的下载进度。
import { Icon, ProgressBar } from '@/components/ui';
import './style.css';

export default function TranscriptionDownload({ percent }: { percent?: number }) {
  const known = typeof percent === 'number' && Number.isFinite(percent);
  return (
    <div className="transcription-download">
      <span className="transcription-download-icon">
        <Icon name="download" size={16} />
      </span>
      <ProgressBar label="正在下载转写模型" value={percent} hasValueLabel isIndeterminate={!known} />
      <div className="transcription-download-info" role="status">
        <div>正在准备所选模型，校验完成后自动转写。</div>
        <div>素材留在本机，后续可离线使用。</div>
      </div>
    </div>
  );
}
