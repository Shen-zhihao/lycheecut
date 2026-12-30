// 媒体任务会锁定工作区，取消按钮放入独立对话框，支持 Escape 中止。
import { Button, FormDialog, ProgressBar } from '@/components/ui';
import type { MediaProgress } from '@/lib/scopedMedia';
export default function VisionProgress({
  title,
  progress,
  onCancel,
}: {
  title: string;
  progress: MediaProgress;
  onCancel: () => void;
}) {
  const label = progress.stage === 'download-model' ? '正在下载并校验本地模型' : title;
  return (
    <FormDialog
      title={label}
      onClose={onCancel}
      size="compact"
      height="content"
      trackChanges={false}
      actions={
        <Button autoFocus onClick={onCancel}>
          取消分析
        </Button>
      }
    >
      <ProgressBar
        label={label}
        value={progress.percent}
        isIndeterminate={progress.percent === undefined}
        hasValueLabel
      />
      <p>处理仅在本机进行。取消后保留之前的结果。</p>
    </FormDialog>
  );
}
