// 管理一次旁白的录制、试听和确认，弹窗关闭时释放设备和试听地址。
import { useLayoutEffect, useRef, useState } from 'react';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';
import { isMac } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  addVoiceover,
  audioFileProblem,
  sameVoiceoverDraft,
  voiceoverBusy,
  voiceoverSpace,
} from '@/pages/smartEdit/components/Voiceover/lib/placement';
import {
  recordVoiceover,
  type VoiceoverProgress,
} from '@/pages/smartEdit/components/Voiceover/lib/recording';

export type VoiceoverProps = {
  app: EditorController;
  trackId: string;
  frame: number;
  onClose: () => void;
};

type Stage =
  | { kind: 'idle' }
  | { kind: 'requesting' }
  | ({ kind: 'recording' } & VoiceoverProgress)
  | { kind: 'preview'; file: File; duration?: number };

function recordingFeedback(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return isMac
        ? '未获得麦克风权限。请在“系统设置 → 隐私与安全性 → 麦克风”中允许“LycheeCut”，或选择本地音频。'
        : '未获得麦克风权限。请在系统设置中允许使用麦克风，或选择本地音频。';
    if (error.name === 'DataError') return '录音不足一帧，请重新录制。';
    if (error.name === 'NotReadableError') return '录音中断，请检查麦克风后重试，或选择本地音频。';
  }
  return '麦克风不可用，请检查输入设备，或选择本地音频。';
}

export function useVoiceover({ app, trackId, frame, onClose }: VoiceoverProps) {
  const ownerDocument = useWorkspaceDocument();
  const initial = useRef({ app, trackId, frame }).current;
  const latest = useRef<EditorController | null>(app);
  const active = useRef<AbortController | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const file = stage.kind === 'preview' ? stage.file : undefined;
  const changed =
    initial.trackId !== trackId || initial.frame !== frame || !sameVoiceoverDraft(initial.app, app);
  const space = voiceoverSpace(app.timeline, trackId, frame);
  const blocked =
    space.problem ||
    (voiceoverBusy(app) || (app.localFilesBusy && !saving) ? '工程正在处理其他任务，请稍后再试。' : '');

  useLayoutEffect(() => {
    latest.current = changed ? null : app;
    if (changed) onClose();
    if ((changed || blocked) && active.current) {
      active.current.abort();
      active.current = null;
      setStage({ kind: 'idle' });
    }
  }, [app, blocked, changed, onClose]);

  useLayoutEffect(() => {
    const release = () => {
      latest.current = null;
      active.current?.abort();
      active.current = null;
    };
    const view = ownerDocument.defaultView;
    // 弹窗内的拖放不能冒泡到工作区并绕过旁白确认。
    const dialog = input.current?.closest('dialog');
    const preventDrop = (event: DragEvent) => event.preventDefault();
    dialog?.addEventListener('drop', preventDrop);
    view?.addEventListener('pagehide', release);
    return () => {
      dialog?.removeEventListener('drop', preventDrop);
      view?.removeEventListener('pagehide', release);
      release();
    };
  }, [ownerDocument]);

  useLayoutEffect(() => {
    const player = audio.current;
    if (changed || !file || !player) return;
    const url = URL.createObjectURL(file);
    player.onloadedmetadata = () => {
      const duration = player.duration;
      const frames = Math.floor(duration * (app.timeline?.fps ?? 30) + 0.01);
      if (!Number.isFinite(duration) || frames < 1 || duration > 600 || frames > space.frames) {
        setMessage('音频时长无效或超出可用空隙，请重录或选择更短的音频。');
        return;
      }
      setStage({ kind: 'preview', file, duration });
    };
    player.onerror = () => {
      setStage({ kind: 'preview', file });
      setMessage('无法试听这份音频，请重新录制或选择可播放的音频。');
    };
    player.src = url;
    return () => {
      player.onloadedmetadata = null;
      player.onerror = null;
      player.pause();
      player.removeAttribute('src');
      player.load();
      URL.revokeObjectURL(url);
    };
  }, [changed, file, space.frames]);

  function reset() {
    active.current?.abort();
    active.current = null;
    setStage({ kind: 'idle' });
    setMessage('');
  }

  async function start() {
    if (active.current || blocked || changed || stage.kind !== 'idle') return;
    const controller = new AbortController();
    active.current = controller;
    setStage({ kind: 'requesting' });
    setMessage('');
    try {
      const take = await recordVoiceover(
        space.frames,
        controller.signal,
        (progress) => {
          if (!controller.signal.aborted) setStage({ kind: 'recording', ...progress });
        },
        app.timeline?.fps ?? 30
      );
      if (take && !controller.signal.aborted) setStage({ kind: 'preview', file: take });
    } catch (error) {
      if (controller.signal.aborted) return;
      setStage({ kind: 'idle' });
      setMessage(recordingFeedback(error));
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  function choose(selected: File) {
    if (changed || blocked || saving || active.current) return;
    const problem = audioFileProblem(selected);
    setMessage(problem);
    if (!problem) setStage({ kind: 'preview', file: selected });
  }

  async function confirm() {
    if (saving || blocked || changed || stage.kind !== 'preview' || !stage.duration) return;
    audio.current?.pause();
    setMessage('');
    setSaving(true);
    try {
      await addVoiceover(app, () => latest.current, trackId, frame, stage.file);
      if (latest.current) {
        app.setNotice('旁白已加入音轨，可撤销。');
        onClose();
      }
    } catch (error) {
      if (latest.current) setMessage(error instanceof Error ? error.message : '未能加入旁白，请稍后重试。');
    } finally {
      if (latest.current) setSaving(false);
    }
  }

  return { stage, audio, input, space, changed, blocked, saving, message, start, reset, choose, confirm };
}
