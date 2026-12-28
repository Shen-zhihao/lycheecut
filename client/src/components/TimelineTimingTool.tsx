import { Button, Icon, IconButton, Popover } from './ui';
import { useEffect, useId, useRef } from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditorPlayback } from '../hooks/useEditorPlayback';
import GlobalTimingControls from './GlobalTimingControls';
export default function TimelineTimingTool({ app, playback, locked, open, setOpen, onOpen }: { app: EditorController; playback: EditorPlayback; locked: boolean; open: boolean; setOpen: (value: boolean) => void; onOpen?: () => void }) {
  const button = useRef<HTMLButtonElement>(null), id = useId();
  useEffect(() => { if (locked || !app.sourceDuration) setOpen(false) }, [locked, app.sourceDuration, setOpen]);
  return <><Button ref={button} className="button small secondary" aria-expanded={open} aria-controls={open ? id : undefined} disabled={locked || !app.sourceDuration} onClick={() => { playback.command('pause'); if (!open) onOpen?.(); setOpen(!open) }}>速度 / 音量</Button><Popover open={open} anchor={button} onClose={() => setOpen(false)} label="时间轴速度与原声音量" id={id} width={348} maxHeight={430} initialFocus=".timing-pad" className="timing-popover"><header><strong>速度 / 原声音量</strong><IconButton label="关闭速度与音量" icon={<Icon name="x" />} variant="ghost" size="sm" onClick={() => { setOpen(false); button.current?.focus() }} /></header><div className="timing-popover-body"><GlobalTimingControls app={app} playback={playback} locked={locked} /></div></Popover></>;
}
