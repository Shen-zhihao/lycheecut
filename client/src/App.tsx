// 独立剪辑软件入口。只加载本机剪辑工作区和 MCP，不包含荔壳核心 Agent 对话或口播业务入口。
import { useLoginSession, type ActiveLogin } from '@/hooks/useLoginSession';
import { useAppController } from '@/hooks/useAppController';
import { DraftSaveProvider } from '@/hooks/useDraftSave';
import { useEffect, useLayoutEffect, useState } from 'react';
import ConfirmProvider from '@/components/Confirm';
import { BootScreen, Spinner } from '@/components/Loading';
import SmartEdit from '@/pages/smartEdit';
import AgentConnections from '@/pages/smartEdit/components/McpSharing/components/AgentConnections';
import LoginDialog from '@/components/LoginDialog';
import { Button, Toast, Icon } from '@/components/ui';
import { defaultApi } from '@/api';
import { isDesktop, isMac, windowAction } from '@/native';
import '@/styles/workflow.css';
import '@/styles/templates.css';
import '@/pages/smartEdit/style.css';
import './standalone.css';

export default function App() {
  const login = useLoginSession(defaultApi);
  if (login.failure)
    return (
      <main className="standalone-failure" role="alert">
        {login.failure}
      </main>
    );
  if (!login.workspace) return <BootScreen />;
  return (
    <ConfirmProvider key={login.workspace.id}>
      <DraftSaveProvider>
        <EditorWorkspace login={{ ...login, workspace: login.workspace }} />
      </DraftSaveProvider>
    </ConfirmProvider>
  );
}

function EditorWorkspace({ login }: { login: ActiveLogin }) {
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('lycheecut.theme') !== 'light';
    } catch {
      return true;
    }
  });
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);
  const app = useAppController(login, async (action) => action());

  useEffect(() => {
    app.setPage('edit');
  }, [app.setPage]);

  const chrome = (
    <>
      <div className="studio-chrome-actions">
        {!app.timelineActive && <AgentConnections app={app} blocked={app.busy} />}
        <Button
          size="sm"
          variant="ghost"
          aria-label={dark ? '切换浅色' : '切换深色'}
          title={dark ? '切换浅色' : '切换深色'}
          icon={<Icon name="moon" size={14} />}
          onClick={() => {
            setDark(!dark);
            try {
              localStorage.setItem('lycheecut.theme', dark ? 'light' : 'dark');
            } catch {
              app.setNotice('外观仅在本次使用时生效。');
            }
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          aria-label={app.token ? '已登录' : '登录（可选）'}
          title={app.token ? '已登录' : '登录（可选）'}
          icon={<Icon name="user" size={16} />}
          onClick={() => app.setLoginOpen(true)}
        />
      </div>
      {isDesktop && !isMac && (
        <div className="standalone-window-actions">
          <Button variant="ghost" size="sm" aria-label="最小化" onClick={() => void windowAction('minimize')}>
            —
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="最大化"
            onClick={() => void windowAction('toggleMaximize')}
          >
            □
          </Button>
          <Button variant="ghost" size="sm" aria-label="关闭" onClick={() => void windowAction('close')}>
            ×
          </Button>
        </div>
      )}
    </>
  );
  return (
    <main
      className={`standalone-app${isMac ? ' standalone-app-macos' : ''}`}
      data-timeline={app.timelineActive}
    >
      {!app.timelineActive && (
        <header className="standalone-titlebar" data-tauri-drag-region="true">
          <div className="standalone-titlebar-main">
            <img className="studio-logo" src="/lycheecut.png" alt="" />
            <strong>LycheeCut（荔剪）</strong>
          </div>
          {chrome}
        </header>
      )}
      <section className="standalone-content">
        {app.busy && !app.editorProject.id && (
          <div className="standalone-status" role="status">
            <Spinner size={18} />
            正在初始化本机工作区…
          </div>
        )}
        <SmartEdit chrome={chrome} app={app} openJobs={() => undefined} onDirty={() => undefined} />
      </section>
      {(app.error || app.notice) && (
        <Toast
          message={app.error || app.notice}
          tone={app.error ? 'error' : 'success'}
          onClose={() => {
            app.setError('');
            app.setNotice('');
          }}
        />
      )}
      <LoginDialog app={app} skip={() => app.setLoginOpen(false)} />
    </main>
  );
}
