// 当前工程的多时间线切换器。每条时间线共享素材库，切换时重新使用当前快照预览。
import { Button } from '@/components/ui';
import './style.css';

export type TimelineTabItem = { id: string; name: string; purpose: string };

export default function TimelineTabs({ tabs, activeId, disabled, onSelect, onCreate }: {
  tabs: TimelineTabItem[];
  activeId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
}) {
  return <div className="timeline-tabs" role="tablist" aria-label="工程时间线">
    {tabs.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={tab.id === activeId} className={tab.id === activeId ? 'is-active' : ''} disabled={disabled} onClick={() => onSelect(tab.id)} title={tab.purpose}>{tab.name}</button>)}
    <Button size="sm" variant="ghost" label="+ 新时间线" disabled={disabled} onClick={onCreate} />
  </div>;
}
