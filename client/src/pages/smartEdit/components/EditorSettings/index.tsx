// 工作区设置在同一弹窗内管理模型入口和本机可选资源。
import { useState } from 'react';
import Dialog from '@/components/Dialog';
import { Button, Icon } from '@/components/ui';
import ModelConnection from './ModelConnection';
import UsageHistory from './UsageHistory';
import ComponentManager from './ComponentManager';
import './style.css';

export type SettingsView = 'models' | 'components' | 'usage';
export default function EditorSettings({ initial, onClose }: { initial: SettingsView; onClose: () => void }) {
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title="工作区设置"
      height="content"
      onClose={onClose}
      closeDisabled={busy}
      trackChanges={false}
      className="editor-settings"
    >
      <div className="editor-settings-body">
        <div className="editor-settings-switch" role="group" aria-label="设置分类">
          <Button
            icon={<Icon name="spark" size={15} />}
            variant={view === 'models' ? 'secondary' : 'ghost'}
            label="模型连接"
            aria-pressed={view === 'models'}
            disabled={busy}
            onClick={() => setView('models')}
          />
          <Button
            icon={<Icon name="chart" size={15} />}
            variant={view === 'usage' ? 'secondary' : 'ghost'}
            label="调用统计"
            aria-pressed={view === 'usage'}
            disabled={busy}
            onClick={() => setView('usage')}
          />
          <Button
            icon={<Icon name="layers" size={15} />}
            variant={view === 'components' ? 'secondary' : 'ghost'}
            label="组件管理"
            aria-pressed={view === 'components'}
            disabled={busy}
            onClick={() => setView('components')}
          />
        </div>
        {view === 'usage' ? (
          <UsageHistory />
        ) : view === 'models' ? (
          <ModelConnection busy={busy} setBusy={setBusy} />
        ) : (
          <ComponentManager busy={busy} setBusy={setBusy} />
        )}
      </div>
    </Dialog>
  );
}
