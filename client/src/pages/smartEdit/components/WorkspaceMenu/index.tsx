// 工作区菜单。面板切换只改变布局，不卸载工程或清空 AI 草稿。
import { useRef, useState } from 'react';
import { Button, Popover } from '@/components/ui';
import type { CursorSettings } from '@/pages/smartEdit/lib/editCursors';
import type { WorkspaceLayout, WorkspacePanelId } from '@/domain/workspaceLayout';
import EditorSettings, { type SettingsView } from '@/pages/smartEdit/components/EditorSettings';
import { EditorShortcuts } from '@/pages/smartEdit/components/EditorShortcuts';
import './style.css';

const labels: Record<WorkspacePanelId, string> = {
  media: '素材',
  transcript: '文字稿',
  properties: '属性',
  timeline: '时间线',
  ai: 'AI 剪辑',
};

export default function WorkspaceMenu({
  layout,
  onToggle,
  onFocus,
  onReset,
  cursors,
}: {
  cursors: {
    settings: CursorSettings;
    reduced: boolean;
    update: (settings: CursorSettings) => void;
    sample: () => void;
  };
  layout: WorkspaceLayout;
  onToggle: (id: WorkspacePanelId) => void;
  onFocus: (id: WorkspacePanelId | null) => void;
  onReset: () => void;
}) {
  const [settings, setSettings] = useState<SettingsView>();
  const [shortcuts, setShortcuts] = useState(false);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <div className="workspace-menu">
      {settings && <EditorSettings initial={settings} onClose={() => setSettings(undefined)} />}
      {shortcuts && <EditorShortcuts onClose={() => setShortcuts(false)} />}
      <Button
        ref={anchor}
        size="sm"
        variant="ghost"
        label="工作区"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      />
      {open && (
        <Popover
          open
          anchor={anchor}
          onClose={() => setOpen(false)}
          label="工作区布局"
          width={286}
          maxHeight={520}
          placement="bottom"
          align="end"
        >
          <div className="workspace-menu-content">
            <div className="workspace-menu-actions">
              <Button
                size="sm"
                variant="secondary"
                label="模型连接"
                onClick={() => {
                  setOpen(false);
                  setSettings('models');
                }}
              />
              <Button
                size="sm"
                variant="secondary"
                label="组件管理"
                onClick={() => {
                  setOpen(false);
                  setSettings('components');
                }}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              label="键盘快捷键"
              onClick={() => {
                setOpen(false);
                setShortcuts(true);
              }}
            />
            <strong>面板</strong>
            {(Object.keys(labels) as WorkspacePanelId[]).map((id) => (
              <label key={id} className="workspace-menu-check">
                <input type="checkbox" checked={layout.panels[id].visible} onChange={() => onToggle(id)} />
                {labels[id]}
              </label>
            ))}
            <div className="cursor-preferences">
              <strong>剪辑动效</strong>
              <label className="workspace-menu-check">
                <input
                  type="checkbox"
                  aria-label="显示剪辑光标"
                  checked={cursors.settings.enabled}
                  onChange={(event) => cursors.update({ ...cursors.settings, enabled: event.target.checked })}
                />
                显示剪辑光标
              </label>
              <div className="cursor-speeds" role="group" aria-label="光标速度">
                <span>速度</span>
                {([0.5, 1, 2] as const).map((speed) => (
                  <Button
                    key={speed}
                    size="sm"
                    label={speed + '×'}
                    variant={speed === cursors.settings.speed ? 'secondary' : 'ghost'}
                    aria-pressed={speed === cursors.settings.speed}
                    disabled={!cursors.settings.enabled || cursors.reduced}
                    onClick={() => cursors.update({ ...cursors.settings, speed })}
                  />
                ))}
              </div>
              {cursors.reduced ? (
                <small>系统已开启减少动态效果，光标动画暂停。</small>
              ) : (
                <Button
                  label="预览多光标动效"
                  size="sm"
                  variant="secondary"
                  disabled={!cursors.settings.enabled}
                  onClick={() => {
                    setOpen(false);
                    cursors.sample();
                  }}
                />
              )}
            </div>
            <div className="workspace-menu-actions">
              <Button
                size="sm"
                variant="ghost"
                label="时间线专注"
                onClick={() => {
                  onFocus('timeline');
                  setOpen(false);
                }}
              />
              <Button
                size="sm"
                variant="ghost"
                label="AI 专注"
                onClick={() => {
                  onFocus('ai');
                  setOpen(false);
                }}
              />
            </div>
            {layout.focus && (
              <Button
                size="sm"
                variant="ghost"
                label="退出专注"
                onClick={() => {
                  onFocus(null);
                  setOpen(false);
                }}
              />
            )}
            <Button
              size="sm"
              variant="secondary"
              label="恢复默认布局"
              onClick={() => {
                onReset();
                setOpen(false);
              }}
            />
          </div>
        </Popover>
      )}
    </div>
  );
}
