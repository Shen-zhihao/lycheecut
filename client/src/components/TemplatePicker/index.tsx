import { Button, Icon, HelpTip, Popover, OptionList, Tabs } from '@/components/ui';
import { useEffect, useId, useRef, useState } from 'react';
import type { TemplateSelection } from '@/templates';
import { templateKey } from '@/domain/templateDrafts';
import { bundledTemplates, templatePresentation } from '@/templates';
import { resolveTemplateCanvas } from '../../../../packages/renderer/runtime/time-values.js';

const covers = import.meta.glob('../../assets/template-covers/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
export function TemplateCover({ entry }: { entry: TemplateSelection }) {
  const cover = bundledTemplates.some(t => t.id === entry.id && t.package_hash === entry.hash) && covers[`../../assets/template-covers/${entry.id}.png`];
  return <span className="template-cover" aria-hidden="true">{cover ? <img src={cover} alt="" /> : <Icon name="film" />}</span>;
}
export default function TemplatePicker({ entries, current, candidate, first, disabled, browse }: { entries: TemplateSelection[]; current: TemplateSelection; candidate: TemplateSelection; first: boolean; disabled: boolean; browse: (entry: TemplateSelection) => void }) {
  const [open, setOpen] = useState(false), [filter, setFilter] = useState('all');
  const trigger = useRef<HTMLButtonElement>(null), panelId = useId();
  useEffect(() => { if (disabled) setOpen(false) }, [disabled]);
  const visible = entries.filter(entry => filter === 'all' || (filter === 'video') === (entry.manifest.duration.mode === 'slot'));
  const row = (entry: TemplateSelection) => {
    const { name, description } = templatePresentation(entry.manifest);
    const { width, height } = resolveTemplateCanvas(entry.manifest);
    return <><TemplateCover entry={entry} /><span className="template-card-copy"><strong>{name}</strong><small>{description || '可编辑的动态模板'}</small><span className="template-card-tags">{width} × {height} · {entry.manifest.duration.mode === 'slot' ? '需要视频' : '纯动画'} · v{entry.manifest.version}</span></span></>;
  };
  const catalog = <div className="template-choice-content"><Tabs label="筛选模板" value={filter} onChange={setFilter} panelId={panelId} items={[{ value: 'all', label: '全部' }, { value: 'video', label: '口播包装' }, { value: 'animation', label: '纯动画' }]} /><OptionList id={panelId} label="剪辑模板" className="template-options">{visible.map(entry => <Button role="option" aria-selected={templateKey(entry) === templateKey(candidate)} className="template-card" disabled={disabled} key={templateKey(entry)} onClick={() => { browse(entry); setOpen(false); trigger.current?.focus() }}>{row(entry)}</Button>)}</OptionList></div>;
  return <div className="flow-template-picker">{first ? <div className="template-catalog">{catalog}</div> : <><Button ref={trigger} className="flow-template-picker-trigger" aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen(v => !v)} onKeyDown={e => { if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); setOpen(true) } }}>{row(current)}<Icon name="chevD" size={16} /></Button><Popover open={open} anchor={trigger} onClose={() => setOpen(false)} label="选择剪辑模板" initialFocus="[role=option][aria-selected=true]" className="template-picker-popover">{catalog}</Popover><HelpTip label="模板切换说明">浏览预览后，点击使用模板才更换工程模板。已导入素材保留。</HelpTip></>}</div>;
}
