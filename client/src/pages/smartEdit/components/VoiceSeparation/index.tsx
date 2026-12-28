// 在时间线菜单内选择本地声部，确认后一次写入，取消不改变工程。
import { useMemo, useState } from 'react';
import { Button, Icon } from '@/components/ui';
import type { TimelineClip } from '@/domain/timeline';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  restoreVoice,
  separateVoice,
  voiceAction,
  type VoiceChoice,
} from '@/pages/smartEdit/lib/voiceSeparation';
import './style.css';

interface VoiceSeparationProps {
  app: EditorController;
  editing: MultitrackEditing;
  clip: TimelineClip;
  locked: boolean;
  close: () => void;
}

const choices = [
  ['both', '保留两者'],
  ['voice', '只留人声'],
  ['background', '只留背景声'],
] as const satisfies readonly (readonly [VoiceChoice, string])[];

export default function VoiceSeparation({ app, editing, clip, locked, close }: VoiceSeparationProps) {
  const [choice, setChoice] = useState<VoiceChoice>('both');
  const [opened] = useState(() => ({
    timeline: editing.t,
    revision: app.editorRevision,
    tab: app.timelineBook.activeId,
    generation: app.editorProject.generation,
    assetId: app.assets[clip.asset]?.asset_id,
    clip,
  }));
  const action = voiceAction(editing.t, clip);
  const video = editing.t.tracks.some((track) => track.id === clip.track && track.kind === 'video');
  const blocked =
    locked ||
    !app.timelineActive ||
    Boolean(editing.draft || editing.ripple) ||
    app.timeline !== editing.t ||
    editing.t !== opened.timeline ||
    opened.clip !== clip ||
    !editing.t.clips.includes(clip) ||
    app.editorRevision !== opened.revision ||
    app.timelineBook.activeId !== opened.tab ||
    app.editorProject.generation !== opened.generation ||
    app.assets[clip.asset]?.asset_id !== opened.assetId;
  const change = useMemo(() => {
    if (blocked) return '片段已变化或暂不可编辑，请重新选择。';
    try {
      return action === 'separate' ? separateVoice(app, clip.id, choice) : restoreVoice(app, clip.id);
    } catch (error) {
      return error instanceof Error ? error.message : '请先核对声部、素材和轨道状态。';
    }
  }, [blocked, action, choice, clip, app.timeline, app.assets]);
  const retained =
    typeof change === 'string'
      ? undefined
      : change.timeline.clips.find((item) => item.id === change.selectedId);

  function confirm() {
    if (
      blocked ||
      typeof change === 'string' ||
      app.timeline !== opened.timeline ||
      app.editorRevision !== opened.revision
    )
      return;
    app.setTimeline((current) => (current === opened.timeline ? change.timeline : current));
    editing.setSelected(change.selectedId);
    close();
  }

  return (
    <section className="voice-separation" aria-label="人声与背景声">
      {action === 'separate' ? (
        <>
          <p className="context-note">
            本机按左右声道提取居中对白，不使用
            AI。单声道或偏离中央的人声可能分不干净，居中的其他声音也可能混入。
          </p>
          {choices.map(([value, label]) => (
            <Button
              key={value}
              role="menuitem"
              size="sm"
              variant="ghost"
              className="context-command"
              aria-pressed={choice === value}
              disabled={blocked}
              onClick={() => setChoice(value)}
            >
              <span>{label}</span>
              {choice === value && <Icon name="check" size={14} />}
            </Button>
          ))}
          <p className="context-note">
            {video && '原声会从画面分离，画面时码不变。'}
            {choice === 'both' ? '两条声部分放到不同音轨，可分别独奏试听。' : '稍后可从该声部恢复完整声音。'}
          </p>
        </>
      ) : (
        <p className="context-note">
          {action === 'merge'
            ? '将从原素材恢复完整声音，保留人声片段的音量和效果，移除配对的背景声片段。'
            : '将恢复当前选段的完整声音，保留片段音量和效果。'}
          {clip.audioDetached ? '原声会重新链接到画面。' : '恢复后仍为独立音频。'}
        </p>
      )}
      {typeof change === 'string' ? (
        <p className="context-note" role="alert">
          {change}
        </p>
      ) : (
        <p role="status" className="context-note">
          {retained?.disabled ? '片段仍为禁用状态。' : retained?.audioMuted && '保留原有静音。'}
          源文件不变，可一步撤销。
        </p>
      )}
      <div className="voice-separation-actions">
        <Button role="menuitem" size="sm" variant="ghost" onClick={close}>
          取消
        </Button>
        <Button
          role="menuitem"
          size="sm"
          variant="primary"
          disabled={typeof change === 'string'}
          onClick={confirm}
        >
          {action === 'separate' ? '确认分离' : action === 'merge' ? '确认合并声部' : '确认恢复原声'}
        </Button>
      </div>
    </section>
  );
}
