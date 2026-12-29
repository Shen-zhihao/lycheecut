// 复合片段是原时间线的一层折叠视图。进入后原轨道就地展开，所有成员仍共用一份历史。
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { Button, Icon, IconButton } from '@/components/ui';
import type { Compound } from '@/pages/smartEdit/lib/clipCollections';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { TrackItem, TrackRow } from '@/pages/smartEdit/lib/timelineRows';
import type { TimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import { contextKey } from '@/pages/smartEdit/lib/contextTarget';
import './style.css';

type Props = {
  item: Compound;
  editing: MultitrackEditing;
  selected: readonly string[];
  map: TimeMap;
  pxSec: number;
  locked: boolean;
  onExtract?: (id: string, name: string) => void;
  onMove: (e: PointerEvent, id: string) => void;
  onMenu: (e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, row: TrackRow, item: TrackItem) => void;
};
export default function CompoundLane({
  item,
  editing,
  selected,
  map,
  pxSec,
  locked,
  onMove,
  onMenu,
  onExtract,
}: Props) {
  const { t } = editing;
  const first = t.clips.find((c) => c.id === item.ids[0]);
  const track = t.tracks.find((t) => t.id === first?.track);
  if (!first || !track) return null;
  const open = item.id === editing.openedCompound;
  const active = item.ids.every((id) => selected.includes(id));
  const start = map.toOutput(item.start / t.fps),
    end = map.toOutput(item.end / t.fps);
  const member = { id: first.id, start, end, name: item.name };
  const row: TrackRow = {
    id: 'compound:' + item.id,
    name: item.name,
    kind: track.kind,
    items: [member],
    track,
  };
  const anyLocked = t.tracks.some((t) => t.locked && item.tracks.includes(t.id));
  function toggle() {
    if (!locked) editing.openCompound(open ? undefined : item.id);
  }
  return (
    <div className="editor-track-row compound-lane" data-open={open} data-locked={anyLocked || undefined}>
      <div className="track-label">
        <Button
          variant="ghost"
          size="sm"
          icon={<Icon name={open ? 'chevD' : 'chevR'} size={14} />}
          onClick={toggle}
          disabled={locked}
          aria-expanded={open}
          aria-label={(open ? '收起' : '展开') + item.name}
        >
          {open ? '完成编辑' : '复合片段'}
        </Button>
        {onExtract && (
          <IconButton
            variant="ghost"
            size="sm"
            label={'转为子序列 ' + item.name}
            icon={<Icon name="layers" size={15} />}
            disabled={locked || anyLocked}
            onClick={() => onExtract(item.id, item.name)}
          />
        )}
      </div>
      <div className="editor-track-lane">
        <div
          role="button"
          tabIndex={0}
          data-motion-clip={first.id}
          data-motion-lane="compound"
          className={'editor-track-clip compound-strip' + (active ? ' selected' : '')}
          style={{ left: start * pxSec, width: Math.max(5, (end - start) * pxSec) }}
          aria-label={item.name + ' · ' + item.ids.length + ' 段'}
          aria-pressed={active}
          aria-haspopup="menu"
          title={item.name + ' · ' + item.ids.length + ' 段 · 双击' + (open ? '收起' : '展开编辑')}
          onDoubleClick={toggle}
          onPointerDown={(e) => {
            if (locked || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
            if (open || anyLocked) {
              editing.selectIds(item.ids, first.id, false, true);
              return;
            }
            onMove(e, first.id);
          }}
          onPointerMove={editing.move}
          onPointerUp={editing.up}
          onPointerCancel={(e) => editing.cancel(e.pointerId)}
          onLostPointerCapture={(e) => editing.cancel(e.pointerId)}
          onClick={(e) => {
            if (locked) return;
            if (e.metaKey || e.ctrlKey || e.shiftKey) editing.selectClip(first.id, 'toggle');
            else if (!e.detail) editing.selectIds(item.ids, first.id, false, true);
          }}
          onContextMenu={(e) => onMenu(e, row, member)}
          onKeyDown={(e) => {
            if (contextKey(e)) onMenu(e, row, member);
            else if (e.key === 'Enter') toggle();
          }}
        >
          <Icon name="layers" size={14} />
          <strong>{item.name}</strong>
          <small>
            {item.ids.length} 段 · {item.tracks.length} 轨
          </small>
        </div>
      </div>
    </div>
  );
}
