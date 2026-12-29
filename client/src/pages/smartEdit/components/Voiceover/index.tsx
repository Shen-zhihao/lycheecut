// 为独立音轨录制或选择旁白，先在本机试听，确认后再加入工程。
import { Button, FormDialog, Icon, Input } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import { isDesktop } from '@/native';
import { useVoiceover, type VoiceoverProps } from '@/pages/smartEdit/components/Voiceover/hooks/useVoiceover';
import { audioExtensions } from '@/pages/smartEdit/components/Voiceover/lib/placement';
import './style.css';

export default function Voiceover(props: VoiceoverProps) {
  const { app, trackId, frame, onClose } = props;
  const { stage, audio, input, space, changed, blocked, saving, message, start, reset, choose, confirm } =
    useVoiceover(props);
  if (changed) return null;

  const track = app.timeline?.tracks.find((item) => item.id === trackId);
  const canRecord =
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof AudioContext !== 'undefined' &&
    typeof AudioContext.prototype.createScriptProcessor === 'function';
  const problem = !isDesktop ? '请在桌面应用中录制或导入旁白。' : blocked;
  const busy = Boolean(problem) || saving;
  const elapsed = stage.kind === 'recording' ? stage.seconds : stage.kind === 'preview' ? stage.duration : 0;
  const status = {
    idle: {
      title: '麦克风未开启',
      hint: canRecord
        ? '点击“开始录音”后才使用麦克风。也可以直接选择本地音频。'
        : '当前环境不支持麦克风录音，请选择本地音频。',
    },
    requesting: { title: '等待麦克风授权', hint: '请在系统提示中选择是否允许使用麦克风。' },
    recording: { title: '正在录音', hint: '到达可录时长后自动停止。停止后可试听或重录。' },
    preview: { title: '试听旁白', hint: '确认后才加入工程，原有片段保持原位。' },
  }[stage.kind];

  return (
    <FormDialog
      title="录制旁白"
      size="compact"
      onClose={onClose}
      closeDisabled={saving}
      trackChanges={false}
      feedback={problem || message}
      actions={
        <>
          <Button disabled={saving} onClick={onClose}>
            取消
          </Button>
          {stage.kind === 'idle' && (
            <Button
              variant="primary"
              icon={<Icon name="mic" />}
              disabled={busy || !canRecord}
              onClick={start}
            >
              开始录音
            </Button>
          )}
          {stage.kind === 'requesting' && <Button onClick={reset}>取消申请</Button>}
          {stage.kind === 'recording' && (
            <Button variant="primary" onClick={stage.stop}>
              停止录音
            </Button>
          )}
          {stage.kind === 'preview' && (
            <>
              <Button disabled={saving} onClick={reset}>
                重录
              </Button>
              <Button variant="primary" disabled={busy || !stage.duration} loading={saving} onClick={confirm}>
                确认加入音轨
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="voiceover">
        <div className="voiceover-target">
          <strong title={track?.name}>{track?.name}</strong>
          <span>
            起点（源时码）<time>{frameTime(frame, app.timeline?.fps ?? 30)}</time>
          </span>
        </div>
        <div className="voiceover-monitor">
          <div className="voiceover-status">
            <strong role="status">
              <Icon name={stage.kind === 'preview' ? 'volume' : 'mic'} size={16} />
              {status.title}
            </strong>
            <span>
              <time>{frameTime(Math.floor((elapsed ?? 0) * 30 + 0.01), 30).slice(3)}</time>
              {' / '}
              <time title="最长可录时长">{frameTime(space.frames, app.timeline?.fps ?? 30).slice(3)}</time>
            </span>
          </div>
          {stage.kind === 'recording' && <progress aria-label="麦克风输入电平" value={stage.peak} max={1} />}
          {stage.kind === 'preview' && (
            <>
              <span className="voiceover-name" title={stage.file.name}>
                {stage.file.name}
              </span>
              <audio ref={audio} aria-label="试听旁白" controls preload="metadata" />
            </>
          )}
          {!problem && <p>{status.hint}</p>}
        </div>
        <Input
          ref={input}
          hidden
          type="file"
          accept={audioExtensions.join(',')}
          disabled={busy}
          onChange={(event) => {
            const selected = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (selected) choose(selected);
          }}
        />
        {(stage.kind === 'idle' || stage.kind === 'preview') && (
          <Button
            size="sm"
            disabled={busy}
            icon={<Icon name="upload" size={15} />}
            onClick={() => input.current?.click()}
          >
            选择本地音频
          </Button>
        )}
      </div>
    </FormDialog>
  );
}
