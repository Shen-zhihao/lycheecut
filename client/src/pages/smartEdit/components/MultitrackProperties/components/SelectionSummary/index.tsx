// 多选时只提供作用于整个选区的操作，展开复合片段后才进入成员检查器。
import { Button, Icon } from '@/components/ui';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import './style.css';
type Props = { app: EditorController; editing: MultitrackEditing; locked: boolean };
export default function SelectionSummary({ app, editing, locked }: Props) {
  const { t, selectedIds } = editing;
  const selected = t.clips.filter((c) => selectedIds.includes(c.id)).sort((a, b) => a.start - b.start);
  const tracks = t.tracks.filter((track) => selected.some((clip) => clip.track === track.id));
  const start = Math.min(...selected.map((c) => c.start)),
    end = Math.max(...selected.map((c) => c.start + c.duration));
  const blocked = locked || tracks.some((track) => track.locked);
  const group = selected[0]?.groupId && selected.every((clip) => clip.groupId === selected[0].groupId);
  const compound =
    selected[0]?.compoundId &&
    selected.every((clip) => clip.compoundId === selected[0].compoundId) &&
    selected[0].compoundId !== editing.openedCompound
      ? selected[0].compoundId
      : undefined;
  const title = compound ? selected[0].compoundName : group ? '已编组' : '多个片段';
  const format = (frame: number) => frameTime(Math.round(app.timeMap.toOutput(frame / t.fps) * t.fps), t.fps);
  return (
    <section className="collection-summary" aria-label="选区属性">
      <header>
        <Icon name="layers" size={16} />
        <strong>{title}</strong>
        <span>
          {selected.length} 段 · {tracks.length} 轨
        </span>
      </header>
      <output>
        {format(start)} – {format(end)}
      </output>
      <div>
        {compound ? (
          <>
            <Button size="sm" variant="primary" onClick={() => editing.openCompound(compound)}>
              展开编辑
            </Button>
            <Button size="sm" disabled={blocked} onClick={() => editing.collect('unpack')}>
              拆开复合片段
            </Button>
          </>
        ) : (
          <>
            {group ? (
              <Button size="sm" disabled={blocked} onClick={() => editing.collect('ungroup')}>
                取消编组
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={blocked || selected.some((c) => !!c.groupId)}
                onClick={() => editing.collect('group')}
              >
                编组
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              disabled={blocked || selected.some((c) => !!c.compoundId)}
              onClick={() => editing.collect('compound')}
            >
              创建复合片段
            </Button>
          </>
        )}
      </div>
      <ul>
        {selected.map((clip) => (
          <li key={clip.id}>
            <span>{t.tracks.find((row) => row.id === clip.track)?.name}</span>
            <strong title={app.assets[clip.asset]?.name}>{app.assets[clip.asset]?.name ?? '离线素材'}</strong>
            <small>{clip.duration} 帧</small>
          </li>
        ))}
      </ul>
      <p className="clip-note">
        {blocked
          ? '有成员不可编辑，请先检查轨道锁定状态。'
          : '拖动任一选中片段可一起移动。按住 Option / Alt 并按左右方向键可逐帧微调。'}
      </p>
    </section>
  );
}
