// 独立开发入口：不被 index.html 引用，不调用产品接口，不进入正式构建。
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { themes, useTheme } from '@/hooks/useTheme';
import { Button, Card, CheckboxInput, FormDialog, HelpTip, RollingNumber, Selector, Switch, Tabs, TextInput, TextArea, ProgressBar, AudioReferenceList, UploadProgress, Popover, HorizontalScroll, Toast } from '@/components/ui';
import ConfirmProvider, { useConfirm, useSaveExitConfirm } from '@/components/Confirm';
import AccountMenu from '@/components/AccountMenu';
import './style.css';
import './ui-examples.css';
import { ActionCard, ActionCardGrid, DateTimeField, EmptyState, RecentListPanel, RecentListItem, WorkbenchLayout, Icon } from '@/components/ui';
import { SkeletonList } from '@/components/Loading';
const themeLabels = { light: '暖柿', sunrise: '日出', dark: '墨柠' };
function Examples() {
  const { theme, setTheme } = useTheme(), confirm = useConfirm(), confirmExit = useSaveExitConfirm();
  const [toast, setToast] = useState('');
  const optionsAnchor = useRef<HTMLButtonElement>(null), [optionsOpen, setOptionsOpen] = useState(false);
  const [contentOpen, setContentOpen] = useState(false);
  const [exampleSignedIn, setExampleSignedIn] = useState(false);
  const [dateValue, setDateValue] = useState('2026-11-27T09:05');
  const [open, setOpen] = useState(false), [text, setText] = useState('可编辑标题'), [value, setValue] = useState('first'), [tab, setTab] = useState('fields'), [fail, setFail] = useState(true), [switchOn, setSwitchOn] = useState(true), [error, setError] = useState(''), [busy, setBusy] = useState(false), [voice, setVoice] = useState('one');
  async function save() { if (busy) return; setBusy(true); try { if (fail) throw Error('保存失败示例：内容仍保留'); setOpen(false); setError(''); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  return <main className="ui-examples"><header><h1>项目公共组件</h1><span>独立开发示例 · 不连接产品服务</span><Button label="3秒提示示例" onClick={() => setToast('提示将在3秒后自动关闭。')} /><Button label={`主题：${themeLabels[theme]}`} onClick={() => setTheme(themes[(themes.indexOf(theme) + 1) % themes.length])} />
    <AccountMenu phone={exampleSignedIn ? '0000' : undefined} signedIn={exampleSignedIn} restoring={false} busy={false}
      onSettings={() => setToast('设置入口示例')} onAdmin={() => setToast('管理入口示例')}
      onLogin={() => setExampleSignedIn(true)} onLogout={() => setExampleSignedIn(false)} /></header>
    <div className="ui-example-grid"><Card><h2>按钮与字段</h2><div className="ui-example-row"><Button label="主要操作" variant="primary" /><Button label="次要操作" /><Button label="禁用" disabled /><Button label="等待中" loading /></div><TextInput label="名称" value={text} onChange={setText} /><Selector label="可搜索下拉" value={value} onChange={setValue} searchable options={[{ value: 'first', label: '第一项', description: '附加说明' }, { value: 'long', label: '用于检查较长名称在窄窗口中的显示与换行', description: '两行选项与触发框同宽' }, { value: 'disabled', label: '不可用选项', disabled: true }]} /><Button label="短确认示例" onClick={() => void confirm("确认继续本次操作？")} /><Button label="长确认示例" onClick={() => void confirm("这是一段较长的确认说明，用于检查内容滚动时标题和按钮保持可见。".repeat(80))} /><Button label="退出确认示例" onClick={() => void confirmExit('退出会放弃未保存修改；保存退出只保存草稿。', async () => { if (fail) throw Error('保存失败示例：修改与窗口均保留'); })} /><Button label="内容高度与横滚示例" onClick={() => setContentOpen(true)} /><Button label="打开编辑窗" onClick={() => { setError(''); setOpen(true); }} /><DateTimeField label="日期时间" value={dateValue} onChange={setDateValue} clearable /><Switch label="开关" description="立即启停或随表单保存的设置" value={switchOn} onChange={setSwitchOn} /><Switch label="禁用开关" value disabled onChange={() => { }} /><p>滚动数字：<RollingNumber key={switchOn ? 'a' : 'b'} value={switchOn ? 1563000 : 2468} format={value => typeof value === 'number' ? value.toLocaleString('zh-CN') : '—'} /></p></Card>
      <Card><h2>单选与进度</h2><AudioReferenceList items={[{ id: 'one', name: '录音选项 A', duration: 14 }, { id: 'two', name: '较长名称的录音选项 B', duration: 12 }]} value={voice} onChange={setVoice} onPlay={() => { }} /><ProgressBar label="已知进度样式" value={45} hasValueLabel /><ProgressBar label="处理中样式" isIndeterminate /><UploadProgress upload={{ id: 'component-upload', name: '上传组件状态', stage: '正在上传', sent: 250000000, total: 500000000, started: Date.now() - 12000 }} /><HelpTip label="查看说明">说明以浮层展示；Esc 先关闭浮层，再关闭编辑窗。</HelpTip></Card></div>
    <Card><h2>工作台与最近记录</h2><WorkbenchLayout title="工作台布局" actions={<Button label="快捷操作" onClick={() => setToast('快捷操作示例')} />}>
      <ActionCardGrid><ActionCard title="功能入口" description="统一卡片间距、图标与说明" icon={<Icon name="mic" size={42} />} onClick={() => setToast('入口点击示例')} /><ActionCard title="不可用入口" description="保持相同的结构与尺寸" icon={<Icon name="cut" size={42} />} disabled /></ActionCardGrid>
      <RecentListPanel title="最近记录" headerAction={<Button label="筛选示例" size="sm" onClick={() => setToast('筛选示例')} />} hasItems emptyMessage="暂无记录"><RecentListItem title="用于检查长名称省略、完整名称提示与右侧操作不被挤出的示例记录" description="记录说明 · 2026-11-24" icon={<Icon name="mic" />} onClick={() => setToast('打开记录示例')} trailing={<>继续<Icon name="chevR" size={14} /></>} actions={<Button label="独立操作" size="sm" onClick={() => setToast('独立操作示例')} />} /></RecentListPanel>
      <RecentListPanel title="空记录" hasItems={false} emptyMessage="暂无记录">{null}</RecentListPanel>
      <RecentListPanel title="加载状态" loading loadingContent={<SkeletonList loading />} hasItems={false} emptyMessage="暂无记录">{null}</RecentListPanel>
      <RecentListPanel title="读取失败" error="读取失败示例，已有内容仍保留" hasItems emptyMessage="暂无记录"><RecentListItem title="保留的记录" description="刷新失败不会清空内容" icon={<Icon name="file" />} onClick={() => setToast('保留记录示例')} /></RecentListPanel>
    </WorkbenchLayout></Card>
    <Card><h2>列表空态</h2><EmptyState /></Card>
    {toast && <Toast message={toast} onClose={() => setToast('')} />}
    {contentOpen && <FormDialog title="内容高度与横向滚动" height="content" onClose={() => setContentOpen(false)} actions={<Button label="完成" onClick={() => setContentOpen(false)} />}><div className="ui-example-form"><TextInput label="名称" value={text} onChange={setText} /><HorizontalScroll aria-label="横向滚动示例">{Array.from({ length: 8 }, (_, i) => <Button variant="bare" className="ui-example-scroll-item" key={i} label={'选项 ' + (i + 1)} />)}</HorizontalScroll></div></FormDialog>}
    {open && <FormDialog title={text || '编辑资料'} viewKey="component-example" feedback={error} onClose={() => { if (!busy) setOpen(false); }} tabs={<Tabs value={tab} onChange={setTab} panelId="example-panel" items={[{ value: 'fields', label: '资料' }, { value: 'long', label: '长内容' }]} />} actions={<><Button ref={optionsAnchor} label="底栏高级选项" aria-expanded={optionsOpen} onClick={() => setOptionsOpen(v => !v)} /><Button label="取消" disabled={busy} onClick={() => setOpen(false)} /><Button label="嵌套确认" disabled={busy} onClick={() => void confirm('这是关闭顺序检查，不执行业务操作。')} /><Button label="保存" variant="primary" loading={busy} onClick={() => void save()} /></>}><Popover open={optionsOpen} anchor={optionsAnchor} placement="top" label="高级选项示例" width={480} maxHeight={300} onClose={() => setOptionsOpen(false)}><TextArea label="附加说明" value={text} onChange={setText} /><Button label="嵌套确认检查" onClick={() => void confirm("关闭此确认后仍保留底栏浮层。")} /></Popover><div id="example-panel" role="tabpanel" className="ui-example-form">{tab === 'fields' ? <><TextInput label="标题" value={text} onChange={setText} /><Selector label="窗口内选项" value={value} onChange={setValue} options={[{ value: 'first', label: '第一项' }, { value: 'long', label: '较长的第二个选项' }]} /><TextArea label="说明" value={text} onChange={setText} /><CheckboxInput label="展示保存失败" value={fail} onChange={setFail} /><HelpTip label="字段说明">这段说明不能撑大弹窗，也不能使输入失去焦点。</HelpTip></> : Array.from({ length: 18 }, (_, i) => <TextInput key={i} label={`字段 ${i + 1}`} value={text} onChange={setText} />)}</div></FormDialog>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<ConfirmProvider><Examples /></ConfirmProvider>);
